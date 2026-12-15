package selo.Nachipa01.ui.payments

import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.pdf.PdfDocument
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.FileProvider
import kotlinx.coroutines.launch
import selo.Nachipa01.domain.Fees
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.screens.rider.StatementPeriod
import selo.Nachipa01.ui.screens.rider.statementRange
import selo.Nachipa01.ui.theme.Selo
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** One statement line (server: payouts/withdrawalFees.ts buildStatement). Withdrawal lines carry the deduction breakdown. */
data class StatementLine(
    val id: String, val atMs: Long, val type: String, val description: String, val orderRef: String?, val paymentRef: String?, val item: String?,
    val creditMinor: Long, val debitMinor: Long, val grossMinor: Long?, val commissionMinor: Long?, val withdrawalFeeMinor: Long?, val gatewayFeeMinor: Long?,
    val totalDeductionsMinor: Long?, val netPaidMinor: Long?, val destination: String?, val transactionRef: String?, val status: String, val balanceMinor: Long,
) { val isWithdrawal get() = type == "withdrawal" }

data class SellerStatement(val fromMs: Long, val toMs: Long, val openingMinor: Long, val closingMinor: Long, val lines: List<StatementLine>, val totals: Map<String, Long>,
    val inProgress: List<Pair<Long, String>>)

private fun Any?.num(): Long? = (this as? Number)?.toLong()
private fun Any?.str(): String? = (this as? String)?.takeIf { it.isNotBlank() }

fun parseStatement(r: Map<*, *>): SellerStatement {
    val lines = (r["lines"] as? List<*>).orEmpty().mapNotNull { it as? Map<*, *> }.map { m ->
        StatementLine(m["id"].str() ?: "", m["atMs"].num() ?: 0, m["type"].str() ?: "", m["description"].str() ?: "", m["orderRef"].str(), m["paymentRef"].str(), m["item"].str(),
            m["creditMinor"].num() ?: 0, m["debitMinor"].num() ?: 0, m["grossWithdrawalMinor"].num(), m["commissionMinor"].num(), m["withdrawalFeeMinor"].num(), m["gatewayFeeMinor"].num(),
            m["totalDeductionsMinor"].num(), m["netPaidMinor"].num(), m["destination"].str(), m["transactionRef"].str(), m["status"].str() ?: "", m["balanceMinor"].num() ?: 0)
    }
    val totals = (r["totals"] as? Map<*, *>).orEmpty().mapNotNull { (k, v) -> (k as? String)?.let { it to (v.num() ?: 0) } }.toMap()
    val prog = (r["inProgress"] as? List<*>).orEmpty().mapNotNull { it as? Map<*, *> }.map { (it["grossMinor"].num() ?: 0) to (it["status"].str() ?: "") }
    return SellerStatement(r["fromMs"].num() ?: 0, r["toMs"].num() ?: 0, r["openingMinor"].num() ?: 0, r["closingMinor"].num() ?: 0, lines, totals, prog)
}

private val DAY = SimpleDateFormat("d MMM yyyy", Locale.UK)
private val DT = SimpleDateFormat("d MMM, HH:mm", Locale.UK)
private fun k(n: Long?) = if (n == null) "—" else Fees.formatK(n)

/**
 * Selo Ledger statement (sellers and agents): opening and closing balance, every credit and withdrawal with its references,
 * and — only here, never on the withdrawal screen — the deductions taken from each withdrawal. Downloadable as PDF or CSV.
 */
@Composable
fun StatementScreen(onBack: () -> Unit) {
    val app = LocalAppState.current
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var period by remember { mutableStateOf(StatementPeriod.THIS_MONTH) }
    var st by remember { mutableStateOf<SellerStatement?>(null) }
    var err by remember { mutableStateOf<String?>(null) }
    var open by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(period) {
        st = null; err = null
        val (from, to) = statementRange(period)
        runCatching { parseStatement(app.backend.walletStatement(from, to + 1)) }.onSuccess { st = it }.onFailure { err = it.message ?: "Couldn't load your statement." }
    }
    Column(Modifier.fillMaxSize().background(Selo.Surface)) {
        SeloHeader("Statement", "Selo Ledger · credits, withdrawals and deductions", onBack = onBack)
        FormColumn(Modifier.verticalScroll(rememberScrollState())) {
            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                StatementPeriod.entries.forEach { p -> SeloChip(if (p == StatementPeriod.ALL) "All time" else p.label, p == period) { period = p } }
            }
            when {
                err != null -> NoteBox(err!!, Tone.BRAND)
                st == null -> Box(Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = Selo.Red) }
                else -> {
                    val s = st!!
                    SeloCard {
                        KvRow("Opening balance", k(s.openingMinor))
                        KvRow("Sales proceeds", k(s.totals["salesProceedsMinor"]))
                        KvRow("Withdrawn (gross)", k(s.totals["grossWithdrawalsMinor"]))
                        KvRow("Paid to you", k(s.totals["netPaidMinor"]))
                        KvRow("Total deductions", k(s.totals["totalDeductionsMinor"]))
                        KvRow("Closing balance", k(s.closingMinor), strong = true)
                    }
                    s.inProgress.forEach { (g, status) -> NoteBox("A withdrawal of ${k(g)} is in progress (${status.lowercase().replace('_', ' ')}). It's held and appears here once it completes.", Tone.WARN) }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlineButton("Download PDF", Modifier.weight(1f)) { runCatching { share(ctx, statementPdf(ctx, s, app.session.value?.fullName ?: ""), "application/pdf") }.onFailure { app.fail("Couldn't create the PDF.") } }
                        OutlineButton("Download CSV", Modifier.weight(1f)) { scope.launch {
                            runCatching { app.backend.walletStatementCsv(s.fromMs, s.toMs) }.onSuccess { (name, csv) ->
                                val f = File(File(ctx.cacheDir, "receipts").apply { mkdirs() }, name); f.writeText(csv); share(ctx, f, "text/csv") }.onFailure { app.fail(it.message ?: "Couldn't create the CSV.") } } }
                    }
                    if (s.lines.isEmpty()) Sub("Nothing in this period.")
                    s.lines.asReversed().forEach { l ->
                        SeloCard(Modifier.clickable { open = if (open == l.id) null else l.id }) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Column(Modifier.weight(1f)) {
                                    Text(l.description, fontWeight = FontWeight.Bold)
                                    Text(listOfNotNull(DT.format(Date(l.atMs)), l.orderRef ?: l.transactionRef, l.item).joinToString(" · "), color = Selo.Mute, fontSize = 12.sp)
                                }
                                Text(if (l.creditMinor > 0) "+${k(l.creditMinor)}" else "−${k(l.debitMinor)}", fontWeight = FontWeight.ExtraBold, color = if (l.creditMinor > 0) Selo.Green else Selo.Ink)
                            }
                            if (open == l.id) {
                                Spacer(Modifier.height(8.dp))
                                if (l.isWithdrawal) {
                                    KvRow("Gross withdrawal", k(l.grossMinor))
                                    KvRow("Platform commission", k(l.commissionMinor))
                                    KvRow("Platform withdrawal fee", k(l.withdrawalFeeMinor))
                                    KvRow("Gateway transfer fee", k(l.gatewayFeeMinor))
                                    KvRow("Total deductions", k(l.totalDeductionsMinor))
                                    KvRow("Net paid", k(l.netPaidMinor), strong = true)
                                    l.destination?.let { KvRow("Destination", it) }
                                }
                                l.paymentRef?.let { KvRow("Reference", it, mono = true) }
                                KvRow("Status", l.status.lowercase().replaceFirstChar { it.uppercase() })
                                KvRow("Balance after", k(l.balanceMinor))
                            }
                        }
                    }
                    NoteBox("Sales are credited in full. Platform commission, withdrawal fees and any payment-gateway transfer fee are taken only when you withdraw, and each withdrawal shows them here.", Tone.INFO, Icons.Outlined.Info)
                }
            }
        }
    }
}

private fun share(ctx: Context, f: File, mime: String) {
    val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.files", f)
    ctx.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType(mime).putExtra(Intent.EXTRA_STREAM, uri)
        .putExtra(Intent.EXTRA_SUBJECT, "SeloNaChipa statement").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION), "Share statement"))
}

/** A4 PDF of the statement: header, summary, then one row per line (withdrawals with their deductions), repeated headers and page numbers. */
fun statementPdf(ctx: Context, s: SellerStatement, name: String): File {
    val doc = PdfDocument()
    var page: PdfDocument.Page? = null
    drawSellerStatement(s, name, start = { n -> page = doc.startPage(PdfDocument.PageInfo.Builder(595, 842, n).create()); page!!.canvas }, finish = { doc.finishPage(page) })
    val f = File(File(ctx.cacheDir, "receipts").apply { mkdirs() }, "SeloNaChipa-statement-${SimpleDateFormat("yyyyMMdd", Locale.UK).format(Date(s.fromMs))}-${SimpleDateFormat("yyyyMMdd", Locale.UK).format(Date(s.toMs))}.pdf")
    f.outputStream().use { doc.writeTo(it) }; doc.close()
    return f
}

fun drawSellerStatement(s: SellerStatement, name: String, start: (Int) -> android.graphics.Canvas, finish: () -> Unit) {
    val red = Color.rgb(200, 16, 46); val ink = Color.rgb(17, 24, 39); val mute = Color.rgb(107, 114, 128); val zebra = Color.rgb(249, 250, 251); val line = Color.rgb(229, 231, 235)
    val W = 595f; val H = 842f; val M = 30f
    fun p(size: Float, color: Int = ink, bold: Boolean = false, right: Boolean = false) = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        textSize = size; this.color = color; typeface = Typeface.create(Typeface.SANS_SERIF, if (bold) Typeface.BOLD else Typeface.NORMAL); textAlign = if (right) Paint.Align.RIGHT else Paint.Align.LEFT }
    fun fit(t: String, pa: Paint, w: Float): String { if (pa.measureText(t) <= w) return t; var x = t; while (x.isNotEmpty() && pa.measureText("$x…") > w) x = x.dropLast(1); return "$x…" }
    data class Col(val title: String, val x: Float, val w: Float, val right: Boolean)
    val cols = listOf(Col("Date", M, 54f, false), Col("Description", M + 54, 92f, false), Col("Reference", M + 146, 78f, false), Col("Credit", M + 224, 48f, true),
        Col("Gross wd", M + 272, 48f, true), Col("Commission", M + 320, 46f, true), Col("Wd fee", M + 366, 40f, true), Col("Gateway", M + 406, 40f, true), Col("Net paid", M + 446, 46f, true),
        Col("Balance", M + 492, 43f, true))
    var no = 0; var c: android.graphics.Canvas? = null; var y = 0f
    fun footer() { c!!.drawLine(M, H - 36f, W - M, H - 36f, Paint().apply { color = line })
        c!!.drawText("SeloNaChipa · Selo Ledger statement · amounts in ${Fees.currency}", M, H - 22f, p(8f, mute)); c!!.drawText("Page $no", W - M, H - 22f, p(8f, mute, right = true)) }
    fun header() { c!!.drawRect(M, y, W - M, y + 18f, Paint().apply { color = ink })
        cols.forEach { col -> c!!.drawText(col.title, if (col.right) col.x + col.w - 3 else col.x + 3, y + 12.5f, p(7.5f, Color.WHITE, true, col.right)) }; y += 18f }
    fun newPage(first: Boolean) {
        if (no > 0) { footer(); finish() }
        no++; c = start(no)
        if (first) {
            c!!.drawRect(0f, 0f, W, 80f, Paint().apply { color = red })
            c!!.drawText("SeloNaChipa", M, 34f, p(19f, Color.WHITE, true)); c!!.drawText("Selo Ledger statement", M, 56f, p(11f, Color.WHITE))
            c!!.drawText("${DAY.format(Date(s.fromMs))} – ${DAY.format(Date(s.toMs - 1))}", W - M, 34f, p(10f, Color.WHITE, true, true))
            c!!.drawText("Generated ${DT.format(Date())}", W - M, 56f, p(8.5f, Color.WHITE, right = true))
            y = 104f
            c!!.drawText(name, M, y, p(12f, ink, true)); y += 20f
            listOf("Opening balance" to s.openingMinor, "Sales proceeds" to (s.totals["salesProceedsMinor"] ?: 0), "Gross withdrawals" to (s.totals["grossWithdrawalsMinor"] ?: 0),
                "Platform commission" to (s.totals["commissionMinor"] ?: 0), "Platform withdrawal fees" to (s.totals["withdrawalFeesMinor"] ?: 0), "Gateway transfer fees" to (s.totals["gatewayFeesMinor"] ?: 0),
                "Total deductions" to (s.totals["totalDeductionsMinor"] ?: 0), "Net paid to you" to (s.totals["netPaidMinor"] ?: 0), "Closing balance" to s.closingMinor).forEach { (l, v) ->
                c!!.drawText(l, M, y, p(9f, mute)); c!!.drawText(Fees.formatK(v), M + 200, y, p(9f, ink, l.startsWith("Closing"), true)); y += 13f }
            y += 10f
        } else { c!!.drawText("SeloNaChipa · Selo Ledger statement · $name (continued)", M, 36f, p(9f, mute, true)); y = 50f }
        header()
    }
    newPage(true)
    if (s.lines.isEmpty()) c!!.drawText("Nothing in this period.", M + 3, y + 16f, p(9f, mute))
    val pl = { v: Long? -> if (v == null || v == 0L) "" else Fees.plain(v) }
    s.lines.forEachIndexed { i, l ->
        if (y + 18f > H - 60f) newPage(false)
        if (i % 2 == 1) c!!.drawRect(M, y, W - M, y + 18f, Paint().apply { color = zebra })
        val cells = listOf(DT.format(Date(l.atMs)), l.description + (if (l.isWithdrawal && l.status != "COMPLETED") " (${l.status.lowercase()})" else ""), l.paymentRef ?: l.orderRef ?: l.transactionRef ?: "",
            pl(l.creditMinor), pl(l.grossMinor), pl(l.commissionMinor), pl(l.withdrawalFeeMinor), pl(l.gatewayFeeMinor), pl(l.netPaidMinor), Fees.plain(l.balanceMinor))
        cells.forEachIndexed { j, t -> val col = cols[j]; val pa = p(7.5f, ink, j == 8, col.right); c!!.drawText(fit(t, pa, col.w - 5), if (col.right) col.x + col.w - 3 else col.x + 3, y + 12.5f, pa) }
        y += 18f
    }
    if (y + 40f < H - 60f) {
        y += 18f
        c!!.drawText("Sales are credited in full; commission, withdrawal fees and gateway transfer fees are deducted only when you withdraw.", M, y, p(7.5f, mute))
        c!!.drawText("For each withdrawal: gross = commission + withdrawal fee + gateway fee + net paid.", M, y + 11f, p(7.5f, mute))
    }
    footer(); finish()
}
