package selo.Nachipa01.ui.screens.seller

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.launch
import selo.Nachipa01.data.model.SellerListingCard
import selo.Nachipa01.domain.FashionCollection
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.theme.Selo

/**
 * Collections ("Summer Collection", "Men's Office Wear"): the seller names a group of their own products. Buyers see
 * it in the Fashion hub and open exactly those products; each keeps its own price, sizes and stock.
 */
@Composable
fun CollectionsScreen(listings: List<SellerListingCard>, onDismiss: () -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    val items = remember { mutableStateListOf<FashionCollection>() }
    var editing by remember { mutableStateOf<FashionCollection?>(null) }
    var confirm by remember { mutableStateOf<FashionCollection?>(null) }
    var msg by remember { mutableStateOf<Pair<String, Tone>?>(null) }
    var loaded by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        runCatching { app.backend.sellerCollections() }.onSuccess { items.clear(); items.addAll(it) }.onFailure { msg = (it.message ?: "Couldn't load your collections.") to Tone.BRAND }
        loaded = true
    }
    val choosable = listings.filter { it.status in listOf("live", "paused", "pending_review") }
    Dialog(onDismiss, DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize(), color = Selo.Surface) {
            Column {
                SeloHeader("Collections", "Group your products for buyers", onBack = onDismiss)
                Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    msg?.let { (t, tone) -> NoteBox(t, tone) }
                    PrimaryButton("New collection", enabled = choosable.isNotEmpty(), whyDisabled = "Post a product first, then group it into a collection.") {
                        editing = FashionCollection("", "")
                    }
                    if (loaded && items.isEmpty()) NoteBox("No collections yet. Make one like \"Summer Collection\" or \"Men's Office Wear\" — buyers see it in the Fashion hub.")
                    items.forEach { c ->
                        SeloCard {
                            Text(c.name, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                            Text("${c.listingIds.size} product${if (c.listingIds.size == 1) "" else "s"}: " +
                                c.listingIds.mapNotNull { id -> listings.firstOrNull { it.id == id }?.title }.joinToString(", "),
                                color = Selo.Mute, fontSize = 12.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                            Row(horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                                TextButton({ editing = c }) { Text("Edit", color = Selo.Red) }
                                TextButton({ confirm = c }) { Text("Delete", color = Selo.Red) }
                            }
                        }
                    }
                }
            }
        }
    }
    editing?.let { c ->
        CollectionEditor(c, choosable, { editing = null }) { name, ids, done ->
            scope.launch {
                runCatching { app.backend.saveCollection(c.id.ifBlank { null }, name, ids) }
                    .onSuccess { s -> val i = items.indexOfFirst { it.id == s.id }; if (i >= 0) items[i] = s else items.add(0, s); msg = "Saved \"${s.name}\"." to Tone.OK; editing = null }
                    .onFailure { msg = (it.message ?: "Couldn't save the collection.") to Tone.BRAND; done() }
            }
        }
    }
    confirm?.let { c ->
        AlertDialog({ confirm = null }, confirmButton = {
            TextButton({ scope.launch { runCatching { app.backend.deleteCollection(c.id) }.onSuccess { items.removeAll { it.id == c.id }; msg = "Deleted \"${c.name}\". Your products are unchanged." to Tone.OK }
                .onFailure { msg = (it.message ?: "Couldn't delete it.") to Tone.BRAND }; confirm = null } }) { Text("Delete", color = Selo.Red) }
        }, dismissButton = { TextButton({ confirm = null }) { Text("Keep") } },
            title = { Text("Delete \"${c.name}\"?") }, text = { Text("Only the collection is removed. Your products stay live.") })
    }
}

@Composable
private fun CollectionEditor(c: FashionCollection, listings: List<SellerListingCard>, onDismiss: () -> Unit, onSave: (String, List<String>, () -> Unit) -> Unit) {
    var name by remember { mutableStateOf(c.name) }
    val chosen = remember { mutableStateListOf<String>().apply { addAll(c.listingIds) } }
    var saving by remember { mutableStateOf(false) }
    Dialog(onDismiss, DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize(), color = Selo.Surface) {
            Column {
                SeloHeader(if (c.id.isBlank()) "New collection" else "Edit collection", "${chosen.size} chosen", onBack = onDismiss)
                Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    SeloField("Collection name", name, { name = it.take(40) }, placeholder = "e.g. Summer Collection")
                    Text("Products", fontWeight = FontWeight.Bold, fontSize = 14.sp)
                    listings.forEach { l ->
                        val on = l.id in chosen
                        Row(Modifier.fillMaxWidth().clickable { if (on) chosen.remove(l.id) else if (chosen.size < 60) chosen.add(l.id) }.padding(vertical = 4.dp),
                            verticalAlignment = Alignment.CenterVertically) {
                            Checkbox(on, { if (on) chosen.remove(l.id) else if (chosen.size < 60) chosen.add(l.id) })
                            Text(l.title, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
                PrimaryButton("Save collection", Modifier.padding(16.dp), enabled = name.trim().length >= 3 && chosen.isNotEmpty(), loading = saving,
                    whyDisabled = if (name.trim().length < 3) "Give the collection a name." else "Choose at least one product.") {
                    saving = true; onSave(name.trim(), chosen.toList()) { saving = false }
                }
            }
        }
    }
}
