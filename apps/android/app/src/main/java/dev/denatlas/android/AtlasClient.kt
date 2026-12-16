package dev.denatlas.android

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.security.SecureRandom
import java.security.cert.X509Certificate
import java.util.UUID
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager

class AtlasClient(val config: ServerConfig) {
    private val cookies = linkedMapOf<String, String>()

    private fun isPrivateIpv4(host: String): Boolean {
        val parts = host.split(".").mapNotNull { it.toIntOrNull() }
        if (parts.size != 4 || parts.any { it !in 0..255 }) return false
        return parts[0] == 10 ||
            (parts[0] == 192 && parts[1] == 168) ||
            (parts[0] == 172 && parts[1] in 16..31)
    }

    private val lanSslFactory by lazy {
        val trustAll = arrayOf<TrustManager>(object : X509TrustManager {
            override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) {}
            override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {}
            override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
        })
        SSLContext.getInstance("TLS").apply { init(null, trustAll, SecureRandom()) }.socketFactory
    }

    private fun openConnection(path: String, method: String, body: String?): HttpURLConnection {
        val url = URL(config.normalizedAddress + path)
        val conn = url.openConnection() as HttpURLConnection
        if (conn is HttpsURLConnection && config.allowSelfSignedLan && isPrivateIpv4(url.host)) {
            conn.sslSocketFactory = lanSslFactory
            conn.setHostnameVerifier { hostname, _ -> isPrivateIpv4(hostname) }
        }
        conn.requestMethod = method
        conn.connectTimeout = 20_000
        conn.readTimeout = 90_000
        conn.instanceFollowRedirects = false
        config.origin?.let { conn.setRequestProperty("Origin", it) }
        if (config.authMode == AuthMode.API_KEY) {
            conn.setRequestProperty("Authorization", "Bearer ${config.secret}")
        } else if (cookies.isNotEmpty()) {
            conn.setRequestProperty("Cookie", cookies.entries.joinToString("; ") { "${it.key}=${it.value}" })
        }
        if (body != null) {
            val bytes = body.toByteArray(Charsets.UTF_8)
            conn.doOutput = true
            conn.setRequestProperty("Content-Type", "application/json")
            conn.setRequestProperty("Content-Length", bytes.size.toString())
            conn.outputStream.use { it.write(bytes) }
        }
        return conn
    }

    private fun saveCookies(conn: HttpURLConnection) {
        val headers = conn.headerFields["Set-Cookie"] ?: conn.headerFields["set-cookie"] ?: return
        for (raw in headers) {
            val first = raw.substringBefore(";")
            val idx = first.indexOf("=")
            if (idx > 0) {
                cookies[first.substring(0, idx).trim()] = first.substring(idx + 1).trim()
            }
        }
    }

    private suspend fun requestJson(
        path: String,
        method: String = "GET",
        payload: JSONObject? = null,
        allowRetryAuth: Boolean = true,
    ): JSONObject = withContext(Dispatchers.IO) {
        val conn = openConnection(path, method, payload?.toString())
        try {
            val status = conn.responseCode
            saveCookies(conn)
            val stream = if (status in 200..299) conn.inputStream else conn.errorStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
            if (status == 401 && allowRetryAuth && config.authMode == AuthMode.PASSWORD) {
                signInInternal()
                return@withContext requestJson(path, method, payload, false)
            }
            if (status !in 200..299) {
                val err = try {
                    JSONObject(text).optString("error").ifBlank { JSONObject(text).optString("message") }
                } catch (_: Exception) {
                    ""
                }
                throw IOException(err.ifBlank { "Server returned HTTP $status" })
            }
            if (text.isBlank()) JSONObject() else JSONObject(text)
        } finally {
            conn.disconnect()
        }
    }

    private fun signInInternal() {
        val body = JSONObject()
            .put("email", config.email.trim())
            .put("password", config.secret)
        val conn = openConnection("/api/auth/sign-in/email", "POST", body.toString())
        try {
            val status = conn.responseCode
            saveCookies(conn)
            if (status !in 200..299) {
                throw IOException("Sign in failed (HTTP $status)")
            }
        } finally {
            conn.disconnect()
        }
    }

    suspend fun signIn() = withContext(Dispatchers.IO) {
        if (config.authMode == AuthMode.API_KEY) {
            query("", null, null, 1)
        } else {
            signInInternal()
        }
    }

    suspend fun query(q: String, kind: String?, tag: String?, limit: Int = 50): QueryResponse {
        val parts = mutableListOf("limit=$limit")
        if (q.isNotBlank()) parts += "q=${URLEncoder.encode(q.trim(), "UTF-8")}"
        if (!kind.isNullOrBlank()) parts += "kind=${URLEncoder.encode(kind, "UTF-8")}"
        if (!tag.isNullOrBlank()) parts += "tag=${URLEncoder.encode(tag, "UTF-8")}"
        val json = requestJson("/api/atlas?" + parts.joinToString("&"))
        val recs = parseRecords(json.optJSONArray("records"))
        return QueryResponse(recs, json.optInt("totalMatched", recs.size))
    }

    suspend fun catalog(): AtlasCatalog {
        val json = requestJson("/api/atlas?catalog")
        return AtlasCatalog(
            kinds = parseFacets(json.optJSONArray("kinds")),
            tags = parseFacets(json.optJSONArray("tags")),
        )
    }

    suspend fun ask(question: String): AskResponse {
        val json = requestJson(
            "/api/atlas?ask",
            "POST",
            JSONObject().put("question", question.trim()),
        )
        return AskResponse(
            answer = json.optString("answer").ifBlank { null },
            model = json.optString("model").ifBlank { null },
            records = parseRecords(json.optJSONArray("records")),
        )
    }

    suspend fun capture(text: String, why: String?): CaptureReceipt {
        val body = JSONObject()
            .put("requestId", UUID.randomUUID().toString())
            .put("text", text)
        if (!why.isNullOrBlank()) body.put("why", why.trim())
        val json = requestJson("/api/atlas", "POST", body)
        return CaptureReceipt(
            receiptId = json.optString("receiptId"),
            count = json.optInt("count", 1),
        )
    }

    suspend fun undo(receiptId: String) {
        requestJson("/api/atlas", "DELETE", JSONObject().put("receiptId", receiptId))
    }

    suspend fun librarianStatus(): LibrarianStatus {
        return parseLibrarian(requestJson("/api/atlas?librarian"))
    }

    suspend fun librarianAction(
        action: String,
        instructions: String? = null,
        saveInstructions: Boolean = false,
        includeEdited: Boolean = false,
    ): LibrarianStatus {
        val body = JSONObject().put("action", action)
        if (!instructions.isNullOrBlank()) body.put("instructions", instructions.trim())
        if (saveInstructions) body.put("saveInstructions", true)
        if (includeEdited) body.put("includeEdited", true)
        return parseLibrarian(requestJson("/api/atlas?librarian", "POST", body))
    }

    private fun parseRecords(arr: JSONArray?): List<AtlasRecord> {
        if (arr == null) return emptyList()
        val out = ArrayList<AtlasRecord>(arr.length())
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val tagsArr = o.optJSONArray("tags")
            val tags = buildList {
                if (tagsArr != null) {
                    for (t in 0 until tagsArr.length()) {
                        val s = tagsArr.optString(t)
                        if (s.isNotBlank()) add(s)
                    }
                }
            }
            out += AtlasRecord(
                id = o.optString("id"),
                title = o.optString("title", "Untitled"),
                url = o.optString("url").ifBlank { null },
                text = o.optString("text").ifBlank { null },
                source = o.optString("source").ifBlank { null },
                createdAt = o.optString("createdAt").ifBlank { null },
                kind = o.optString("kind").ifBlank { null },
                summary = o.optString("summary").ifBlank { null },
                tags = tags,
            )
        }
        return out
    }

    private fun parseFacets(arr: JSONArray?): List<CatalogFacet> {
        if (arr == null) return emptyList()
        return buildList {
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                add(CatalogFacet(o.optString("name"), o.optInt("count", 0)))
            }
        }
    }

    private fun parseLibrarian(o: JSONObject): LibrarianStatus {
        val syncObj = o.optJSONObject("sync")
        return LibrarianStatus(
            running = o.optBoolean("running", false),
            phase = o.optString("phase").ifBlank { null },
            total = o.optInt("total", 0),
            organised = o.optInt("organised", 0),
            remaining = o.optInt("remaining", 0),
            model = o.optString("model").ifBlank { null },
            unsyncedBookmarks = o.optInt("unsyncedBookmarks", 0),
            organizeInstructions = o.optString("organizeInstructions", ""),
            syncHours = syncObj?.optInt("intervalHours", 0) ?: 0,
        )
    }
}
