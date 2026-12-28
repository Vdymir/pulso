package dev.pulso.demo

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import dev.pulso.Pulso
import dev.pulso.PulsoCampaign
import dev.pulso.PulsoDeployment
import dev.pulso.PulsoSurvey
import dev.pulso.collectNativeCrashes
import dev.pulso.compose.PulsoSurveyDialog
import dev.pulso.compose.PulsoSurveyHost
import dev.pulso.monitorHangs
import kotlin.concurrent.thread

class MainActivity : ComponentActivity() {
    private val client by lazy {
        Pulso(
            "pk_demo",
            "https://example.invalid",
            filesDir,
            version = BuildConfig.VERSION_NAME,
            buildNumber = BuildConfig.VERSION_CODE.toString(),
            deployment = PulsoDeployment(releaseId = "demo-1.0.0", environment = "development"),
        )
    }
    private var uninstall: () -> Unit = {}
    private var stopHangs: () -> Unit = {}
    override fun onCreate(savedInstanceState:Bundle?) {
        // Target SDK 36 always draws edge to edge, so the content below keeps to the safe drawing area.
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        uninstall = client.installCrashHandler()
        client.collectNativeCrashes(this) // crashes and ANRs of earlier runs
        stopHangs = client.monitorHangs() // main thread blocked for 2 s or more
        if (savedInstanceState == null) {
            intent.dataString?.let { PulsoCampaign.fromUrl(it) }?.let(client::trackCampaign)
        }
        client.screen("Home")
        client.setTracePropagationTargets(listOf("https://example.invalid"))
        val load = client.startScreenLoad("Home")
        setContent {
            SideEffect { load.end(); client.markAppReady() }
            MaterialTheme {
                Surface(Modifier.fillMaxSize()) {
                    var survey by remember { mutableStateOf<PulsoSurvey?>(null) }
                    Column(
                        Modifier.safeDrawingPadding().padding(24.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Button(onClick={ client.track("demo_tap"); client.flush() }) { Text("Send demo event") }
                        // Opens the surveys whose trigger is checkout_completed through PulsoSurveyHost.
                        Button(onClick={ client.track("checkout_completed") }) { Text("Complete checkout") }
                        // Surveys without a trigger: surveys() blocks, so read it off the main thread.
                        Button(onClick={
                            thread { client.surveys().get().firstOrNull { it.trigger == null }?.let { runOnUiThread { survey = it } } }
                        }) { Text("Show a survey") }
                    }
                    PulsoSurveyHost(client)
                    survey?.let { PulsoSurveyDialog(it, client, onClose = { survey = null }) }
                }
            }
        }
    }
    override fun onStop(){ client.background();super.onStop() }
    override fun onDestroy(){ stopHangs(); uninstall(); client.close();super.onDestroy() }
}
