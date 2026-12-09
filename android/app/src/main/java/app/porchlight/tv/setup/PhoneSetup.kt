package app.porchlight.tv.setup

import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.Inet4Address
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder
import java.security.SecureRandom
import kotlin.concurrent.thread

/**
 * Typing a long playlist link with a remote is miserable, so while the Welcome or Settings screen is
 * open Porchlight serves a small form on the home network. The phone opens the address (or scans the
 * QR code), and the TV only accepts what comes with the six-digit code shown on screen. Five wrong
 * codes stop the form until the screen is opened again.
 */
class PhoneSetup(
    private val onSubmit: (Fields) -> String,
    fixedCode: String? = null,
) {
    data class Fields(val url: String, val tmdbKey: String, val extra: String, val userAgent: String, val syncCode: String = "")

    val code: String = fixedCode ?: (SecureRandom().nextInt(900_000) + 100_000).toString()
    private var server: ServerSocket? = null
    private var failures = 0
    @Volatile var address: String? = null
        private set

    fun start(): String? {
        if (server != null) return address
        for (port in PORTS) {
            try {
                val s = ServerSocket()
                s.reuseAddress = true
                s.bind(InetSocketAddress(port))
                server = s
                address = lanAddress()?.let { "http://$it:$port" }
                thread(name = "phone-setup", isDaemon = true) { serve(s) }
                return address
            } catch (_: Exception) {
            }
        }
        return null
    }

    fun stop() {
        runCatching { server?.close() }
        server = null
    }

    private fun serve(s: ServerSocket) {
        while (!s.isClosed) {
            val socket = try { s.accept() } catch (_: Exception) { break }
            thread(isDaemon = true) { runCatching { socket.use { handle(it) } } }
        }
    }

    private fun handle(socket: Socket) {
        socket.soTimeout = 15_000
        val input = BufferedInputStream(socket.getInputStream())
        val requestLine = readLine(input) ?: return
        val headers = HashMap<String, String>()
        while (true) {
            val line = readLine(input) ?: return
            if (line.isEmpty()) break
            val colon = line.indexOf(':')
            if (colon > 0) headers[line.substring(0, colon).trim().lowercase()] = line.substring(colon + 1).trim()
        }
        val parts = requestLine.split(' ')
        val method = parts.getOrElse(0) { "" }
        val target = parts.getOrElse(1) { "/" }
        val path = target.substringBefore('?')
        val query = parseForm(target.substringAfter('?', ""))

        val (status, html) = when {
            method == "GET" && path == "/" -> 200 to page(form(query["c"].orEmpty()))
            method == "POST" && path == "/save" -> {
                val length = headers["content-length"]?.toIntOrNull() ?: 0
                if (length > 64 * 1024) 413 to page(message("That is too much text."))
                else submit(parseForm(String(readBody(input, length), Charsets.UTF_8)))
            }
            else -> 404 to page(message("Not found."))
        }
        val body = html.toByteArray(Charsets.UTF_8)
        val out = socket.getOutputStream()
        out.write(
            ("HTTP/1.1 $status ${if (status == 200) "OK" else "Error"}\r\nContent-Type: text/html; charset=utf-8\r\n" +
                "Content-Length: ${body.size}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n").toByteArray()
        )
        out.write(body)
        out.flush()
    }

    private fun submit(fields: Map<String, String>): Pair<Int, String> {
        synchronized(this) {
            if (failures >= 5) return 403 to page(message("Too many wrong codes. Open Settings on the TV again for a new code."))
            if (fields["code"]?.trim() != code) {
                failures++
                if (failures >= 5) stop()
                return 403 to page(form(fields["code"].orEmpty(), "That code does not match the one on the TV."))
            }
        }
        val result = onSubmit(Fields(fields["url"].orEmpty().trim(), fields["tmdb"].orEmpty().trim(), fields["extra"].orEmpty().trim(), fields["ua"].orEmpty().trim(), fields["sync"].orEmpty().trim()))
        return 200 to page(message(result))
    }

    private fun readLine(input: InputStream): String? {
        val buf = ByteArrayOutputStream()
        while (true) {
            val b = input.read()
            if (b < 0) return if (buf.size() == 0) null else buf.toString("UTF-8")
            if (b == '\n'.code) return buf.toString("UTF-8").trimEnd('\r')
            if (buf.size() > 16_384) return null
            buf.write(b)
        }
    }

    private fun readBody(input: InputStream, length: Int): ByteArray {
        val out = ByteArray(length)
        var at = 0
        while (at < length) {
            val n = input.read(out, at, length - at)
            if (n < 0) break
            at += n
        }
        return out.copyOf(at)
    }

    private fun parseForm(s: String): Map<String, String> = s.split('&').filter { it.isNotEmpty() }.associate {
        val k = it.substringBefore('=')
        val v = it.substringAfter('=', "")
        URLDecoder.decode(k, "UTF-8") to URLDecoder.decode(v, "UTF-8")
    }

    private fun esc(s: String) = s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;")

    private fun form(prefill: String, error: String = "") = """
<h1>Set up Porchlight</h1>
<p>Fill in what you need and press <b>Send to TV</b>. Leave a box empty to keep what the TV already has.</p>
${if (error.isNotEmpty()) "<p class=err>${esc(error)}</p>" else ""}
<form method=post action=/save autocomplete=off>
<label>Code shown on the TV<input name=code inputmode=numeric pattern="[0-9]{6}" required value="${esc(prefill)}"></label>
<label>M3U playlist link<input name=url type=url placeholder="https://…"></label>
<label>TMDB key <small>(optional: posters, genres and plots)</small><input name=tmdb></label>
<label>Extra playlists <small>(optional, one link per line)</small><textarea name=extra rows=3></textarea></label>
<label>User agent <small>(leave blank unless your provider asks for one)</small><input name=ua></label>
<label>Sync code <small>(optional: from Porchlight on your PC, Settings, Sync. Starts with PL1-)</small><textarea name=sync rows=3 spellcheck=false autocapitalize=off></textarea></label>
<button>Send to TV</button>
</form>
<p class=small>This page only works on your home network while Porchlight's setup screen is open. Links and keys are stored encrypted on the TV.</p>
"""

    private fun message(text: String) = "<h1>Porchlight</h1><p>${esc(text)}</p>"

    private fun page(body: String) = """<!doctype html><html lang=en><head><meta charset=utf-8>
<meta name=viewport content="width=device-width,initial-scale=1"><title>Porchlight setup</title>
<style>
body{margin:0;padding:24px;background:#14120f;color:#f4efe6;font:16px/1.5 system-ui,sans-serif}
h1{font-size:24px;margin:0 0 12px}h1:before{content:"";display:inline-block;width:14px;height:14px;border-radius:50%;background:#f2a93b;box-shadow:0 0 14px 4px #f2a93b88;margin-right:12px}
label{display:block;margin:16px 0 0;color:#a59c8d;font-size:14px}
input,textarea{display:block;width:100%;box-sizing:border-box;margin-top:6px;padding:12px;border-radius:10px;border:1px solid #35302a;background:#1d1a16;color:#f4efe6;font:inherit}
button{margin-top:22px;width:100%;padding:14px;border:0;border-radius:10px;background:#f2a93b;color:#1c1405;font:600 17px system-ui,sans-serif}
.err{color:#ffb4a2}.small{color:#a59c8d;font-size:13px;margin-top:22px}small{color:#7d7568}
</style></head><body>$body</body></html>"""

    companion object {
        private val PORTS = listOf(8642, 8643, 8644, 8645)

        /** The TV's address on the home network (Wi-Fi or Ethernet). */
        fun lanAddress(): String? = runCatching {
            NetworkInterface.getNetworkInterfaces().toList()
                .filter { it.isUp && !it.isLoopback && !it.isVirtual }
                .sortedBy { if (it.name.startsWith("wlan") || it.name.startsWith("eth")) 0 else 1 }
                .flatMap { it.inetAddresses.toList() }
                .firstOrNull { it is Inet4Address && it.isSiteLocalAddress }
                ?.hostAddress
        }.getOrNull()
    }
}
