package app.porchlight.tv.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** What the user typed or sent from their phone. Never logged, never shown back in full. */
data class Config(
    val url: String,
    val extra: List<String> = emptyList(),
    val userAgent: String = "",
    val tmdbKey: String = "",
)

/**
 * Keeps the playlist link and TMDB key encrypted with a key that never leaves the Android
 * keystore, in the app's private storage. Backups are switched off in the manifest.
 */
class ConfigStore(context: Context) {
    private val file = File(context.filesDir, "config.bin")
    private val _config = MutableStateFlow(load())
    val config: StateFlow<Config?> = _config

    fun save(c: Config?) {
        if (c == null) {
            file.delete()
        } else {
            val json = JSONObject()
                .put("url", c.url)
                .put("extra", JSONArray(c.extra))
                .put("userAgent", c.userAgent)
                .put("tmdbKey", c.tmdbKey)
            val tmp = File(file.path + ".tmp")
            tmp.writeText(encrypt(json.toString()))
            tmp.renameTo(file)
        }
        _config.value = c
    }

    private fun load(): Config? = runCatching {
        if (!file.exists()) return null
        val o = JSONObject(decrypt(file.readText()))
        val extra = o.optJSONArray("extra")
        Config(
            url = o.getString("url"),
            extra = if (extra == null) emptyList() else List(extra.length()) { extra.getString(it) },
            userAgent = o.optString("userAgent"),
            tmdbKey = o.optString("tmdbKey"),
        )
    }.getOrNull()

    companion object {
        private const val ALIAS = "porchlight-settings"
        private const val TRANSFORM = "AES/GCM/NoPadding"

        private fun key(): SecretKey {
            val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            (ks.getKey(ALIAS, null) as? SecretKey)?.let { return it }
            val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
            gen.init(
                KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .build()
            )
            return gen.generateKey()
        }

        /** Also used for the sync codes (see SyncEngine). */
        internal fun encrypt(plain: String): String {
            val cipher = Cipher.getInstance(TRANSFORM)
            cipher.init(Cipher.ENCRYPT_MODE, key())
            val out = cipher.iv + cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
            return Base64.encodeToString(out, Base64.NO_WRAP)
        }

        internal fun decrypt(text: String): String {
            val all = Base64.decode(text, Base64.NO_WRAP)
            val cipher = Cipher.getInstance(TRANSFORM)
            cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, all, 0, 12))
            return String(cipher.doFinal(all, 12, all.size - 12), Charsets.UTF_8)
        }
    }
}
