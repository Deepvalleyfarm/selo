package selo.Nachipa01.domain

import selo.Nachipa01.data.model.PlatformConfig
import kotlin.math.roundToLong

/** All amounts are in ngwee (K1 = 100 ngwee) to avoid floating point drift. */
data class OrderQuote(
    val goodsNgwee: Long,
    val deliveryNgwee: Long,
    val serviceFeeNgwee: Long,
    val insurancePremiumNgwee: Long,
    /** Transaction (payment processing) fee, applied to everything else the buyer pays. */
    val processingFeeNgwee: Long = 0,
) {
    val totalNgwee get() = goodsNgwee + deliveryNgwee + serviceFeeNgwee + insurancePremiumNgwee + processingFeeNgwee
}

data class PayoutSplit(
    val sellerNetNgwee: Long,
    val platformFeeNgwee: Long,
    val riderNetNgwee: Long,
    val riderPlatformFeeNgwee: Long,
    val socialFundNgwee: Long,
)

object Fees {
    fun kwachaToNgwee(k: Double) = (k * 100).roundToLong()

    fun deliveryFee(distanceKm: Double, cfg: PlatformConfig): Long =
        kwachaToNgwee(cfg.deliveryBaseFee + distanceKm * cfg.deliveryFeePerKm)

    fun quote(goodsNgwee: Long, distanceKm: Double, cfg: PlatformConfig, declaredValueNgwee: Long = 0): OrderQuote {
        val delivery = deliveryFee(distanceKm, cfg)
        val service = (goodsNgwee * cfg.buyerServiceFeePct / 100.0).roundToLong()
        val capped = declaredValueNgwee.coerceAtMost(kwachaToNgwee(cfg.insuranceMaxDeclaredValue))
        val premium = (capped * cfg.insurancePremiumPct / 100.0).roundToLong()
        val processing = ((goodsNgwee + delivery + service + premium) * cfg.paymentProcessingPct / 100.0).roundToLong()
        return OrderQuote(goodsNgwee, delivery, service, premium, processing)
    }

    /** Seller leg at PICKED_UP, rider leg at DELIVERED (Escrow Engine spec). */
    fun split(goodsNgwee: Long, deliveryNgwee: Long, cfg: PlatformConfig): PayoutSplit {
        val platform = kwachaToNgwee(cfg.flatPlatformFeeKwacha).coerceAtMost(goodsNgwee)
        val riderFee = (deliveryNgwee * cfg.riderPlatformFeePct / 100.0).roundToLong()
        val fund = (deliveryNgwee * cfg.socialFundPct / 100.0).roundToLong()
        return PayoutSplit(
            sellerNetNgwee = goodsNgwee - platform,
            platformFeeNgwee = platform,
            riderNetNgwee = deliveryNgwee - riderFee - fund,
            riderPlatformFeeNgwee = riderFee,
            socialFundNgwee = fund,
        )
    }

    fun agentCommission(saleNgwee: Long, ratePct: Double, cfg: PlatformConfig): Pair<Long, Long> {
        val gross = (saleNgwee * ratePct / 100.0).roundToLong()
        val cut = (gross * cfg.agentPlatformCutPct / 100.0).roundToLong()
        return gross to gross - cut
    }

    /**
     * Local-currency commerce: the signed-in account's currency. Everything one account sees (its country's listings,
     * its orders, its balances) is in that currency, so every amount on screen formats with it. Zambia: "K 1,234.00".
     */
    @Volatile var currency: String = "ZMW"

    fun formatK(ngwee: Long): String = format(ngwee, currency)

    /** Minor units → a plain number in the account's currency ("1,234.50"; UGX "5,000"), for tables and CSV exports. */
    fun plain(minor: Long, code: String = currency, grouping: Boolean = true): String {
        val d = digits(code); var pow = 1.0; repeat(d) { pow *= 10 }
        return (if (grouping) "%,.${d}f" else "%.${d}f").format(java.util.Locale.UK, minor / pow)
    }

    /** Balance cards spell the currency out: "ZMW 1,234.00", "KES 1,234.00". */
    fun withCode(minor: Long, code: String = currency): String = "$code ${plain(minor, code)}"

    /** Minor-unit digits of the account's currency (ZMW 2, UGX 0). */
    fun digits(code: String = currency): Int = if (code == "ZMW") 2 else runCatching { java.util.Currency.getInstance(code).defaultFractionDigits }.getOrDefault(2).coerceAtLeast(0)

    /** An amount a seller typed ("150.50") → minor units of the account's currency. */
    fun toMinor(amount: Double, code: String = currency): Long { var pow = 1.0; repeat(digits(code)) { pow *= 10 }; return (amount * pow).roundToLong() }

    /** Minor units of [code] → "K 1,234.00", "KES 1,234.00", "UGX 5,000" (digits from the ISO currency). */
    fun format(minor: Long, code: String): String {
        if (code == "ZMW") {
            val k = minor / 100
            val n = kotlin.math.abs(minor % 100)
            return "K ${"%,d".format(k)}.${n.toString().padStart(2, '0')}"
        }
        val digits = runCatching { java.util.Currency.getInstance(code).defaultFractionDigits }.getOrDefault(2).coerceAtLeast(0)
        if (digits == 0) return "$code ${"%,d".format(minor)}"
        var pow = 1L; repeat(digits) { pow *= 10 }
        val whole = minor / pow
        val frac = kotlin.math.abs(minor % pow).toString().padStart(digits, '0')
        return "$code ${"%,d".format(whole)}.$frac"
    }

    /** Boost: price per day by reach × days. Feed Story: flat price for 24 h. Mirrors functions/src/promotions.ts promoPrice. */
    fun promoPriceNgwee(type: String, reach: selo.Nachipa01.data.model.BoostReach, days: Int, cfg: PlatformConfig): Long =
        if (type == "story") kwachaToNgwee(cfg.storyPrice24h)
        else kwachaToNgwee(when (reach) {
            selo.Nachipa01.data.model.BoostReach.LOCAL -> cfg.boostLocalPerDay
            selo.Nachipa01.data.model.BoostReach.REGIONAL -> cfg.boostRegionalPerDay
            selo.Nachipa01.data.model.BoostReach.NATIONAL -> cfg.boostNationalPerDay
        }) * days.coerceIn(1, 30)
}
