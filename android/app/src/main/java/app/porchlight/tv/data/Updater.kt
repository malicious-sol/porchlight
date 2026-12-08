package app.porchlight.tv.data

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import app.porchlight.tv.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.withContext
import okhttp3.Request
import org.json.JSONObject
import java.io.File

/**
 * New versions are published to the "tv" release of the app's public GitHub repository, with a
 * small tv-version.json beside the APK. Porchlight checks it, downloads the APK and hands it to
 * Android's installer, which asks before installing.
 */
class Updater(private val context: Context, private val http: Http) {
    sealed interface State {
        data object Idle : State
        data object Checking : State
        data class Current(val checkedAt: Long) : State
        data class Available(val version: String, val code: Int) : State
        data class Downloading(val version: String, val percent: Int) : State
        data class Ready(val version: String, val file: File) : State
        data class Failed(val message: String) : State
    }

    private val _state = MutableStateFlow<State>(State.Idle)
    val state: StateFlow<State> = _state

    suspend fun check(): State = withContext(Dispatchers.IO) {
        val s = _state.value
        if (s is State.Downloading || s is State.Ready || s is State.Checking) return@withContext s
        _state.value = State.Checking
        _state.value = try {
            val (code, body) = http.web.getText(BuildConfig.UPDATE_BASE + "tv-version.json")
            when {
                code == 404 -> State.Current(System.currentTimeMillis())
                code != 200 -> State.Failed("GitHub answered $code")
                else -> {
                    val o = JSONObject(body)
                    val newCode = o.getInt("versionCode")
                    if (newCode > BuildConfig.VERSION_CODE) State.Available(o.getString("versionName"), newCode)
                    else State.Current(System.currentTimeMillis())
                }
            }
        } catch (e: Exception) {
            State.Failed(reason(e))
        }
        _state.value
    }

    suspend fun download() = withContext(Dispatchers.IO) {
        val available = _state.value as? State.Available ?: return@withContext
        val dir = File(context.cacheDir, "updates").apply { mkdirs() }
        val file = File(dir, "Porchlight-TV.apk")
        try {
            _state.value = State.Downloading(available.version, 0)
            http.web.newCall(Request.Builder().url(BuildConfig.UPDATE_BASE + "Porchlight-TV.apk").build()).execute().use { r ->
                if (!r.isSuccessful) throw IllegalStateException("GitHub answered ${r.code}")
                val body = r.body ?: throw IllegalStateException("empty download")
                val total = body.contentLength()
                var done = 0L
                body.byteStream().use { input ->
                    file.outputStream().use { out ->
                        val buf = ByteArray(64 * 1024)
                        while (true) {
                            val n = input.read(buf)
                            if (n < 0) break
                            out.write(buf, 0, n)
                            done += n
                            if (total > 0) _state.value = State.Downloading(available.version, (done * 100 / total).toInt())
                        }
                    }
                }
            }
            _state.value = State.Ready(available.version, file)
        } catch (e: Exception) {
            file.delete()
            _state.value = State.Failed(reason(e))
        }
    }

    /** Opens Android's installer. Returns a message for the screen when it cannot. */
    fun install(): String? {
        val ready = _state.value as? State.Ready ?: return "No update is ready yet."
        if (Build.VERSION.SDK_INT >= 26 && !context.packageManager.canRequestPackageInstalls()) {
            val intent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}"))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            return try {
                context.startActivity(intent)
                "Allow Porchlight to install apps, then choose Install again."
            } catch (e: ActivityNotFoundException) {
                "Allow Porchlight to install unknown apps in your TV's settings (on Fire TV: Settings > My Fire TV > Developer options > Install unknown apps), then choose Install again."
            }
        }
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.files", ready.file)
        val intent = Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        return try {
            context.startActivity(intent)
            null
        } catch (e: ActivityNotFoundException) {
            "This TV has no app installer that Porchlight can open."
        }
    }
}
