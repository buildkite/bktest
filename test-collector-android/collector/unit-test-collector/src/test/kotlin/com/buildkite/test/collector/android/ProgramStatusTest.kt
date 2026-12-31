package com.buildkite.test.collector.android

import com.buildkite.test.collector.android.tracer.BuildkiteTestObserver
import org.gradle.api.tasks.testing.TestDescriptor
import org.gradle.api.tasks.testing.TestResult
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.mockito.Mockito.mock
import org.mockito.Mockito.`when`
import java.io.ByteArrayOutputStream
import java.io.PrintStream
import java.util.Base64

class ProgramStatusTest {
    @get:Rule val output = TemporaryFolder()

    @Test
    fun booleanOverridesTakePrecedenceOverTerminalAndCi() {
        val ci = mapOf("CI" to "true")
        val key = "BUILDKITE_PROGRAM_STATUS"
        for (value in listOf("1", "t", "T", "true", "True", "TRUE")) {
            assertTrue(ProgramStatus.enabled(ci + (key to value), false))
        }
        for (value in listOf("0", "f", "F", "false", "False", "FALSE")) {
            assertFalse(ProgramStatus.enabled(mapOf(key to value), true))
        }
        assertTrue(ProgramStatus.enabled(mapOf(key to "invalid"), true))
        assertFalse(ProgramStatus.enabled(ci, true))
        assertFalse(ProgramStatus.enabled(mapOf("BUILDKITE" to "1"), true))
        assertFalse(ProgramStatus.enabled(mapOf("TERM" to "dumb"), true))
        assertFalse(ProgramStatus.enabled(emptyMap(), false))
    }

    @Test
    fun nestsOnlyUnderBktestInvocations() {
        val commands = listOf("bktest/run", "bktest/pool/run", "bktest/pool/exec", "bktest/pool/consume")
        val invocation = "0123456789abcdef0123456789abcdef"
        val standalone = Regex("[a-f0-9]{32}")
        for (command in commands) {
            val parent = "$command/$invocation"
            assertTrue(ProgramStatus.failureId(parent).matches(Regex("$parent/[a-f0-9]{32}")))
            assertTrue(ProgramStatus.failureId(command).matches(standalone))
        }
        val invalid = listOf(
            null,
            "",
            "other/run/$invocation",
            "bktest/exec/$invocation",
            "bktest/pool/$invocation",
            "bktest/run/${invocation.dropLast(1)}",
            "bktest/run/${invocation}0",
            "bktest/run/${invocation.uppercase()}",
            "bktest/run/${invocation.dropLast(1)}g",
            "bktest/run/$invocation/extra",
            "bktest/run/$invocation\n"
        )
        for (parent in invalid) {
            assertTrue(parent, ProgramStatus.failureId(parent).matches(standalone))
        }
    }

    @Test
    fun reportsOneNamedLinePerFailureAcrossRetriesAndDevices() {
        val listener = UnitTestListener(mock(TestDataUploader::class.java), BuildkiteTestObserver(), true)
        val descriptor = mock(TestDescriptor::class.java)
        `when`(descriptor.className).thenReturn("Example")
        `when`(descriptor.displayName).thenReturn("fails!\n\u001b💥" + "界".repeat(100))
        val result = mock(TestResult::class.java)
        val failure = AssertionError("private diff")
        `when`(result.exception).thenReturn(failure)
        `when`(result.exceptions).thenReturn(listOf(failure, IllegalStateException()))
        `when`(result.resultType).thenReturn(TestResult.ResultType.FAILURE)
        output.newFile("bk-failure-old-1").writeText("Previous.run")
        repeat(2) { output.newFolder("device$it").resolve("bk-failure-current-$it").writeText("Device.test") }
        val bytes = ByteArrayOutputStream()
        val stderr = System.err
        try {
            System.setErr(PrintStream(bytes))
            repeat(2) { listener.afterTest(descriptor, result) }
            `when`(result.resultType).thenReturn(TestResult.ResultType.SUCCESS, TestResult.ResultType.SKIPPED)
            repeat(2) { listener.afterTest(descriptor, result) }
            listener.afterSuite(descriptor, result)
            ProgramStatus.forwardFailures(output.root, "current")
        } finally {
            System.setErr(stderr)
        }

        val lines = bytes.toString("UTF-8").trimEnd().lines()
        val title = "Example.fails! 💥" + "界".repeat(57)
        val names = lines.map { it.substringAfter("\u001b\\").removeSuffix(" FAILED") }
        assertEquals(listOf(title, title, "Device.test", "Device.test"), names)
        val ids = lines.map { it.substringAfter(":id=").substringBefore(':') }
        assertEquals(4, ids.distinct().size)
        assertTrue(ids.all { it.substringAfterLast('/').matches(Regex("[a-f0-9]{32}")) })
        lines.forEach { line ->
            assertTrue(line.startsWith("\u001b]7501;state=error:app=bk-android:"))
            val decoded = decode(line.substringAfter(":title=").substringBefore(':'))
            assertEquals("$decoded FAILED", line.substringAfter("\u001b\\"))
            val msg = decode(line.substringAfter(":msg=").substringBefore('\u001b'))
            assertEquals(if (decoded == title) "Assertion failed" else "Instrumented test failed", msg)
        }
    }

    private fun decode(value: String) = Base64.getDecoder().decode(value).decodeToString()
}
