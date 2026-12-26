package dev.pulso.pulso_sdk

import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.net.Uri

/**
 * Looks at the launch as soon as the process starts. The plugin itself appears with the first activity, when
 * a process that a push started earlier already looks like one the person opened.
 */
class LaunchProvider : ContentProvider() {
    override fun onCreate(): Boolean {
        AppLaunch.observe()
        return true
    }

    override fun query(uri: Uri, columns: Array<String>?, where: String?, args: Array<String>?, order: String?): Cursor? =
        null

    override fun getType(uri: Uri): String? = null

    override fun insert(uri: Uri, values: ContentValues?): Uri? = null

    override fun delete(uri: Uri, where: String?, args: Array<String>?) = 0

    override fun update(uri: Uri, values: ContentValues?, where: String?, args: Array<String>?) = 0
}
