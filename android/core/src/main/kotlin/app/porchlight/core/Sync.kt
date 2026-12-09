package app.porchlight.core

import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Sync between Porchlight installs, as in the desktop app's src/sync-core.js: the same sync code,
 * the same encryption and the same file format, so a PC and a TV can read each other's files.
 *
 * Every device writes one file, people/<person>/<device>, holding all it knows about that person:
 * where each title was left off, what was removed from Continue watching, and favourites. Devices
 * read each other's files and keep the newest change for each title.
 */
object Sync {
    const val KEEP_REMOVALS = 180L * 86_400_000L
    private const val PREFIX = "PL1-"
    private val random = SecureRandom()

    data class Link(val repo: String, val token: String, val person: String, val key: String, val name: String)

    data class Progress(val pos: Double, val dur: Double, val done: Boolean, val at: Long)
    data class Fav(val on: Boolean, val at: Long)

    /** Positions and lengths in seconds; at = when it changed (ms since 1970). */
    data class State(
        val progress: MutableMap<String, Progress> = HashMap(),
        val gone: MutableMap<String, Long> = HashMap(),
        val fav: MutableMap<String, Fav> = HashMap(),
    ) {
        fun copy(): State = State(HashMap(progress), HashMap(gone), HashMap(fav))
    }

    fun randomId(): String = ByteArray(6).also(random::nextBytes).joinToString("") { "%02x".format(it) }
    fun newKey(): String = B64.encode(ByteArray(32).also(random::nextBytes), url = true)

    // ---------- codes ----------
    fun makeCode(l: Link): String =
        PREFIX + B64.encode(listOf("1", l.repo, l.token, l.person, l.key, l.name.replace(Regex("""\s+"""), " ").trim()).joinToString("\n").toByteArray(Charsets.UTF_8), url = true)

    fun readCode(text: String): Link {
        val clean = text.replace(Regex("""\s+"""), "")
        require(clean.startsWith(PREFIX)) { "That is not a Porchlight sync code. It starts with PL1-." }
        val lines = runCatching { String(B64.decode(clean.substring(PREFIX.length)), Charsets.UTF_8).split('\n') }.getOrDefault(emptyList())
        val ok = lines.size >= 5 && lines[0] == "1" && Regex("""^[\w.-]+/[\w.-]+$""").matches(lines[1]) && lines[2].isNotEmpty() &&
            Regex("""^[0-9a-f]{12}$""").matches(lines[3]) && runCatching { B64.decode(lines[4]).size == 32 }.getOrDefault(false)
        require(ok) { "That sync code is incomplete. Copy all of it and try again." }
        return Link(lines[1], lines[2], lines[3], lines[4], lines.getOrElse(5) { "" })
    }

    // ---------- encryption: AES-256-GCM, 12-byte nonce + text + 16-byte tag ----------
    fun encrypt(key: String, plain: String): ByteArray {
        val iv = ByteArray(12).also(random::nextBytes)
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, SecretKeySpec(B64.decode(key), "AES"), GCMParameterSpec(128, iv))
        return iv + c.doFinal(plain.toByteArray(Charsets.UTF_8))
    }

    fun decrypt(key: String, data: ByteArray): String {
        require(data.size >= 28) { "too short" }
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.DECRYPT_MODE, SecretKeySpec(B64.decode(key), "AES"), GCMParameterSpec(128, data, 0, 12))
        return String(c.doFinal(data, 12, data.size - 12), Charsets.UTF_8)
    }

    // ---------- file format ----------
    private fun round1(x: Double) = Math.round(x * 10) / 10.0
    private fun num(x: Double): String = if (x == Math.floor(x) && !x.isInfinite() && Math.abs(x) < 1e15) x.toLong().toString() else x.toString()

    fun toFile(s: State, device: String, now: Long = System.currentTimeMillis()): String {
        val sb = StringBuilder()
        sb.append("{\"v\":1,\"device\":").append(Json.quote(device)).append(",\"at\":").append(now).append(",\"progress\":{")
        s.progress.entries.forEachIndexed { n, (id, p) ->
            if (n > 0) sb.append(',')
            sb.append(Json.quote(id)).append(":[").append(num(round1(p.pos))).append(',').append(num(round1(p.dur))).append(',')
                .append(if (p.done) 1 else 0).append(',').append(p.at).append(']')
        }
        sb.append("},\"gone\":{")
        s.gone.entries.forEachIndexed { n, (id, at) -> if (n > 0) sb.append(','); sb.append(Json.quote(id)).append(':').append(at) }
        sb.append("},\"fav\":{")
        s.fav.entries.forEachIndexed { n, (id, f) -> if (n > 0) sb.append(','); sb.append(Json.quote(id)).append(":[").append(if (f.on) 1 else 0).append(',').append(f.at).append(']') }
        return sb.append("}}").toString()
    }

    fun fromFile(text: String): State {
        val o = Json.parse(text) as? Map<*, *> ?: error("not an object")
        val s = State()
        (o["progress"] as? Map<*, *>)?.forEach { (id, v) ->
            val a = v as? List<*> ?: return@forEach
            if (a.size >= 4) s.progress[id as String] = Progress(d(a[0]), d(a[1]), d(a[2]) != 0.0, d(a[3]).toLong())
        }
        (o["gone"] as? Map<*, *>)?.forEach { (id, v) -> s.gone[id as String] = d(v).toLong() }
        (o["fav"] as? Map<*, *>)?.forEach { (id, v) ->
            val a = v as? List<*> ?: return@forEach
            if (a.size >= 2) s.fav[id as String] = Fav(d(a[0]) != 0.0, d(a[1]).toLong())
        }
        return s
    }

    private fun d(x: Any?): Double = when (x) { is Number -> x.toDouble(); is Boolean -> if (x) 1.0 else 0.0; else -> 0.0 }

    // ---------- merging ----------
    /** Brings another device's changes into ours; the newest change for each title wins. True if `local` changed. */
    fun merge(local: State, remote: State): Boolean {
        var changed = false
        for ((id, at) in remote.gone) if (at > (local.gone[id] ?: 0L)) { local.gone[id] = at; changed = true }
        for ((id, r) in remote.progress) {
            val l = local.progress[id]
            if (r.at > (local.gone[id] ?: 0L) && (l == null || r.at > l.at)) { local.progress[id] = r; changed = true }
        }
        for ((id, at) in local.gone) {
            val l = local.progress[id]
            if (l != null && l.at <= at) { local.progress.remove(id); changed = true }
        }
        for ((id, r) in remote.fav) {
            val l = local.fav[id]
            if (l == null || r.at > l.at) { local.fav[id] = r; changed = true }
        }
        return changed
    }

    fun prune(s: State, now: Long = System.currentTimeMillis()): State {
        s.gone.entries.removeAll { now - it.value > KEEP_REMOVALS }
        s.fav.entries.removeAll { !it.value.on && now - it.value.at > KEEP_REMOVALS }
        return s
    }

    /** Changes whenever the state does, to tell whether it needs uploading again. */
    fun fingerprint(s: State): String {
        val md = MessageDigest.getInstance("SHA-1")
        for ((id, p) in s.progress.toSortedMap()) md.update("p$id:${round1(p.pos)}:${round1(p.dur)}:${p.done}:${p.at};".toByteArray())
        for ((id, at) in s.gone.toSortedMap()) md.update("g$id:$at;".toByteArray())
        for ((id, f) in s.fav.toSortedMap()) md.update("f$id:${f.on}:${f.at};".toByteArray())
        return md.digest().joinToString("") { "%02x".format(it) }
    }
}

/** Base64 for codes, keys and GitHub's file contents. Reads both alphabets, with or without padding and line breaks. */
object B64 {
    private const val STD = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
    private const val URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
    private val back = IntArray(128) { -1 }.also { t -> STD.forEachIndexed { i, c -> t[c.code] = i }; t['-'.code] = 62; t['_'.code] = 63 }

    fun encode(data: ByteArray, url: Boolean = false): String {
        val abc = if (url) URL else STD
        val sb = StringBuilder((data.size + 2) / 3 * 4)
        var i = 0
        while (i + 2 < data.size) {
            val n = (data[i].toInt() and 255 shl 16) or (data[i + 1].toInt() and 255 shl 8) or (data[i + 2].toInt() and 255)
            sb.append(abc[n shr 18]).append(abc[n shr 12 and 63]).append(abc[n shr 6 and 63]).append(abc[n and 63])
            i += 3
        }
        val rest = data.size - i
        if (rest > 0) {
            val n = (data[i].toInt() and 255 shl 16) or (if (rest == 2) data[i + 1].toInt() and 255 shl 8 else 0)
            sb.append(abc[n shr 18]).append(abc[n shr 12 and 63])
            if (rest == 2) sb.append(abc[n shr 6 and 63])
            if (!url) sb.append(if (rest == 2) "=" else "==")
        }
        return sb.toString()
    }

    fun decode(text: String): ByteArray {
        val out = java.io.ByteArrayOutputStream(text.length * 3 / 4)
        var buf = 0
        var bits = 0
        for (c in text) {
            if (c == '=' || c.isWhitespace()) continue
            val v = if (c.code < 128) back[c.code] else -1
            require(v >= 0) { "not base64" }
            buf = (buf shl 6) or v
            bits += 6
            if (bits >= 8) { bits -= 8; out.write(buf shr bits and 255) }
        }
        return out.toByteArray()
    }
}

/** Just enough JSON for the sync files: objects, arrays, strings, numbers, true, false, null. */
object Json {
    fun quote(s: String): String {
        val sb = StringBuilder("\"")
        for (c in s) when {
            c == '"' -> sb.append("\\\"")
            c == '\\' -> sb.append("\\\\")
            c < ' ' -> sb.append("\\u%04x".format(c.code))
            else -> sb.append(c)
        }
        return sb.append('"').toString()
    }

    fun parse(text: String): Any? {
        val p = Parser(text)
        val v = p.value()
        p.space()
        require(p.at == text.length) { "trailing text" }
        return v
    }

    private class Parser(val s: String) {
        var at = 0
        fun space() { while (at < s.length && s[at].isWhitespace()) at++ }
        fun value(): Any? {
            space()
            require(at < s.length) { "unexpected end" }
            return when (val c = s[at]) {
                '{' -> obj()
                '[' -> arr()
                '"' -> str()
                't' -> word("true", true)
                'f' -> word("false", false)
                'n' -> word("null", null)
                else -> if (c == '-' || c.isDigit()) number() else error("unexpected '$c'")
            }
        }
        fun word(w: String, v: Any?): Any? { require(s.startsWith(w, at)) { "bad word" }; at += w.length; return v }
        fun number(): Double {
            val start = at
            while (at < s.length && (s[at].isDigit() || s[at] in "+-.eE")) at++
            return s.substring(start, at).toDouble()
        }
        fun str(): String {
            at++
            val sb = StringBuilder()
            while (true) {
                require(at < s.length) { "unterminated string" }
                val c = s[at++]
                when (c) {
                    '"' -> return sb.toString()
                    '\\' -> {
                        val e = s[at++]
                        when (e) {
                            'n' -> sb.append('\n'); 't' -> sb.append('\t'); 'r' -> sb.append('\r'); 'b' -> sb.append('\b'); 'f' -> sb.append('\u000c')
                            'u' -> { sb.append(s.substring(at, at + 4).toInt(16).toChar()); at += 4 }
                            else -> sb.append(e)
                        }
                    }
                    else -> sb.append(c)
                }
            }
        }
        fun obj(): Map<String, Any?> {
            at++
            val m = LinkedHashMap<String, Any?>()
            space()
            if (s[at] == '}') { at++; return m }
            while (true) {
                space()
                val k = str()
                space()
                require(s[at++] == ':') { "expected :" }
                m[k] = value()
                space()
                when (s[at++]) { ',' -> continue; '}' -> return m; else -> error("expected , or }") }
            }
        }
        fun arr(): List<Any?> {
            at++
            val l = ArrayList<Any?>()
            space()
            if (s[at] == ']') { at++; return l }
            while (true) {
                l += value()
                space()
                when (s[at++]) { ',' -> continue; ']' -> return l; else -> error("expected , or ]") }
            }
        }
    }
}
