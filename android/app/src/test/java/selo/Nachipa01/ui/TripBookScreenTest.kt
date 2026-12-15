package selo.Nachipa01.ui

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import selo.Nachipa01.data.model.*
import selo.Nachipa01.data.repo.Backend
import selo.Nachipa01.data.repo.DemoBackend
import selo.Nachipa01.data.repo.DemoData
import selo.Nachipa01.ui.screens.trips.TripBookScreen
import selo.Nachipa01.ui.theme.SeloTheme

/** Map-first Book a Ride: pickup locked to where the phone is, drivers around it, only the destination asked for. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w360dp-h780dp-xxhdpi")
class TripBookScreenTest {
    @get:Rule val rule = createComposeRule()

    private val here = Place("here", "Cairo Road, Lusaka", "Cairo Road", -15.4167, 28.2833, cityId = "lusaka")
    private val mall = Place("mall", "East Park Mall", "Great East Road", -15.3990, 28.3290, cityId = "lusaka")
    private val drivers = listOf(NearbyDriver(-15.4140, 28.2850, 0.4, 3, "Car", false), NearbyDriver(-15.4200, 28.2790, 0.6, 5, "Car", false))

    private class Rides(private val d: DemoBackend, private val other: Boolean) : Backend by d {
        override suspend fun rideAvailability(lat: Double?, lng: Double?) = RideAvailability(true, true, "Lusaka", false, null)
        override suspend fun rideNearby(pickup: Place) = RideNearby(pickup, 8.0, 2, 3,
            listOf(NearbyDriver(-15.4140, 28.2850, 0.4, 3, "Car", false), NearbyDriver(-15.4200, 28.2790, 0.6, 5, "Car", false)), bookForOther = other)
        override suspend fun tripQuote(pickup: Place, dropoff: Place, seats: Int, stops: List<Place>) = TripQuote(6.2, 33, false, "ZMW",
            listOf(TripOption("car.standard", "Selo Car", 4, 6500, pickupEtaMin = 3), TripOption("car.comfort", "Comfort", 4, 8900, pickupEtaMin = 7),
                TripOption("van", "Van", 7, 12000)),
            path = listOf(TripPlace("", pickup.lat, pickup.lng), TripPlace("", -15.41, 28.30), TripPlace("", dropoff.lat, dropoff.lng)))
    }

    private fun render(name: String, dropoff: Place?, other: Boolean = false) {
        val demo = DemoBackend()
        val state = AppState(Rides(demo, other))
        DemoData.demoUser(Role.BUYER, "+260971234512").let { state.signedIn(it); demo.session = it }
        rule.setContent { SeloTheme { CompositionLocalProvider(LocalAppState provides state) { TripBookScreen({}, {}, startAt = here, startDropoff = dropoff) } } }
        rule.mainClock.advanceTimeBy(1_500)
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/$name.png")
    }

    @Test fun lockedPickupAndDriversNearby() {
        render("T1-book-ride-where-to", null, other = true)
        rule.onNodeWithTag("lockedPickup").assertIsDisplayed()
        rule.onNodeWithText("Cairo Road, Lusaka").assertIsDisplayed()
        rule.onNodeWithText("2 drivers nearby · nearest 3 min").assertIsDisplayed()
        rule.onNodeWithText("Where to?").assertIsDisplayed()
        rule.onNodeWithText("For someone else").assertIsDisplayed()
    }

    @Test fun carTypesWithPickupTimesAndRequest() {
        render("T2-book-ride-car-types", mall)
        rule.onNodeWithTag("car-car.standard").assertIsDisplayed()
        rule.onNodeWithText("3 min").assertIsDisplayed()
        rule.onNodeWithTag("requestRide").assertIsDisplayed()
    }
}
