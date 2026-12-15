package selo.Nachipa01.data.repo

/**
 * Demo answer for wallet_statement (clearly sample data): two sales credited in full and one completed withdrawal with
 * illustrative deductions (commission accrued at the sale rates, a 1% withdrawal fee and a K2.50 gateway fee).
 */
object DemoStatement {
    private const val DAY = 86_400_000L

    fun statement(fromMs: Long, toMs: Long): Map<String, Any?> {
        val now = System.currentTimeMillis()
        val all = listOf(
            line("sale_a", now - 6 * DAY, "sale_credit", "Sales proceeds", "SNC-DEMO-101", credit = 45_000, item = "Chitenge fabric (x3)", deferred = 500),
            line("sale_b", now - 4 * DAY, "sale_credit", "Sales proceeds", "SNC-DEMO-102", credit = 30_000, item = "Groundnuts 5 kg", deferred = 500),
            mapOf("id" to "wd_demo", "atMs" to now - 2 * DAY, "type" to "withdrawal", "description" to "Withdrawal", "orderRef" to null, "paymentRef" to "SELO-WD-DEMO", "item" to null,
                "creditMinor" to 0L, "debitMinor" to 75_000L, "grossWithdrawalMinor" to 75_000L, "commissionMinor" to 1_000L, "withdrawalFeeMinor" to 750L, "gatewayFeeMinor" to 250L,
                "totalDeductionsMinor" to 2_000L, "netPaidMinor" to 73_000L, "destination" to "+260 97•• •••514", "transactionRef" to "LIP-DEMO", "status" to "COMPLETED"),
            line("sale_c", now - DAY, "sale_credit", "Sales proceeds", "SNC-DEMO-103", credit = 12_000, item = "Tomatoes (crate)", deferred = 500),
        ).filter { (it["atMs"] as Long) in fromMs until toMs }
        var bal = 0L
        val lines = all.map { l -> bal += (l["creditMinor"] as Long) - (l["debitMinor"] as Long); l + ("balanceMinor" to bal) }
        fun sum(k: String) = lines.sumOf { (it[k] as? Long) ?: 0L }
        return mapOf("fromMs" to fromMs, "toMs" to toMs, "openingMinor" to 0L, "closingMinor" to bal, "lines" to lines, "inProgress" to emptyList<Any>(),
            "totals" to mapOf("salesProceedsMinor" to lines.filter { it["type"] == "sale_credit" }.sumOf { it["creditMinor"] as Long }, "grossWithdrawalsMinor" to sum("grossWithdrawalMinor"),
                "commissionMinor" to sum("commissionMinor"), "withdrawalFeesMinor" to sum("withdrawalFeeMinor"), "gatewayFeesMinor" to sum("gatewayFeeMinor"),
                "totalDeductionsMinor" to sum("totalDeductionsMinor"), "netPaidMinor" to sum("netPaidMinor")))
    }

    fun csv(fromMs: Long, toMs: Long): Pair<String, String> {
        @Suppress("UNCHECKED_CAST") val lines = statement(fromMs, toMs)["lines"] as List<Map<String, Any?>>
        val k = { v: Any? -> (v as? Long)?.let { "%.2f".format(java.util.Locale.UK, it / 100.0) } ?: "" }
        val rows = lines.map { l -> listOf(java.time.Instant.ofEpochMilli(l["atMs"] as Long).toString(), l["description"], l["orderRef"] ?: "", l["paymentRef"] ?: "", k(l["creditMinor"]),
            k(l["debitMinor"]), k(l["grossWithdrawalMinor"]), k(l["commissionMinor"]), k(l["withdrawalFeeMinor"]), k(l["gatewayFeeMinor"]), k(l["totalDeductionsMinor"]), k(l["netPaidMinor"]),
            l["destination"] ?: "", l["transactionRef"] ?: "", l["status"], k(l["balanceMinor"])).joinToString(",") { "\"$it\"" } }
        val head = "Date,Description,Order ref,Payment / settlement ref,Credit,Debit,Gross withdrawal,Platform commission,Platform withdrawal fee,Gateway transfer fee,Total deductions,Net paid,Destination,Transaction ref,Status,Balance"
        return "selo-statement-demo.csv" to (listOf(head) + rows).joinToString("\n")
    }

    private fun line(id: String, at: Long, type: String, desc: String, order: String, credit: Long, item: String, deferred: Long) = mapOf(
        "id" to id, "atMs" to at, "type" to type, "description" to desc, "orderRef" to order, "paymentRef" to null, "item" to item, "creditMinor" to credit, "debitMinor" to 0L,
        "grossWithdrawalMinor" to null, "commissionMinor" to null, "withdrawalFeeMinor" to null, "gatewayFeeMinor" to null, "totalDeductionsMinor" to null, "netPaidMinor" to null,
        "destination" to null, "transactionRef" to order, "status" to "CREDITED", "saleCommissionMinor" to 0L, "commissionDeferredMinor" to deferred)
}
