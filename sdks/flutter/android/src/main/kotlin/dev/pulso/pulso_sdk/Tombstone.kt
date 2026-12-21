package dev.pulso.pulso_sdk

/**
 * Reads the tombstone that Android 12+ keeps for a native crash (the protobuf behind
 * ApplicationExitInfo.getTraceInputStream, debuggerd/proto/tombstone.proto). Only the signal, the
 * cause, a truncated abort message and the crashing thread's frames are kept: never registers, memory,
 * other threads, logs or open files.
 */
internal object Tombstone {
    /** The tombstone as a message and a stack in the protocol's native frame format. */
    data class Report(val message: String, val stack: String?)

    private class Field(val number: Int, val wire: Int, val value: Long, val start: Int, val end: Int)

    /**
     * The fields of one message, read leniently: a truncated or malformed field ends the message, so a
     * tombstone cut at a size limit still yields what came before.
     */
    private fun fields(bytes: ByteArray, from: Int = 0, to: Int = bytes.size): List<Field> {
        val out = ArrayList<Field>()
        var pos = from
        fun varint(): Long? {
            var result = 0L
            var shift = 0
            while (pos < to && shift < 64) {
                val b = bytes[pos++].toInt()
                result = result or ((b and 0x7f).toLong() shl shift)
                if (b and 0x80 == 0) return result
                shift += 7
            }
            return null
        }
        while (pos < to) {
            val key = varint() ?: break
            val number = (key ushr 3).toInt()
            when (val wire = (key and 7).toInt()) {
                0 -> out.add(Field(number, wire, varint() ?: break, 0, 0))
                1 -> if (to - pos >= 8) pos += 8 else break
                2 -> {
                    val length = varint() ?: break
                    if (length < 0 || length > to - pos) break
                    out.add(Field(number, wire, length, pos, pos + length.toInt()))
                    pos += length.toInt()
                }
                5 -> if (to - pos >= 4) pos += 4 else break
                else -> break
            }
        }
        return out
    }

    fun read(bytes: ByteArray): Report? {
        val top = fields(bytes)
        fun List<Field>.message(number: Int) = lastOrNull { it.number == number && it.wire == 2 }
        fun List<Field>.number(number: Int) = lastOrNull { it.number == number && it.wire == 0 }?.value
        fun Field.text() = String(bytes, start, end - start, Charsets.UTF_8)
        fun Field.fields() = fields(bytes, start, end)
        fun clean(text: String, max: Int) = text.replace(Regex("\\s+"), " ").trim().take(max).ifEmpty { null }

        // Tombstone: tid = 6, signal_info = 10, abort_message = 14, causes = 15, threads = 16.
        val tid = top.number(6) ?: return null
        val signal =
            top.message(10)?.fields()?.let { s ->
                val name = s.message(2)?.text()?.let { clean(it, 20) }
                val code = s.message(4)?.text()?.let { clean(it, 30) }
                if (name == null) null else if (code == null) name else "$name ($code)"
            }
        val cause = top.firstOrNull { it.number == 15 && it.wire == 2 }?.fields()?.message(1)?.text()?.let { clean(it, 200) }
        val abort = top.message(14)?.text()?.let { clean(it, 300) }
        val message =
            listOfNotNull(signal, cause, abort?.let { "Abort message: '$it'" }).joinToString(": ").ifEmpty { "Native crash" }

        // threads is a map<uint32, Thread>: entries with the thread ID as field 1 and the thread as field 2.
        val thread =
            top.filter { it.number == 16 && it.wire == 2 }
                .map { it.fields() }
                .firstOrNull { it.number(1) == tid }
                ?.message(2)
                ?.fields()
        // Thread: current_backtrace = 4. BacktraceFrame: rel_pc = 1, function_name = 4, function_offset = 5,
        // file_name = 6, build_id = 8.
        val frames =
            thread.orEmpty().filter { it.number == 4 && it.wire == 2 }.map { field ->
                val frame = field.fields()
                val pc = frame.number(1) ?: 0L
                // The library file name only: app paths hold random install directories, and libraries
                // loaded from an APK appear as "base.apk!libapp.so".
                val library =
                    frame.message(6)?.text()?.substringAfterLast('!')?.substringAfterLast('/')?.let { clean(it, 100) }
                        ?: "<unknown>"
                val buildId = frame.message(8)?.text()?.lowercase()?.takeIf { BUILD_ID.matches(it) }
                val function = frame.message(4)?.text()?.let { clean(it, 200) }
                val offset = frame.number(5) ?: 0L
                buildString {
                    append("  at ").append(library).append(" + 0x").append(java.lang.Long.toHexString(pc))
                    if (buildId != null) append(" {").append(buildId).append('}')
                    if (function != null) append(" (").append(function).append('+').append(offset).append(')')
                }
            }
        // Whole frames only, within the 10,000 characters an error stack keeps.
        var size = 0
        val kept = frames.takeWhile { size += it.length + 1; size <= 10_001 }
        return Report(message, kept.joinToString("\n").ifEmpty { null })
    }

    private val BUILD_ID = Regex("[0-9a-f]{8,80}")
}
