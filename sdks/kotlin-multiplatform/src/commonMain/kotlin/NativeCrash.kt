package dev.pulso.shared

import kotlinx.serialization.json.*

/**
 * A crash, ANR or hang the operating system reported after the process ended. [version] and [build]
 * name the build that produced it, so the server can pick the matching debug file.
 */
data class NativeCrash(
    val type: String,
    val ts: Long,
    val stack: String? = null,
    val version: String? = null,
    val message: String = "Native crash",
    val fatal: Boolean = true,
    val build: String? = null,
)

/** Formats native reports the way the protocol's symbolication expects (protocol/README.md). */
object NativeFormat {
    private val exceptions =
        mapOf(
            1 to "EXC_BAD_ACCESS",
            2 to "EXC_BAD_INSTRUCTION",
            3 to "EXC_ARITHMETIC",
            5 to "EXC_SOFTWARE",
            6 to "EXC_BREAKPOINT",
            10 to "EXC_CRASH",
            11 to "EXC_RESOURCE",
            12 to "EXC_GUARD",
        )
    private val signals =
        mapOf(4 to "SIGILL", 5 to "SIGTRAP", 6 to "SIGABRT", 8 to "SIGFPE", 9 to "SIGKILL", 10 to "SIGBUS", 11 to "SIGSEGV")

    /** "EXC_BAD_ACCESS (SIGSEGV)", followed by an Objective-C exception reason when MetricKit has one. */
    fun appleCrashMessage(exceptionType: Int?, signal: Int?, reason: String? = null): String {
        val kind = exceptionType?.let { exceptions[it] ?: "Exception $it" }
        val sig = signal?.let { signals[it] ?: "signal $it" }
        val head = listOfNotNull(kind, sig?.let { if (kind == null) it else "($it)" }).joinToString(" ")
        return listOfNotNull(head.ifEmpty { "Native crash" }, reason?.take(1000)).joinToString(": ")
    }

    /**
     * The attributed thread of a MetricKit call stack tree as `at <image> + 0x<offset> {<UUID>}` lines,
     * innermost frame first. Returns null when the tree has no frames.
     */
    fun appleFrames(callStackTree: String, limit: Int = 100): String? {
        val tree = runCatching { Json.parseToJsonElement(callStackTree).jsonObject }.getOrNull() ?: return null
        val stacks = tree["callStacks"]?.jsonArray?.map { it.jsonObject }.orEmpty()
        val stack =
            stacks.firstOrNull { it["threadAttributed"]?.jsonPrimitive?.booleanOrNull == true } ?: stacks.firstOrNull()
        var frame = stack?.get("callStackRootFrames")?.jsonArray?.firstOrNull()?.jsonObject
        val lines = mutableListOf<String>()
        while (frame != null && lines.size < limit) {
            val name = frame["binaryName"]?.jsonPrimitive?.contentOrNull ?: "???"
            val uuid = frame["binaryUUID"]?.jsonPrimitive?.contentOrNull
            val offset = frame["offsetIntoBinaryTextSegment"]?.jsonPrimitive?.longOrNull
            lines +=
                if (uuid != null && offset != null) "  at $name + 0x${offset.toString(16)} {${uuid.uppercase()}}"
                else "  at $name"
            frame = frame["subFrames"]?.jsonArray?.firstOrNull()?.jsonObject
        }
        return lines.takeIf { it.isNotEmpty() }?.joinToString("\n")
    }
}
