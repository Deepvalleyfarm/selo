package selo.Nachipa01.data.repo

/**
 * Demo answers for the agency_* callables. Numbers follow the worked example in the spec (K10,000 sale, 5% commission,
 * 10% SeloNaChipa fee on the commission → K500 gross, K50 fee, K450 net to the agent). Clearly sample data.
 */
object DemoAgency {
    private val now get() = System.currentTimeMillis()
    private val agreements = mutableListOf<MutableMap<String, Any?>>(
        mutableMapOf("id" to "demo-ag-1", "status" to "ACTIVE", "type" to "PERCENT", "pct" to 5, "fixedMinor" to null, "currency" to "ZMW", "categories" to emptyList<String>(),
            "reverseOnRefund" to true, "startAtMs" to System.currentTimeMillis() - 20 * 86_400_000L, "endAtMs" to null, "counterparty" to "Demo Hardware Store", "proposedByMe" to true,
            "notes" to null, "termsValid" to true),
        mutableMapOf("id" to "demo-ag-2", "status" to "PROPOSED", "type" to "FIXED", "pct" to null, "fixedMinor" to 2500, "currency" to "ZMW", "categories" to emptyList<String>(),
            "reverseOnRefund" to true, "startAtMs" to System.currentTimeMillis() - 86_400_000L, "endAtMs" to null, "counterparty" to "Demo Fresh Produce", "proposedByMe" to false,
            "notes" to "K25 per delivered order", "termsValid" to true),
    )
    private fun sale(ref: String, status: String, label: String, purchase: Long, gross: Long, fee: Long, settlement: String?, note: String? = null, daysAgo: Int) = mapOf(
        "transactionRef" to ref, "commissionId" to ref, "sellerName" to "Demo Hardware Store", "product" to "1 × Demo item", "buyerRef" to "B-7F3A21",
        "purchaseMinor" to purchase, "commissionableMinor" to purchase, "currency" to "ZMW", "dateMs" to now - daysAgo * 86_400_000L, "status" to status, "statusLabel" to label,
        "agreementRef" to "demo-ag-1", "rate" to "5%", "grossCommissionMinor" to gross, "platformFeeMinor" to fee, "netCommissionMinor" to gross - fee,
        "platformFeeRate" to if (fee > 0) "10%" else null, "settlementRef" to settlement, "note" to note)
    private fun sales() = listOf(
        sale("demo-order-3", "PENDING", "Pending", 400_000, 20_000, 0, null, "Waiting for delivery to be confirmed", 0),
        sale("demo-order-2", "CREDITED", "Credited to Agent Ledger", 1_000_000, 50_000, 5_000, null, null, 3),
        sale("demo-order-1", "PAID", "Paid", 200_000, 10_000, 1_000, "demo-withdrawal-1", null, 12),
        sale("demo-order-0", "REVERSED", "Reversed", 300_000, 15_000, 1_500, null, "Buyer refunded", 15))

    fun answer(name: String, data: Map<String, Any?>): Map<String, Any?> = when (name) {
        "agency_agreements" -> mapOf("agreements" to agreements.toList())
        "agency_agreementPropose" -> {
            val id = "demo-ag-${agreements.size + 1}"
            agreements.add(0, mutableMapOf("id" to id, "status" to "PROPOSED", "type" to data["type"], "pct" to data["pct"], "fixedMinor" to data["fixedMinor"], "currency" to "ZMW",
                "categories" to emptyList<String>(), "reverseOnRefund" to true, "startAtMs" to now, "endAtMs" to null, "counterparty" to "${data["counterpartyMsisdn"]}",
                "proposedByMe" to true, "notes" to data["notes"], "termsValid" to true))
            mapOf("agreementId" to id)
        }
        "agency_agreementRespond" -> { val st = if (data["accept"] == true) "ACTIVE" else "DECLINED"; agreements.find { it["id"] == data["agreementId"] }?.set("status", st); mapOf("status" to st) }
        "agency_agreementTerminate" -> { agreements.find { it["id"] == data["agreementId"] }?.let { it["status"] = if (it["status"] == "PROPOSED") "WITHDRAWN" else "TERMINATED"; it["endAtMs"] = now }; mapOf("ok" to true) }
        "agency_mySales" -> mapOf("sales" to sales(), "totals" to mapOf("sales" to 4, "pendingGrossMinor" to 20_000, "earnedGrossMinor" to 60_000, "platformFeeMinor" to 6_000,
            "netEarnedMinor" to 54_000, "paidOutMinor" to 9_000, "reversedMinor" to 13_500))
        "agency_sellerSales" -> mapOf("sales" to sales().map { it + mapOf("agentName" to "Demo Agent", "agentId" to "demo-agent", "deliveryMinor" to 3_500, "buyerFeesMinor" to 0,
            "taxesMinor" to 0, "platformTransactionFeeMinor" to 0, "sellerProceedsMinor" to it["purchaseMinor"], "commissionSetAsideMinor" to it["grossCommissionMinor"],
            "escrowStatus" to "RELEASED", "sellerPayoutStatus" to "CREDITED", "paymentMethod" to "Mobile money", "settlementRef" to "sale_${it["transactionRef"]}") })
        else -> mapOf("ok" to true)
    }
}
