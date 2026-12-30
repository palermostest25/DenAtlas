package dev.denatlas.android

import org.json.JSONArray
import org.json.JSONObject
import java.net.URI
import java.time.Instant

enum class AuthMode { PASSWORD, API_KEY }

data class ServerConfig(
    val address: String,
    val authMode: AuthMode,
    val email: String,
    val secret: String,
    val allowSelfSignedLan: Boolean,
) {
    val normalizedAddress: String
        get() = address.trim().trimEnd('/').let { if ("://" in it) it else "https://$it" }

    val origin: String?
        get() = try {
            val u = URI(normalizedAddress)
            val port = if (u.port > 0) ":${u.port}" else ""
            if (u.scheme != null && u.host != null) "${u.scheme}://${u.host}$port" else null
        } catch (_: Exception) {
            null
        }
}

/** A string that isn't there, null or empty reads as null. */
fun JSONObject.text(name: String): String? =
    if (isNull(name)) null else optString(name).ifBlank { null }

fun <T> JSONArray?.each(read: (JSONObject) -> T): List<T> =
    if (this == null) emptyList() else (0 until length()).mapNotNull { optJSONObject(it) }.map(read)

fun JSONArray?.strings(): List<String> =
    if (this == null) emptyList() else (0 until length()).map { optString(it) }.filter { it.isNotBlank() }

fun JSONObject.time(name: String): Instant? =
    text(name)?.let { runCatching { Instant.parse(it) }.getOrNull() }

/** Only web addresses open from here, whatever was saved. */
fun webLink(url: String?): String? =
    url?.takeIf { it.startsWith("https://") || it.startsWith("http://") }

fun hostOf(url: String?): String? = webLink(url)?.let {
    runCatching {
        val uri = URI(it)
        val host = uri.host?.removePrefix("www.") ?: return null
        if (uri.port > 0) "$host:${uri.port}" else host
    }.getOrNull()
}

data class AtlasRecord(
    val id: String,
    val title: String,
    val url: String?,
    val text: String?,
    val source: String?,
    val createdAt: Instant?,
    val kind: String?,
    val summary: String?,
    val tags: List<String>,
    /** Why it was saved. */
    val why: String?,
    val verdict: String?,
    val words: String?,
    val sources: List<Source>,
) {
    val directUrl: String?
        get() = webLink(url) ?: text?.let { Regex("""https?://[^\s<>"')\]]+""").find(it)?.value }

    val about: String?
        get() = summary ?: text?.takeIf { it != title }

    constructor(o: JSONObject) : this(
        id = o.optString("id"),
        title = o.text("title") ?: "Untitled",
        url = o.text("url"),
        text = o.text("text"),
        source = o.text("source"),
        createdAt = o.time("createdAt"),
        kind = o.text("kind"),
        summary = o.text("summary"),
        tags = o.optJSONArray("tags").strings(),
        why = o.text("why"),
        verdict = o.text("verdict"),
        words = o.optJSONArray("words").strings().firstOrNull(),
        sources = o.optJSONArray("sources").each(::Source),
    )
}

data class Source(val title: String, val url: String?, val role: String, val source: String, val createdAt: Instant?) {
    constructor(o: JSONObject) : this(
        o.text("title") ?: "Untitled",
        webLink(o.text("url")),
        o.optString("role"),
        o.optString("source"),
        o.time("createdAt"),
    )
}

data class CatalogFacet(val name: String, val count: Int)

data class AtlasCatalog(val total: Int, val kinds: List<CatalogFacet>)

data class QueryResponse(val records: List<AtlasRecord>, val totalMatched: Int)

data class CaptureReceipt(val receiptId: String, val count: Int, val title: String?)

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

/** Something you said about an item. */
data class Said(
    val requestId: String,
    val value: String?,
    val scope: String,
    val versus: String?,
    val words: String,
    val state: String,
    val createdAt: Instant?,
) {
    constructor(o: JSONObject) : this(
        o.optString("requestId"),
        o.text("value"),
        o.optString("scope"),
        o.text("versus"),
        o.optString("words"),
        o.optString("state", "current"),
        o.time("createdAt"),
    )
}

/** One item in a count, and why it's in there. */
data class CountRow(
    val item: String,
    val title: String,
    val summary: String?,
    val status: String,
    val reason: String,
    val asOf: Instant?,
    val verdict: String?,
) {
    constructor(o: JSONObject) : this(
        o.optString("item"),
        o.text("title") ?: "Untitled",
        o.text("summary"),
        o.optString("status", "unknown"),
        o.optString("reason"),
        o.time("asOf"),
        o.text("verdict"),
    )
}

data class Choice(val item: String, val title: String, val detail: String?)

sealed interface Answer {
    /** Written by the AI, or found among what you said. */
    data class Text(val text: String?, val model: String?, val records: List<AtlasRecord>) : Answer

    /** Counted by the server, never by an AI. */
    data class Count(
        val id: String?,
        /** The answer, a sentence each. */
        val said: List<String>,
        val total: Int,
        val breakdown: Map<String, Int>,
        val borderline: Int,
        val rows: List<CountRow>,
        /** Goes back to the server as it came, apart from what's tapped. */
        val plan: JSONObject,
    ) : Answer {
        val chosen: List<String> get() = plan.optJSONArray("statuses").strings()
    }

    data class Opinion(
        val message: String,
        val saved: List<Said>,
        /** Undoes what was saved. */
        val undo: String?,
        val choices: List<Choice>,
        val draft: JSONObject?,
        val missing: Boolean,
    ) : Answer
}

fun readAnswer(o: JSONObject): Answer = when (o.optString("kind")) {
    "count" -> Answer.Count(
        id = o.text("id"),
        // The filters show these numbers already.
        said = plainText(o.optString("answer").substringBefore("\n\n")).split(Regex("""(?<=\.) """))
            .filterNot { it.startsWith("Of ") || "may or may not belong" in it },
        total = o.optInt("total"),
        breakdown = o.optJSONObject("breakdown")?.let { b -> b.keys().asSequence().associateWith { b.optInt(it) } }.orEmpty(),
        borderline = o.optInt("borderline"),
        rows = o.optJSONArray("items").each(::CountRow),
        plan = o.optJSONObject("plan") ?: JSONObject(),
    )
    "opinion" -> {
        val saved = o.optJSONObject("saved")
        val choices = o.optJSONArray("choices")
        val missing = o.text("missing")
        Answer.Opinion(
            message = when {
                saved != null -> "Saved for ${saved.optString("title")}"
                missing != null -> "Nothing saved is called “$missing”."
                choices == null -> plainText(o.optString("answer"))
                choices.length() > 0 -> "Which one do you mean? Nothing is saved yet."
                else -> "Which one do you mean? Say its name, or open it first. Nothing is saved yet."
            },
            saved = saved?.optJSONArray("parts").each(::Said),
            undo = saved?.text("requestId"),
            choices = choices.each {
                Choice(it.optString("item"), it.optString("title"), hostOf(it.text("url")) ?: it.text("source"))
            },
            draft = o.optJSONObject("draft"),
            missing = missing != null,
        )
    }
    else -> Answer.Text(
        text = o.text("answer"),
        model = o.text("model"),
        records = o.optJSONArray("records").each(::AtlasRecord),
    )
}

data class Mark(val requestId: String, val kind: String, val value: String, val createdAt: Instant?)

data class Instance(val title: String, val url: String?, val state: String, val place: String?, val source: String)

data class Related(val item: String, val title: String, val kind: String, val back: Boolean, val why: String?)

data class ItemDetail(
    val record: AtlasRecord,
    /** What it was when read, so a change elsewhere isn't overwritten. */
    val revision: Int,
    val current: List<Said>,
    val history: List<Said>,
    val status: CountRow?,
    val fit: Int,
    val fitWhy: String?,
    val instances: List<Instance>,
    val marks: List<Mark>,
    val related: List<Related>,
) {
    /** What you think of it as a whole. */
    val overall: Said? get() = current.firstOrNull { it.scope.isBlank() && it.versus == null }

    /** An article has nothing to say about being deployed. */
    val deployable: Boolean
        get() = status != null && (fit > 0 || status.status != "unknown" || marks.isNotEmpty())

    companion object {
        fun read(o: JSONObject): ItemDetail {
            val opinions = o.optJSONObject("opinions") ?: JSONObject()
            val status = o.optJSONObject("status")
            return ItemDetail(
                record = AtlasRecord(o.getJSONObject("record")),
                revision = opinions.optInt("revision"),
                current = opinions.optJSONArray("current").each(::Said),
                history = opinions.optJSONArray("history").each(::Said).filter { it.state != "current" },
                status = status?.let(::CountRow),
                fit = status?.optInt("fit") ?: 0,
                fitWhy = status?.text("fitWhy"),
                instances = status?.optJSONArray("instances").each {
                    Instance(it.optString("title"), webLink(it.text("url")), it.optString("state"), it.text("place"), it.optString("source"))
                },
                marks = o.optJSONArray("marks").each {
                    Mark(it.optString("requestId"), it.optString("kind"), it.optString("value"), it.time("createdAt"))
                },
                related = o.optJSONArray("related").each {
                    Related(it.optString("item"), it.optString("title"), it.optString("kind"), it.optBoolean("back"), it.text("why"))
                },
            )
        }
    }
}

/** Text without the Markdown that a phone's plain text can't show. */
fun plainText(text: String): String = text
    .replace(Regex("""!\[[^]]*]\([^)]*\)"""), "")
    .replace(Regex("""\[([^]]+)]\([^)]*\)"""), "$1")
    .replace(Regex("""\*\*|(?m)^#+ """), "")
    .trim()
