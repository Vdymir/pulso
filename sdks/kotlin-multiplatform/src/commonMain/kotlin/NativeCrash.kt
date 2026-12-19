package dev.pulso.shared

/** A crash the operating system reported after the process ended. */
data class NativeCrash(
    val type: String,
    val ts: Long,
    val stack: String? = null,
    val version: String? = null,
)
