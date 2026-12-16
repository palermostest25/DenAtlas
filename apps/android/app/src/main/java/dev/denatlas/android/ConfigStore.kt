package dev.denatlas.android

import android.content.Context

class ConfigStore(context: Context) {
    private val prefs = context.getSharedPreferences("denatlas_config", Context.MODE_PRIVATE)

    fun load(): ServerConfig? {
        val address = prefs.getString("address", null) ?: return null
        val secret = prefs.getString("secret", null) ?: return null
        val mode = if (prefs.getString("authMode", "PASSWORD") == "API_KEY") {
            AuthMode.API_KEY
        } else {
            AuthMode.PASSWORD
        }
        return ServerConfig(
            address = address,
            authMode = mode,
            email = prefs.getString("email", "") ?: "",
            secret = secret,
            allowSelfSignedLan = prefs.getBoolean("allowSelfSignedLan", true),
        )
    }

    fun save(config: ServerConfig) {
        prefs.edit()
            .putString("address", config.normalizedAddress)
            .putString("authMode", config.authMode.name)
            .putString("email", config.email.trim())
            .putString("secret", config.secret)
            .putBoolean("allowSelfSignedLan", config.allowSelfSignedLan)
            .apply()
    }

    fun clear() {
        prefs.edit().clear().apply()
    }
}
