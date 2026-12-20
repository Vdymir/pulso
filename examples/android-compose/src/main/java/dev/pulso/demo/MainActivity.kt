package dev.pulso.demo

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import dev.pulso.Pulso
import dev.pulso.PulsoCampaign
import dev.pulso.collectNativeCrashes

class MainActivity : ComponentActivity() {
    private val client by lazy { Pulso("pk_demo","https://example.invalid",filesDir) }
    private var uninstall: () -> Unit = {}
    override fun onCreate(savedInstanceState:Bundle?) {
        super.onCreate(savedInstanceState)
        uninstall = client.installCrashHandler()
        client.collectNativeCrashes(this)
        if (savedInstanceState == null) {
            intent.dataString?.let { PulsoCampaign.fromUrl(it) }?.let(client::trackCampaign)
        }
        client.screen("Home")
        setContent {
            Button(onClick={ client.track("demo_tap"); client.flush() }) { Text("Send demo event") }
        }
    }
    override fun onStop(){ client.background();super.onStop() }
    override fun onDestroy(){ uninstall(); client.close();super.onDestroy() }
}
