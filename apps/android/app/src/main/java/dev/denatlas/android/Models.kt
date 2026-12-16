package dev.denatlas.android

import java.net.URI

enum class AuthMode { PASSWORD, API_KEY }

data class ServerConfig(
    val address: String,
    val authMode: AuthMode,
    val email: String,
    val secret: String,
    val allowSelfSignedLan: Boolean,
) {
    val normalizedAddress: String
        get() = address.trim().trimEnd('/')

    val origin: String?
        get() = try {
            val u = URI(normalizedAddress)
            val port = if (u.port > 0) ":${u.port}" else ""
            if (u.scheme != null && u.host != null) "${u.scheme}://${u.host}$port" else null
        } catch (_: Exception) {
            null
        }
}

data class AtlasRecord(
    val id: String,
    val title: String,
    val url: String?,
    val text: String?,
    val source: String?,
    val createdAt: String?,
    val kind: String?,
    val summary: String?,
    val tags: List<String>,
) {
    val directUrl: String?
        get() {
            if (!url.isNullOrBlank() && (url.startsWith("http://") || url.startsWith("https://"))) {
                return url
            }
            if (!text.isNullOrBlank()) {
                val m = Regex("""https?://[^\s<>"')\]]+""").find(text)
                if (m != null) return m.value
            }
            return null
        }

    val hostBadge: String?
        get() {
            val u = directUrl ?: return null
            return try {
                val uri = URI(u)
                val host = uri.host ?: return null
                if (uri.port > 0) "$host:${uri.port}" else host
            } catch (_: Exception) {
                null
            }
        }
}

data class CatalogFacet(val name: String, val count: Int)

data class AtlasCatalog(
    val kinds: List<CatalogFacet>,
    val tags: List<CatalogFacet>,
)

data class QueryResponse(
    val records: List<AtlasRecord>,
    val totalMatched: Int,
)

data class AskResponse(
    val answer: String?,
    val model: String?,
    val records: List<AtlasRecord>,
)

data class CaptureReceipt(
    val receiptId: String,
    val count: Int,
)

data class LibrarianStatus(
    val running: Boolean,
    val phase: String?,
    val total: Int,
    val organised: Int,
    val remaining: Int,
    val model: String?,
    val unsyncedBookmarks: Int,
    val organizeInstructions: String,
    val syncHours: Int,
)
