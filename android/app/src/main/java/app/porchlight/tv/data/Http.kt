package app.porchlight.tv.data

import app.porchlight.tv.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

const val DEFAULT_UA = "VLC/3.0.20 LibVLC/3.0.20"

/** Two clients on one connection pool: the provider sees a VLC user agent, as with the desktop app. */
class Http(private val configs: ConfigStore) {
    private val base = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .followRedirects(true)
        .followSslRedirects(true)
        .build()

    fun userAgent(): String = configs.config.value?.userAgent?.takeIf { it.isNotBlank() } ?: DEFAULT_UA

    /** For the provider: callers set the user agent (see userAgent), which can change with Settings. */
    val provider: OkHttpClient = base

    val web: OkHttpClient = base.newBuilder()
        .addInterceptor { chain ->
            chain.proceed(chain.request().newBuilder().header("User-Agent", "Porchlight-TV/${BuildConfig.VERSION_NAME}").build())
        }
        .build()
}

/** Runs a call without blocking a thread, and cancels it with the coroutine. */
suspend fun OkHttpClient.fetch(request: Request): Response = suspendCancellableCoroutine { cont ->
    val call = newCall(request)
    cont.invokeOnCancellation { call.cancel() }
    call.enqueue(object : Callback {
        override fun onFailure(call: Call, e: IOException) { if (cont.isActive) cont.resumeWithException(e) }
        override fun onResponse(call: Call, response: Response) { cont.resume(response) }
    })
}

suspend fun OkHttpClient.getText(url: String, headers: Map<String, String> = emptyMap()): Pair<Int, String> =
    withContext(Dispatchers.IO) {
        val req = Request.Builder().url(url).apply { headers.forEach { (k, v) -> header(k, v) } }.build()
        fetch(req).use { r -> r.code to (r.body?.string() ?: "") }
    }

/** Error text without links, which could hold a login. */
fun reason(e: Throwable): String =
    (e.message ?: e.javaClass.simpleName).replace(Regex("""https?://\S+"""), "[link]")
