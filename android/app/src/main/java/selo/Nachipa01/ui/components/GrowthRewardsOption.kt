package selo.Nachipa01.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.theme.Selo

/**
 * "Use Growth Rewards" at checkout. Shows only when the member has credits usable for this kind of purchase. The amount
 * shown is the server's preview; the server works it out again when the order is placed (nothing is trusted from here).
 */
@Composable
fun GrowthRewardsOption(category: String, totalNgwee: Long, checked: Boolean, onChange: (Boolean) -> Unit, onAmount: (Long) -> Unit = {}) {
    if (!selo.Nachipa01.domain.Cities.options.growth) return // outside Zambia only when switched on for the country
    val app = LocalAppState.current
    var applicable by remember { mutableLongStateOf(0L) }
    var maxPct by remember { mutableLongStateOf(50L) }
    LaunchedEffect(category, totalNgwee) {
        val r = runCatching { app.backend.growth("growth_redeemPreview", mapOf("category" to category, "totalNgwee" to totalNgwee)) }.getOrNull()
        applicable = if (r?.get("enabled") == true) (r["applicableNgwee"] as? Number)?.toLong() ?: 0L else 0L
        maxPct = (r?.get("maxPct") as? Number)?.toLong() ?: 50L
        if (applicable <= 0 && checked) onChange(false)
    }
    LaunchedEffect(checked, applicable) { onAmount(if (checked) applicable else 0L) }
    if (applicable <= 0) return
    Row(Modifier.fillMaxWidth().background(Selo.GreenTint, RoundedCornerShape(12.dp)).clickable { onChange(!checked) }.padding(10.dp), verticalAlignment = Alignment.CenterVertically) {
        Checkbox(checked, onChange, colors = CheckboxDefaults.colors(checkedColor = Selo.GreenDark))
        Column(Modifier.weight(1f)) {
            Text("Use K%,.2f of my Growth Rewards".format(applicable / 100.0), fontWeight = FontWeight.SemiBold)
            Text(if (applicable >= totalNgwee) "Covers the whole amount — no mobile money prompt." else "Rewards pay up to $maxPct% of an order; you pay the rest by mobile money.",
                color = Selo.Mute, fontSize = 12.sp)
        }
    }
}
