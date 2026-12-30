package dev.denatlas.android

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.util.UUID
import java.util.concurrent.TimeUnit

/** Something to save that the server hasn't confirmed yet. */
data class Waiting(val requestId: String, val text: String, val why: String?, val server: String, val refused: String?)

/** Everything is written to the phone first, so nothing is lost without a connection. */
class Outbox(context: Context) {
    private val app = context.applicationContext
    private val folder = File(app.filesDir, "waiting")

    private fun write(item: Waiting) {
        folder.mkdirs()
        // Written aside and moved into place, so a crash can't leave half a note.
        val part = File(folder, "${item.requestId}.part")
        part.writeText(
            JSONObject()
                .put("requestId", item.requestId)
                .put("text", item.text)
                .put("why", item.why)
                .put("server", item.server)
                .put("refused", item.refused)
                .toString(),
        )
        check(part.renameTo(file(item.requestId)))
    }

    private fun file(id: String) = File(folder, "$id.json")

    fun list(): List<Waiting> = folder.listFiles { file -> file.extension == "json" }.orEmpty()
        .sortedBy { it.lastModified() }
        .mapNotNull { file ->
            runCatching {
                val o = JSONObject(file.readText())
                Waiting(o.getString("requestId"), o.getString("text"), o.text("why"), o.getString("server"), o.text("refused"))
            }.getOrNull()
        }

    fun discard(id: String) {
        file(id).delete()
    }

    /** Null when it couldn't be sent. It's still on the phone then, and goes out later. */
    suspend fun save(client: AtlasClient, text: String, why: String?): CaptureReceipt? = withContext(Dispatchers.IO) {
        val item = Waiting(UUID.randomUUID().toString(), text.trim(), why, client.config.normalizedAddress, null)
        write(item)
        try {
            sending.withLock { deliver(client, item) }
        } catch (e: ServerException) {
            // Trying again can't help, and it's still on screen to change.
            if (e.status == 400 || e.status == 413) {
                discard(item.requestId)
                throw e
            }
            later()
            null
        } catch (_: Exception) {
            later()
            null
        }
    }

    private suspend fun deliver(client: AtlasClient, item: Waiting): CaptureReceipt {
        val receipt = client.capture(item.requestId, item.text, item.why)
        discard(item.requestId)
        return receipt
    }

    /** Sends what's waiting for this server. False when some of it is still waiting. */
    suspend fun flush(client: AtlasClient): Boolean = withContext(Dispatchers.IO) {
        sending.withLock {
            for (item in list().filter { it.server == client.config.normalizedAddress && it.refused == null }) {
                try {
                    deliver(client, item)
                } catch (e: ServerException) {
                    if (e.status != 400 && e.status != 413) return@withContext false
                    write(item.copy(refused = e.message))
                } catch (_: Exception) {
                    return@withContext false
                }
            }
            true
        }
    }

    /** Sends it in the background as soon as there's a connection. */
    private fun later() {
        WorkManager.getInstance(app).enqueueUniqueWork(
            "waiting",
            ExistingWorkPolicy.REPLACE,
            OneTimeWorkRequestBuilder<SendWaiting>()
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
                .build(),
        )
    }

    private companion object {
        val sending = Mutex()
    }
}

class SendWaiting(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val config = ConfigStore(applicationContext).load() ?: return Result.success()
        return if (Outbox(applicationContext).flush(AtlasClient(config))) Result.success() else Result.retry()
    }
}
