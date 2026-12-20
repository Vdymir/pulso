package dev.pulso.demo

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.runtime.SideEffect
import dev.pulso.Pulso
import dev.pulso.collectNativeCrashes

class MainActivity : ComponentActivity() {
    private val client by lazy { Pulso("pk_demo","https://example.invalid",filesDir) }
    private var uninstall: () -> Unit = {}
    override fun onCreate(savedInstanceState:Bundle?) {
        super.onCreate(savedInstanceState)
        uninstall = client.installCrashHandler()
        client.collectNativeCrashes(this)
        client.screen("Home")
        client.setTracePropagationTargets(listOf("https://example.invalid"))
        val load = client.startScreenLoad("Home")
        setContent {
            SideEffect { load.end(); client.markAppReady() }
            Button(onClick={ client.track("demo_tap"); client.flush() }) { Text("Send demo event") }
        }
    }
    override fun onStop(){ client.background();super.onStop() }
    override fun onDestroy(){ uninstall(); client.close();super.onDestroy() }
}
