package com.buildkite.test.collector.android

import java.io.File
import java.nio.ByteBuffer
import java.nio.CharBuffer
import java.util.Base64
import java.util.UUID

internal object ProgramStatus {
    private const val TITLE_BYTES = 192
    private val controls = Regex("[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}]+")
    private val invocation = Regex("bktest/(run|pool/(run|exec|consume))/[0-9a-f]{32}")

    fun enabled(env: Map<String, String> = System.getenv(), terminal: Boolean = System.console() != null): Boolean =
        when (env["BUILDKITE_PROGRAM_STATUS"]) {
            "1", "t", "T", "true", "True", "TRUE" -> true
            "0", "f", "F", "false", "False", "FALSE" -> false
            else -> terminal && env["TERM"] != "dumb" && env["CI"].isNullOrEmpty() && env["BUILDKITE"].isNullOrEmpty()
        }

    fun failureId(parent: String?): String {
        val id = UUID.randomUUID().toString().replace("-", "")
        return if (parent != null && invocation.matches(parent)) "$parent/$id" else id
    }

    fun report(name: String, reason: String) {
        runCatching {
            val clean = controls.replace(name, " ").trim().ifEmpty { "Android test" }
            val buffer = ByteBuffer.allocate(TITLE_BYTES)
            Charsets.UTF_8.newEncoder().encode(CharBuffer.wrap(clean), buffer, true)
            val title = buffer.array().decodeToString(endIndex = buffer.position())
            val id = failureId(System.getenv("BKTEST_PROGRAM_STATUS_PARENT_ID"))
            val marker = "\u001b]7501;state=error:app=bk-android:id=$id:" +
                "title=${encode(title)}:msg=${encode(reason)}\u001b\\"
            System.err.write("$marker$title FAILED\n".encodeToByteArray())
        }
    }

    private fun encode(text: String) = Base64.getEncoder().encodeToString(text.encodeToByteArray())

    fun forwardFailures(output: File, runId: String) {
        output.walkTopDown().filter { it.isFile && it.name.startsWith("bk-failure-$runId-") }.forEach { file ->
            runCatching { report(file.readText(), "Instrumented test failed") }
        }
    }
}
