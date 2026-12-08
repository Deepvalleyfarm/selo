package selo.Nachipa01.ui.components

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import selo.Nachipa01.domain.Fees
import selo.Nachipa01.ui.theme.Selo

/**
 * Opt-in pickup SMS (K1.50) with an optional SMS coupon that makes it free. The coupon is only sent to the server when
 * the user taps Apply, so typing doesn't re-price on every key.
 */
@Composable
fun PickupSmsOption(title: String, sub: String, priceNgwee: Long, checked: Boolean, onChecked: (Boolean) -> Unit,
                    appliedCoupon: String?, onApplyCoupon: (String?) -> Unit, couponProblem: String?, couponWaivesNgwee: Long) {
    // Outside Zambia only when the country has pickup SMS switched on (coupons separately).
    val opts = selo.Nachipa01.domain.Cities.options
    if (!opts.pickupSms) return
    var field by remember(appliedCoupon) { mutableStateOf(appliedCoupon ?: "") }
    var showCoupon by remember { mutableStateOf(appliedCoupon != null) }
    SeloCard {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(title, fontWeight = FontWeight.Bold)
                Text("$sub · ${if (appliedCoupon != null && couponWaivesNgwee > 0 && couponProblem == null) "free with your coupon" else Fees.formatK(priceNgwee)}",
                    color = Selo.Mute, fontSize = 12.sp)
            }
            Switch(checked = checked || (appliedCoupon != null && couponProblem == null), onCheckedChange = { on -> onChecked(on); if (!on) onApplyCoupon(null) },
                modifier = Modifier.testTag("pickupSmsSwitch"), colors = SwitchDefaults.colors(checkedTrackColor = Selo.Red))
        }
        if (!opts.coupons) Unit
        else if (!showCoupon) TextButton({ showCoupon = true }, contentPadding = PaddingValues(0.dp)) { Text("Have an SMS coupon?", color = Selo.Red, fontSize = 13.sp) }
        else Row(verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(field, { field = it.uppercase().take(16) }, Modifier.weight(1f).testTag("smsCouponField"), singleLine = true,
                label = { Text("SMS coupon code") }, placeholder = { Text("SMS-XXXXXX") }, isError = appliedCoupon != null && couponProblem != null)
            Spacer(Modifier.width(8.dp))
            if (appliedCoupon != null && couponProblem == null) TextButton({ field = ""; onApplyCoupon(null) }) { Text("Remove", color = Selo.Red) }
            else TextButton({ onApplyCoupon(field.trim().ifEmpty { null }) }, enabled = field.isNotBlank()) { Text("Apply", color = Selo.Red, fontWeight = FontWeight.Bold) }
        }
        if (appliedCoupon != null && couponProblem != null) Text(couponProblem, color = Selo.Red, fontSize = 12.sp)
        if (appliedCoupon != null && couponProblem == null) Text("Coupon applied: the pickup SMS is free on this order.", color = Selo.GreenDark, fontSize = 12.sp, fontWeight = FontWeight.Bold)
    }
}
