package selo.Nachipa01.ui

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import selo.Nachipa01.data.model.DemandMap
import selo.Nachipa01.data.repo.Backend
import selo.Nachipa01.data.repo.DemoBackend
import selo.Nachipa01.data.repo.DemoDemand
import selo.Nachipa01.ui.screens.rider.DemandMapScreen
import selo.Nachipa01.ui.theme.SeloTheme

/** Rider demand map: ALL CATEGORIES by default, category filters re-query, zone breakdown, alert preferences. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class DemandMapTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    private class Recording(d: DemoBackend) : Backend by d {
        val filters = mutableListOf<String>(); val alerts = mutableListOf<Pair<String, List<String>>>()
        override suspend fun demandMap(filter: String): DemandMap { filters += filter; return DemoDemand.map(filter) }
        override suspend fun setDemandAlerts(mode: String, groups: List<String>) { alerts += mode to groups }
    }

    private fun show(b: Recording) {
        val app = AppState(b)
        rule.setContent { SeloTheme { CompositionLocalProvider(LocalAppState provides app) { DemandMapScreen {} } } }
        rule.waitUntil(5_000) { rule.onAllNodesWithTag("zone-cbd").fetchSemanticsNodes().isNotEmpty() }
    }

    @Test fun defaultsToAllCategoriesAndShowsCombinedDemand() {
        val b = Recording(DemoBackend()); show(b)
        assertEquals("all", b.filters.first())
        rule.onNodeWithTag("filter-all").assertIsSelected()
        rule.onNodeWithText("77 deliveries waiting for riders · All categories").assertExists()
    }

    @Test fun tappingAZoneShowsTheCategoryBreakdown() {
        show(Recording(DemoBackend()))
        rule.onNodeWithTag("zone-cbd").performClick()
        rule.onNodeWithTag("zone-title").assertTextEquals("LUSAKA CBD")
        rule.onNodeWithText("Total unassigned deliveries").assertExists()
        for (l in listOf("Food", "Groceries", "Retail", "Parcels", "Other eligible deliveries", "Available riders", "Incoming riders", "Opportunity score")) rule.onNodeWithText(l).assertExists()
    }

    @Test fun categoryFilterRecalculates() {
        val b = Recording(DemoBackend()); show(b)
        rule.onNodeWithTag("filter-parcels").performScrollTo().performClick()
        rule.waitUntil(5_000) { b.filters.contains("parcels") }
        rule.waitUntil(5_000) { rule.onAllNodesWithText("19 deliveries waiting for riders · Parcels").fetchSemanticsNodes().isNotEmpty() }
    }

    @Test fun riderChoosesParcelOnlyAlerts() {
        val b = Recording(DemoBackend()); show(b)
        rule.onNodeWithTag("demand-alerts").performClick()
        rule.onNodeWithTag("mode-parcels").performClick()
        rule.onNodeWithText("Save").performClick()
        rule.waitUntil(5_000) { b.alerts.isNotEmpty() }
        assertEquals("parcels" to emptyList<String>(), b.alerts.single())
    }
}
