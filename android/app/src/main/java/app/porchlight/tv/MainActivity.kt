package app.porchlight.tv

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import app.porchlight.tv.ui.AppRoot
import app.porchlight.tv.ui.PorchlightTheme

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val graph = (application as PorchlightApp).graph
        // Debug builds only: the end-to-end test sends settings with a code it already knows.
        if (BuildConfig.DEBUG) intent?.getStringExtra("setupCode")?.let { graph.fixedSetupCode = it }
        setContent {
            PorchlightTheme {
                AppRoot(graph, onExit = { finish() })
            }
        }
    }

    override fun onResume() {
        super.onResume()
        (application as PorchlightApp).graph.onScreen(true)
    }

    override fun onPause() {
        (application as PorchlightApp).graph.onScreen(false)
        super.onPause()
    }
}
