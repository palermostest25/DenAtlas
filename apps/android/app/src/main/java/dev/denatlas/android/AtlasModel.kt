package dev.denatlas.android

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

enum class Tab { SEARCH, LIBRARY, ORGANISE }

/** Everything on screen. It outlives rotation, so an answer isn't lost by turning the phone. */
class AtlasModel(app: Application) : AndroidViewModel(app) {
    private val store = ConfigStore(app)
    val outbox = Outbox(app)

    var client by mutableStateOf(store.load()?.let(::AtlasClient))
        private set

    var tab by mutableStateOf(Tab.SEARCH)

    var saving by mutableStateOf(false)

    /** A short line at the bottom, with something to undo if there is. */
    var notice by mutableStateOf<Notice?>(null)
    var waiting by mutableStateOf<List<Waiting>>(emptyList())
        private set
    var hasTodos by mutableStateOf(false)
        private set

    // Search and questions
    var asking by mutableStateOf(false)
    var words by mutableStateOf("")
        private set
    var found by mutableStateOf<QueryResponse?>(null)
        private set
    var answer by mutableStateOf<Answer?>(null)
        private set
    var working by mutableStateOf(false)
        private set
    var problem by mutableStateOf<String?>(null)
        private set
    private var searching: Job? = null

    /** What a follow-up is about: the last count, and what was on screen. */
    private var prior: String? = null
    private var shown: List<String> = emptyList()

    // Library
    var library by mutableStateOf<QueryResponse?>(null)
        private set
    var catalog by mutableStateOf<AtlasCatalog?>(null)
        private set
    var libraryWords by mutableStateOf("")
        private set
    var kind by mutableStateOf<String?>(null)
        private set
    var tag by mutableStateOf<String?>(null)
        private set
    var opinion by mutableStateOf<String?>(null)
        private set
    var loading by mutableStateOf(false)
        private set
    var libraryProblem by mutableStateOf<String?>(null)
        private set
    private var browsing: Job? = null

    var librarian by mutableStateOf<LibrarianStatus?>(null)

    /** Opened items, each from the one before. */
    val opened = mutableStateListOf<String>()

    data class Notice(val text: String, val undo: String? = null)

    init {
        if (client != null) refresh()
    }

    fun connected(config: ServerConfig, with: AtlasClient) {
        store.save(config)
        client = with
        refresh()
    }

    fun signOut() {
        store.clear()
        viewModelScope.coroutineContext[Job]?.children?.forEach { it.cancel() }
        client = null
        clearSearch()
        library = null
        catalog = null
        librarian = null
        opened.clear()
        tab = Tab.SEARCH
    }

    fun refresh() {
        val client = client ?: return
        browse(0)
        viewModelScope.launch { catalog = runCatching { client.catalog() }.getOrNull() ?: catalog }
        viewModelScope.launch { hasTodos = runCatching { client.hasTodos() }.getOrDefault(false) }
        viewModelScope.launch { librarian = runCatching { client.librarianStatus() }.getOrNull() ?: librarian }
        sendWaiting()
    }

    fun sendWaiting() {
        val client = client ?: return
        waiting = outbox.list()
        if (waiting.isEmpty()) return
        viewModelScope.launch {
            outbox.flush(client)
            val before = waiting.size
            waiting = outbox.list()
            if (waiting.size < before) browse(0)
        }
    }

    fun discardWaiting(id: String) {
        outbox.discard(id)
        waiting = outbox.list()
    }

    // ------------------------------------------------------------ search

    fun type(value: String) {
        words = value
        searching?.cancel()
        problem = null
        if (asking) return
        if (value.isBlank()) {
            found = null
            working = false
            return
        }
        searching = viewModelScope.launch {
            delay(200)
            search()
        }
    }

    fun switchTo(ask: Boolean) {
        asking = ask
        problem = null
        if (!ask) type(words)
    }

    /** Empties the box first, so a follow-up can be typed under the answer. */
    fun clear() = if (asking && words.isNotEmpty()) type("") else clearSearch()

    private fun clearSearch() {
        searching?.cancel()
        words = ""
        found = null
        answer = null
        problem = null
        working = false
        prior = null
        shown = emptyList()
    }

    private suspend fun search() {
        val client = client ?: return
        val asked = words
        run {
            val reply = client.query(asked, null, null, limit = 40)
            if (words == asked) {
                found = reply
                shown = reply.records.map { it.id }
                prior = null
            }
        }
    }

    /** Runs one thing at a time, and says what went wrong. */
    private suspend fun run(job: suspend () -> Unit) {
        working = true
        problem = null
        try {
            job()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            problem = e.message ?: "That didn’t work. Try again."
        } finally {
            working = false
        }
    }

    fun ask(question: String = words) {
        val client = client ?: return
        val asked = question.trim()
        if (asked.isEmpty()) return
        words = asked
        asking = true
        searching?.cancel()
        searching = viewModelScope.launch {
            run {
                show(
                    try {
                        client.ask(asked, prior, shown)
                    } catch (e: ServerException) {
                        if (e.status != 409) throw e
                        // Nothing there answers it without an AI, so the matches have to do.
                        Answer.Text(
                            "That needs an AI model, which isn’t set up. These are the matches.",
                            null,
                            client.query(asked, null, null, limit = 20).records,
                        )
                    },
                )
            }
        }
    }

    private fun show(reply: Answer) {
        answer = reply
        when (reply) {
            is Answer.Count -> {
                prior = reply.id
                shown = reply.rows.map { it.item }
            }
            is Answer.Text -> {
                prior = null
                shown = reply.records.map { it.id }
            }
            // An opinion about "the second one" keeps the list it was about.
            is Answer.Opinion -> if (reply.undo != null) browse(0)
        }
    }

    /** Counts again with other statuses. None means all of them. */
    fun recount(count: Answer.Count, statuses: List<String>) {
        val client = client ?: return
        searching?.cancel()
        searching = viewModelScope.launch {
            run { show(client.count(JSONObject(count.plan.toString()).put("statuses", JSONArray(statuses)))) }
        }
    }

    /** Saves an opinion for the item that was picked. */
    fun choose(opinion: Answer.Opinion, choice: Choice) = change {
        val draft = opinion.draft ?: return@change
        val parts = JSONArray(
            draft.optJSONArray("parts").each { part ->
                JSONObject().apply {
                    for (name in listOf("value", "scope", "versus")) part.text(name)?.let { put(name, it) }
                }
            },
        )
        val id = draft.getString("requestId")
        val detail = it.mark(
            JSONObject().put("action", "rate").put("requestId", id).put("item", choice.item)
                .put("words", draft.optString("words")).put("parts", parts),
        ) ?: return@change
        answer = Answer.Opinion(
            message = "Saved for ${detail.record.title}",
            saved = detail.current.filter { said -> said.requestId == id },
            undo = id,
            choices = emptyList(),
            draft = null,
            missing = false,
        )
    }

    fun undoOpinion(id: String) = change {
        it.mark(JSONObject().put("action", "undo").put("requestId", id))
        answer = Answer.Opinion("Undone. It’s back to what it was.", emptyList(), null, emptyList(), null, false)
    }

    /** Keeps it as a note by itself when nothing saved goes by that name. */
    fun saveAsNote(opinion: Answer.Opinion) = change {
        val draft = opinion.draft ?: return@change
        it.capture(draft.getString("requestId"), draft.optString("words"), null)
        answer = Answer.Opinion("Saved as a note.", emptyList(), null, emptyList(), null, false)
    }

    private fun change(job: suspend (AtlasClient) -> Unit) {
        val client = client ?: return
        viewModelScope.launch {
            run { job(client) }
            browse(0)
        }
    }

    // ------------------------------------------------------------ library

    fun browse(wait: Long = 200) {
        val client = client ?: return
        browsing?.cancel()
        browsing = viewModelScope.launch {
            delay(wait)
            loading = true
            try {
                library = client.query(libraryWords, kind, tag, opinion)
                libraryProblem = null
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                libraryProblem = e.message
            } finally {
                loading = false
            }
        }
    }

    fun typeInLibrary(value: String) {
        libraryWords = value
        browse()
    }

    fun pickKind(value: String?) {
        kind = value.takeIf { it != kind }
        browse(0)
    }

    fun pickTag(value: String?) {
        tag = value.takeIf { it != tag }
        tab = Tab.LIBRARY
        opened.clear()
        browse(0)
    }

    fun pickOpinion(value: String?) {
        opinion = value
        browse(0)
    }

    // ------------------------------------------------------------ saving

    /** Null when it worked, or what's wrong with it. */
    suspend fun save(text: String, why: String?, todo: Boolean): String? {
        val client = client ?: return "Sign in first."
        return try {
            val (said, receipt) = saveNow(client, outbox, text, why, todo)
            waiting = outbox.list()
            notice = Notice(said, receipt?.receiptId)
            browse(0)
            null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            e.message ?: "That wasn’t saved. Try again."
        }
    }

    fun undo(saved: Notice) {
        val client = client ?: return
        val receipt = saved.undo ?: return
        viewModelScope.launch {
            notice = try {
                client.undo(receipt)
                browse(0)
                Notice("Undone.")
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Notice(e.message ?: "That wasn’t undone. Try again.")
            }
        }
    }

    fun organise(action: String, instructions: String? = null, keep: Boolean = false, edited: Boolean = false, done: (String?) -> Unit) {
        val client = client ?: return
        viewModelScope.launch {
            try {
                librarian = client.librarianAction(action, instructions, keep, edited)
                done(null)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                done(e.message)
            }
        }
    }

    companion object {
        fun request() = UUID.randomUUID().toString()
    }
}
