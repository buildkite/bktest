package com.buildkite.test.collector.android

import com.buildkite.test.collector.android.model.TestDetails
import com.buildkite.test.collector.android.model.TestOutcome
import com.buildkite.test.collector.android.tracer.BuildkiteTestObserver
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.Description
import org.junit.runner.notification.Failure

class InstrumentedTestListenerTest {
    @get:Rule val output = TemporaryFolder()

    @Test
    fun forwardsEachFailedExecutionOnceAndPreservesUploads() {
        val uploaded = mutableListOf<TestDetails>()
        val uploader = object : TestDataUploader {
            override fun uploadTestData(testCollection: List<TestDetails>) {
                uploaded.addAll(testCollection)
            }
        }
        val listener = InstrumentedTestListener(uploader, BuildkiteTestObserver(), output.root, "run")
        val test = Description.createTestDescription(javaClass, "example")
        repeat(2) {
            listener.testStarted(test)
            listener.testFailure(Failure(test, AssertionError("diff")))
            listener.testFailure(Failure(test, IllegalStateException("cleanup")))
            listener.testFinished(test)
        }
        listener.testStarted(test)
        listener.testFinished(test)
        listener.testIgnored(test)
        listener.testSuiteFinished(Description.createSuiteDescription("null"))

        val files = output.root.listFiles().orEmpty().filter { it.name.startsWith("bk-failure-run-") }
        assertEquals(List(2) { "${javaClass.name}.example" }, files.map { it.readText() })
        assertEquals(
            listOf(TestOutcome.Failed, TestOutcome.Failed, TestOutcome.Passed, TestOutcome.Skipped),
            uploaded.map { it.result }
        )
        assertEquals("java.lang.IllegalStateException: cleanup", uploaded.first().failureReason)
    }
}
