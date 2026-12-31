package com.buildkite.test.collector.android

import java.util.UUID

/**
 * Gradle extension for configuring Buildkite Test Analytics.
 *
 * Usage in build.gradle.kts:
 * ```
 * buildkiteTestAnalytics {
 *     tags["environment"] = "production"
 *     tags["language.name"] = "kotlin"
 * }
 * ```
 */
open class UnitTestCollectorExtension {
    val tags: MutableMap<String, String> = linkedMapOf()

    // Only forward files from this invocation, even when other variants have old results.
    internal val runId = if (ProgramStatus.enabled()) UUID.randomUUID().toString() else null
    val programStatusArguments = runId?.let { mapOf("BUILDKITE_PROGRAM_STATUS_RUN" to it) }.orEmpty()
}
