package dev.pulso.demo

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import dev.pulso.Pulso

class MainActivity : ComponentActivity() {
    private val client by lazy { Pulso("pk_demo","https://example.invalid",filesDir) }
    override fun onCreate(savedInstanceState:Bundle?) {
        super.onCreate(savedInstanceState)
        client.screen("Home")
        setContent {
            Button(onClick={ client.track("demo_tap"); client.flush() }) { Text("Send demo event") }
        }
    }
    override fun onStop(){ client.background();super.onStop() }
    override fun onDestroy(){ client.close();super.onDestroy() }
}
