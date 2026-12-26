@file:OptIn(ExperimentalForeignApi::class)

package dev.pulso.shared

import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.IntVar
import kotlinx.cinterop.alloc
import kotlinx.cinterop.allocArray
import kotlinx.cinterop.convert
import kotlinx.cinterop.memScoped
import kotlinx.cinterop.ptr
import kotlinx.cinterop.reinterpret
import kotlinx.cinterop.set
import kotlinx.cinterop.sizeOf
import kotlinx.cinterop.value
import platform.Foundation.NSDate
import platform.Foundation.NSProcessInfo
import platform.Foundation.timeIntervalSince1970
import platform.darwin.*
import platform.posix.getpid
import platform.posix.size_tVar

/** iOS clears both signals once the app has launched, so create the client at launch. */
internal actual fun platformLaunch(): AppLaunch {
    // iOS prewarms a process long before the person opens the app.
    val prewarmed = NSProcessInfo.processInfo.environment["ActivePrewarm"] == "1"
    return AppLaunch(if (prewarmed) null else processAgeMs(), startedInBackground())
}

/** Milliseconds since the kernel created this process. A negative age is a clock change. */
private fun processAgeMs(): Double? = memScoped {
    val info = alloc<kinfo_proc>()
    val size = alloc<size_tVar>().apply { value = sizeOf<kinfo_proc>().convert() }
    val name = allocArray<IntVar>(4)
    listOf(CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()).forEachIndexed { i, part -> name[i] = part }
    if (sysctl(name, 4u, info.ptr, size.ptr, null, 0u) != 0) return null
    val start = info.kp_proc.p_un.__p_starttime
    val age = (NSDate().timeIntervalSince1970 - start.tv_sec - start.tv_usec / 1e6) * 1000
    age.takeIf { it >= 0 }
}

/**
 * The task role is the only reliable signal: `applicationState` is `background` during a normal launch
 * with scenes, and a background launch connects them too.
 */
private fun startedInBackground(): Boolean = memScoped {
    val policy = alloc<task_category_policy_data_t>()
    val count = alloc<mach_msg_type_number_tVar>().apply { value = 1u }
    val isDefault = alloc<IntVar>()
    val result =
        task_policy_get(
            mach_task_self_, TASK_CATEGORY_POLICY.convert(), policy.ptr.reinterpret(), count.ptr, isDefault.ptr)
    result == KERN_SUCCESS && isDefault.value == 0 && policy.role != TASK_FOREGROUND_APPLICATION
}
