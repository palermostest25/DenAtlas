package dev.denatlas.android

import android.annotation.SuppressLint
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
import java.util.concurrent.ConcurrentHashMap
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager

/** The server answered, but not with what was asked for. */
class ServerException(val status: Int, message: String) : IOException(message)

class AtlasClient(val config: ServerConfig) {
    private val cookies = sessions.getOrPut("${config.normalizedAddress} ${config.email}") { ConcurrentHashMap() }

    private fun isPrivateIpv4(host: String): Boolean {
        val parts = host.split(".").mapNotNull { it.toIntOrNull() }
        if (parts.size != 4 || parts.any { it !in 0..255 }) return false
        return parts[0] == 10 ||
            (parts[0] == 192 && parts[1] == 168) ||
            (parts[0] == 172 && parts[1] in 16..31)
    }

    /** Only used for home network addresses, and only when it's switched on. */
    private val lanSslFactory by lazy {
        @SuppressLint("CustomX509TrustManager")
        val trustAll = object : X509TrustManager {
            @SuppressLint("TrustAllX509TrustManager")
            override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) {}

            @SuppressLint("TrustAllX509TrustManager")
            override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {}
            override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
        }
        SSLContext.getInstance("TLS").apply { init(null, arrayOf<TrustManager>(trustAll), SecureRandom()) }.socketFactory
    }

    private fun openConnection(path: String, method: String, body: String?): HttpURLConnection {
        val url = URL(config.normalizedAddress + path)
        val conn = url.openConnection() as HttpURLConnection
        if (conn is HttpsURLConnection && config.allowSelfSignedLan && isPrivateIpv4(url.host)) {
            conn.sslSocketFactory = lanSslFactory
            conn.setHostnameVerifier { hostname, _ -> isPrivateIpv4(hostname) }
        }
        // HttpURLConnection has no PATCH, and nothing here needs it.
        conn.requestMethod = method
        conn.connectTimeout = 12_000
        conn.readTimeout = 95_000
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
            conn.setFixedLengthStreamingMode(bytes.size)
            conn.outputStream.use { it.write(bytes) }
        }
        return conn
    }

    private fun saveCookies(conn: HttpURLConnection) {
        val headers = conn.headerFields.entries.firstOrNull { it.key.equals("Set-Cookie", true) }?.value ?: return
        for (raw in headers) {
            val first = raw.substringBefore(";")
            val idx = first.indexOf("=")
            if (idx > 0) cookies[first.substring(0, idx).trim()] = first.substring(idx + 1).trim()
        }
    }

    private suspend fun request(path: String, method: String = "GET", payload: JSONObject? = null): JSONObject =
        withContext(Dispatchers.IO) {
            try {
                send(path, method, payload, config.authMode == AuthMode.PASSWORD)
            } catch (e: ServerException) {
                throw e
            } catch (_: IOException) {
                throw IOException("Can’t reach your server.")
            }
        }

    private fun send(path: String, method: String, payload: JSONObject?, signInAgain: Boolean): JSONObject {
        val session = cookies.toMap()
        val conn = openConnection(path, method, payload?.toString())
        try {
            val status = conn.responseCode
            saveCookies(conn)
            val stream = if (status in 200..299) conn.inputStream else conn.errorStream
            val text = stream?.bufferedReader()?.use { it.readText() }.orEmpty()
            if (status == 401 && signInAgain) {
                // Several can find out at once, and one sign-in is enough.
                synchronized(cookies) { if (cookies.toMap() == session) signInInternal() }
                return send(path, method, payload, false)
            }
            val body = runCatching { JSONObject(text) }.getOrDefault(JSONObject())
            if (status !in 200..299) {
                throw ServerException(
                    status,
                    body.text("error") ?: body.text("message") ?: "The server answered with error $status.",
                )
            }
            return body
        } finally {
            conn.disconnect()
        }
    }

    private fun signInInternal() {
        val body = JSONObject().put("email", config.email.trim()).put("password", config.secret)
        val conn = openConnection("/api/auth/sign-in/email", "POST", body.toString())
        try {
            val status = conn.responseCode
            saveCookies(conn)
            when (status) {
                in 200..299 -> {}
                400, 401, 403 -> throw ServerException(401, "Your email or password isn’t right.")
                429 -> throw ServerException(429, "Too many tries. Wait a minute.")
                else -> throw ServerException(status, "There’s no DenAtlas server at that address.")
            }
        } finally {
            conn.disconnect()
        }
    }

    /** Checks that this server and sign-in work. */
    suspend fun signIn() = withContext(Dispatchers.IO) {
        if (config.authMode == AuthMode.PASSWORD) signInInternal()
        query("", null, null, limit = 1)
        Unit
    }

    private fun encode(value: String) = URLEncoder.encode(value, "UTF-8")

    suspend fun query(q: String, kind: String?, tag: String?, opinion: String? = null, limit: Int = 60): QueryResponse {
        val parts = mutableListOf("limit=$limit")
        for ((name, value) in listOf("q" to q.trim().take(512), "kind" to kind, "tag" to tag, "opinion" to opinion)) {
            if (!value.isNullOrBlank()) parts += "$name=${encode(value)}"
        }
        val json = request("/api/atlas?" + parts.joinToString("&"))
        val records = json.optJSONArray("records").each(::AtlasRecord)
        return QueryResponse(records, json.optInt("totalMatched", records.size))
    }

    suspend fun catalog(): AtlasCatalog {
        val json = request("/api/atlas?catalog")
        return AtlasCatalog(
            json.optInt("totalRecords"),
            json.optJSONArray("kinds").each { CatalogFacet(it.optString("name"), it.optInt("count")) },
        )
    }

    /** What the question is a follow-up to, if anything. */
    suspend fun ask(question: String, prior: String?, shown: List<String>): Answer = readAnswer(
        request(
            "/api/atlas?ask",
            "POST",
            JSONObject()
                .put("question", question.trim().take(512))
                .put("requestId", UUID.randomUUID().toString())
                .put("shown", JSONArray(shown.take(200)))
                .apply { if (prior != null) put("prior", prior) },
        ),
    )

    suspend fun count(plan: JSONObject): Answer = readAnswer(request("/api/atlas?count&plan=${encode(plan.toString())}"))

    suspend fun item(id: String): ItemDetail = ItemDetail.read(request("/api/atlas?item=${encode(id)}"))

    /** Changes what you said or marked. Gives the item back as it was saved, if it's about one. */
    suspend fun mark(body: JSONObject): ItemDetail? {
        val json = request("/api/atlas?mark", "POST", body)
        return if (json.has("record")) ItemDetail.read(json) else null
    }

    suspend fun hasTodos(): Boolean = request("/api/atlas?ask").optBoolean("todos")

    suspend fun addTodo(content: String) {
        request("/api/atlas?todos", "POST", JSONObject().put("content", content.trim().take(500)))
    }

    /** The server ignores repeats with the same request ID. */
    suspend fun capture(requestId: String, text: String, why: String?): CaptureReceipt {
        val body = JSONObject().put("requestId", requestId).put("text", text)
        if (!why.isNullOrBlank()) body.put("why", why.trim())
        val json = request("/api/atlas", "POST", body)
        val receipt = json.text("receiptId") ?: throw IOException("The server didn’t confirm it.")
        val records = json.optJSONArray("records").each { it.text("title") }
        return CaptureReceipt(receipt, json.optInt("count", 1), records.singleOrNull())
    }

    suspend fun undo(receiptId: String) {
        request("/api/atlas", "DELETE", JSONObject().put("receiptId", receiptId))
    }

    suspend fun librarianStatus(): LibrarianStatus = readLibrarian(request("/api/atlas?librarian"))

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
        return readLibrarian(request("/api/atlas?librarian", "POST", body))
    }

    private fun readLibrarian(o: JSONObject) = LibrarianStatus(
        running = o.optBoolean("running"),
        phase = o.text("phase"),
        total = o.optInt("total"),
        organised = o.optInt("organised"),
        remaining = o.optInt("remaining"),
        model = o.text("model"),
        unsyncedBookmarks = o.optInt("unsyncedBookmarks"),
        organizeInstructions = o.text("organizeInstructions").orEmpty(),
        syncHours = o.optJSONObject("sync")?.optInt("intervalHours") ?: 0,
    )

    private companion object {
        /** Shared by the app, the share sheet and what's sent in the background. */
        val sessions = ConcurrentHashMap<String, ConcurrentHashMap<String, String>>()
    }
}
