package app.porchlight.core

import java.security.MessageDigest

/**
 * Stable ids that do not depend on the link, so favourites and progress survive a password change.
 * Same scheme as buildLibrary in the desktop app. Links are deduplicated as they stream in, keeping
 * the first; only 64-bit hashes are kept, so a library of 300,000 entries needs a few megabytes.
 */
class LibraryIds {
    private val seenUrls = LongSet()
    private val seenKeys = LongIntMap()

    /** The entry's id, or null if its link was already seen. */
    fun idFor(e: Entry): String? {
        if (!seenUrls.add(hash64(sha1(e.url)))) return null
        val key = if (e.kind == Kind.SERIES) "series|${Titles.norm(e.show)}|${e.season}|${e.episode}|${e.name}"
        else "${e.kind.label}|${e.name}|${e.group}"
        val digest = sha1(key)
        val n = seenKeys.increment(hash64(digest))
        return if (n == 0) hex16(digest) else hex16(sha1("$key|$n"))
    }

    companion object {
        private val SPACES = Regex("""[^\p{L}\p{N}]+""")

        fun showId(show: String): String {
            val name = show.lowercase().replace(SPACES, " ").trim().ifEmpty { show }
            return hex16(sha1("show|$name"))
        }

        private fun sha1(s: String): ByteArray = MessageDigest.getInstance("SHA-1").digest(s.toByteArray(Charsets.UTF_8))
        private fun hash64(d: ByteArray): Long {
            var h = 0L
            for (i in 0 until 8) h = (h shl 8) or (d[i].toLong() and 0xff)
            return h
        }
        private const val HEX = "0123456789abcdef"
        private fun hex16(d: ByteArray): String {
            val sb = StringBuilder(16)
            for (i in 0 until 8) {
                val b = d[i].toInt() and 0xff
                sb.append(HEX[b shr 4]).append(HEX[b and 15])
            }
            return sb.toString()
        }
    }
}

/** Open-addressing set of longs (0 is stored separately). */
class LongSet {
    private var keys = LongArray(1 shl 14)
    private var size = 0
    private var hasZero = false

    /** true if the value was not there before. */
    fun add(v: Long): Boolean {
        if (v == 0L) return !hasZero.also { hasZero = true }
        if ((size + 1) * 2 > keys.size) grow()
        return insert(keys, v).also { if (it) size++ }
    }

    private fun insert(table: LongArray, v: Long): Boolean {
        val mask = table.size - 1
        var i = mix(v) and mask
        while (true) {
            val k = table[i]
            if (k == 0L) { table[i] = v; return true }
            if (k == v) return false
            i = (i + 1) and mask
        }
    }

    private fun grow() {
        val old = keys
        keys = LongArray(old.size * 2)
        for (k in old) if (k != 0L) insert(keys, k)
    }
}

/** Open-addressing map of long to count. increment returns the count before the increment. */
class LongIntMap {
    private var keys = LongArray(1 shl 14)
    private var values = IntArray(1 shl 14)
    private var size = 0
    private var zero = -1

    fun increment(v: Long): Int {
        if (v == 0L) { zero++; return zero }
        if ((size + 1) * 2 > keys.size) grow()
        val mask = keys.size - 1
        var i = mix(v) and mask
        while (true) {
            val k = keys[i]
            if (k == 0L) { keys[i] = v; values[i] = 1; size++; return 0 }
            if (k == v) return values[i]++
            i = (i + 1) and mask
        }
    }

    private fun grow() {
        val oldK = keys
        val oldV = values
        keys = LongArray(oldK.size * 2)
        values = IntArray(oldK.size * 2)
        val mask = keys.size - 1
        for (j in oldK.indices) {
            val k = oldK[j]
            if (k == 0L) continue
            var i = mix(k) and mask
            while (keys[i] != 0L) i = (i + 1) and mask
            keys[i] = k
            values[i] = oldV[j]
        }
    }
}

private fun mix(v: Long): Int {
    var h = v * -0x61c8864680b583ebL
    h = h xor (h ushr 32)
    return h.toInt() and Int.MAX_VALUE
}
