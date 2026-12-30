package dev.denatlas.android

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.text.format.DateUtils
import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.OpenInNew
import androidx.compose.material.icons.filled.Contrast
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.SentimentNeutral
import androidx.compose.material.icons.filled.ThumbDown
import androidx.compose.material.icons.filled.ThumbUp
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import java.time.Instant

val REACTIONS = listOf("love", "like", "meh", "dislike")
val STATUSES = listOf("running", "stopped", "removed", "undeployed", "unknown")

fun reactionName(value: String) = when (value) {
    "love" -> "Love it"
    "like" -> "Like it"
    "meh" -> "Meh"
    "dislike" -> "Dislike"
    else -> "Mixed"
}

fun reactionIcon(value: String): ImageVector = when (value) {
    "love" -> Icons.Default.Favorite
    "like" -> Icons.Default.ThumbUp
    "meh" -> Icons.Default.SentimentNeutral
    "dislike" -> Icons.Default.ThumbDown
    else -> Icons.Default.Contrast
}

fun statusName(value: String) = when (value) {
    "running" -> "Running"
    "stopped" -> "Stopped"
    "removed" -> "Removed"
    "undeployed" -> "Not deployed"
    else -> "Unknown"
}

fun statusReason(value: String) = when (value) {
    "seen_running" -> "It was running when your homelab was last read."
    "seen_stopped" -> "It’s installed, but wasn’t running when last read."
    "seen_removed" -> "It was deployed before, and has been removed."
    "you_said" -> "You said it isn’t deployed."
    "not_there" -> "It isn’t in that service’s inventory."
    "stale" -> "It was there before, but that service hasn’t been read lately."
    "conflict" -> "You said it isn’t deployed, but it was seen at home."
    else -> "Nothing says whether it’s deployed."
}

fun ago(at: Instant?): String? = at?.let {
    if (System.currentTimeMillis() - it.toEpochMilli() < DateUtils.MINUTE_IN_MILLIS) return "just now"
    DateUtils.getRelativeTimeSpanString(it.toEpochMilli(), System.currentTimeMillis(), DateUtils.MINUTE_IN_MILLIS).toString()
}

fun openLink(context: Context, url: String?) {
    val link = webLink(url) ?: return
    try {
        context.startActivity(Intent(Intent.ACTION_VIEW, link.toUri()))
    } catch (_: ActivityNotFoundException) {
        Toast.makeText(context, "There’s no browser to open this with.", Toast.LENGTH_SHORT).show()
    }
}

@Composable
fun StatusDot(status: String) {
    val color = when (status) {
        "running" -> Color(0xFF16A34A)
        "stopped" -> Color(0xFFE08A00)
        "removed" -> Color(0xFFDC3D4B)
        "undeployed" -> Color(0xFF0284C7)
        else -> null
    }
    Box(
        Modifier.size(10.dp).then(
            if (color != null) Modifier.background(color, CircleShape)
            // Told apart by shape as well, not only by colour.
            else Modifier.border(BorderStroke(2.dp, MaterialTheme.colorScheme.outline), CircleShape),
        ),
    )
}

@Composable
fun Verdict(value: String) {
    Surface(shape = MaterialTheme.shapes.small, color = MaterialTheme.colorScheme.secondaryContainer) {
        Row(Modifier.padding(horizontal = 7.dp, vertical = 3.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(reactionIcon(value), null, Modifier.size(13.dp))
            Spacer(Modifier.width(4.dp))
            Text(reactionName(value), style = MaterialTheme.typography.labelSmall)
        }
    }
}

@Composable
fun Quiet(text: String, modifier: Modifier = Modifier, maxLines: Int = Int.MAX_VALUE) = Text(
    text,
    modifier,
    style = MaterialTheme.typography.bodySmall,
    color = MaterialTheme.colorScheme.onSurfaceVariant,
    maxLines = maxLines,
    overflow = TextOverflow.Ellipsis,
)

@Composable
fun Problem(text: String) = Text(text, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium)

/** One thing you said, with what it was about and when. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun SaidRow(said: Said) {
    Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
        if (said.words.isNotBlank()) Text("“${said.words}”", style = MaterialTheme.typography.bodyMedium, fontStyle = FontStyle.Italic)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            said.value?.let { Verdict(it) }
            val about = listOfNotNull(
                said.scope.ifBlank { null },
                said.versus?.let { "over $it" },
                when (said.state) {
                    "undone" -> "undone"
                    "cleared" -> "cleared"
                    "review" -> "needs review in Settings on the web"
                    else -> null
                },
                ago(said.createdAt),
            )
            Quiet(about.joinToString(" · "), Modifier.align(Alignment.CenterVertically))
        }
    }
}

/** A saved item in a list. Tapping it opens everything about it. */
@Composable
fun RecordCard(record: AtlasRecord, onOpen: () -> Unit) {
    val context = LocalContext.current
    Card(
        onClick = onOpen,
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
    ) {
        Column(Modifier.padding(start = 16.dp, top = 14.dp, end = 10.dp, bottom = 4.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    record.title,
                    Modifier.weight(1f),
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                record.verdict?.let {
                    Spacer(Modifier.width(8.dp))
                    Verdict(it)
                }
            }
            record.about?.let { Quiet(it, maxLines = 2) }
            record.words?.let { Text("“$it”", style = MaterialTheme.typography.bodySmall, fontStyle = FontStyle.Italic, maxLines = 1, overflow = TextOverflow.Ellipsis) }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    listOfNotNull(record.kind, record.source?.substringBefore(':')).joinToString(" · "),
                    Modifier.weight(1f),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                val url = record.directUrl
                if (url != null) {
                    TextButton(onClick = { openLink(context, url) }) {
                        Text(hostOf(url) ?: "Open", maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.labelMedium)
                        Spacer(Modifier.width(4.dp))
                        Icon(Icons.AutoMirrored.Filled.OpenInNew, null, Modifier.size(14.dp))
                    }
                } else {
                    Spacer(Modifier.size(width = 1.dp, height = 40.dp))
                }
            }
        }
    }
}
