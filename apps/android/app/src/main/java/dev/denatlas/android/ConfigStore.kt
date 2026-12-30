package dev.denatlas.android

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.core.content.edit
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Keeps the sign-in, with the password locked by a key that can't leave this phone. */
class ConfigStore(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("denatlas_config", Context.MODE_PRIVATE)

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(
                KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .build(),
            )
            generateKey()
        }
    }

    private fun lock(secret: String): String {
        val cipher = Cipher.getInstance(MODE).apply { init(Cipher.ENCRYPT_MODE, key()) }
        return Base64.encodeToString(cipher.iv + cipher.doFinal(secret.toByteArray()), Base64.NO_WRAP)
    }

    private fun unlock(locked: String): String? = runCatching {
        val bytes = Base64.decode(locked, Base64.NO_WRAP)
        val cipher = Cipher.getInstance(MODE)
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes, 0, 12))
        String(cipher.doFinal(bytes, 12, bytes.size - 12))
    }.getOrNull()

    fun load(): ServerConfig? {
        val address = prefs.getString("address", null) ?: return null
        // Versions before 1.4 kept the password as it is.
        val plain = prefs.getString("secret", null)
        val secret = plain ?: prefs.getString("locked", null)?.let(::unlock) ?: return null
        val config = ServerConfig(
            address = address,
            authMode = if (prefs.getString("authMode", null) == "API_KEY") AuthMode.API_KEY else AuthMode.PASSWORD,
            email = prefs.getString("email", "") ?: "",
            secret = secret,
            allowSelfSignedLan = prefs.getBoolean("allowSelfSignedLan", true),
        )
        if (plain != null) save(config)
        return config
    }

    fun save(config: ServerConfig) = prefs.edit(commit = true) {
        remove("secret")
        putString("address", config.normalizedAddress)
        putString("authMode", config.authMode.name)
        putString("email", config.email.trim())
        putString("locked", lock(config.secret))
        putBoolean("allowSelfSignedLan", config.allowSelfSignedLan)
    }

    fun clear() = prefs.edit(commit = true) { clear() }

    private companion object {
        const val ALIAS = "denatlas_sign_in"
        const val MODE = "AES/GCM/NoPadding"
    }
}
