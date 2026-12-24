package selo.Nachipa01.ui

import android.net.Uri
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import selo.Nachipa01.data.model.Role
import selo.Nachipa01.domain.ExpiryDates
import selo.Nachipa01.domain.SecurityQuestions
import selo.Nachipa01.ui.screens.auth.RegState
import selo.Nachipa01.ui.screens.auth.pagesFor
import selo.Nachipa01.ui.screens.auth.riderServicesOf
import selo.Nachipa01.ui.screens.auth.submittedText
import selo.Nachipa01.ui.screens.auth.licenceFromId
import java.time.LocalDate

/**
 * The rider application end to end for every kind of operator — cyclist, motorbike rider, car driver, van driver, truck
 * driver — filled in the way people do (dates as on the document: 26/03/2029). Every page must let them through.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class RiderSignupFlowTest {
    private val nextYear = ExpiryDates.display(LocalDate.now().plusYears(2))

    private fun rider(type: String): RegState = RegState(Role.RIDER).apply {
        set("operatorType", type)
        set("vehicleType", mapOf("CYCLIST" to "Bicycle", "MOTORCYCLE" to "Motorbike", "CAR" to "Car", "VAN" to "Van", "TRUCK" to "Small truck").getValue(type))
        chips["services"] = setOf(mapOf("CYCLIST" to "parcels", "MOTORCYCLE" to "parcels", "CAR" to "passenger", "VAN" to "parcels", "TRUCK" to "cargo").getValue(type))
        set("firstName", "Mwila"); set("surname", "Banda"); set("mobile", "0971234567")
        set("idType", "NRC"); set("idNumber", "123456/10/1")
        otpToken = "t"; otpFor = msisdn()
        listOf("idFront", "idBack", "portrait", "licenceFront", "licenceBack", "vehicle", "blueBook", "insurance").forEach { docs[it] = Uri.parse("content://test/$it") }
        set("licenceClass", mapOf("MOTORCYCLE" to "A", "TRUCK" to "C1").getOrDefault(type, "B"))
        set("licenceExpiry", nextYear); set("licenceNumber", "50524753")
        set("make", "Toyota"); set("model", "Corolla"); set("plate", "ABC 1234"); set("capacityTonnes", "1.5"); set("bodyType", "OPEN")
        set("insuranceExpiry", nextYear)
        set("area", "Kabwata"); set("lat", "-15.4"); set("lng", "28.3")
        SecurityQuestions.BANK.take(3).forEach { questionIds.add(it.id); answers[it.id] = "mango tree" }
        pin = "24680"; pinConfirm = "24680"
        set("walletLookup", "found"); ticks["walletConfirmed"] = true
        listOf("terms", "fund", "withdrawFee").forEach { ticks[it] = true }
    }

    private fun stuckAt(s: RegState) = pagesFor(Role.RIDER, SecurityQuestions.BANK).firstNotNullOfOrNull { p -> p.validate(s)?.let { "${p.title}: $it" } }

    @Test fun everyOperatorTypeGetsThroughEveryPage() {
        for (type in listOf("CYCLIST", "MOTORCYCLE", "CAR", "VAN", "TRUCK")) assertNull(type, stuckAt(rider(type)))
    }

    @Test fun vansAndTrucksGiveTonnageAndBodyType() {
        for (type in listOf("VAN", "TRUCK")) {
            assertEquals(type, true, stuckAt(rider(type).apply { set("capacityTonnes", "") })?.contains("tonnes"))
            assertEquals(type, true, stuckAt(rider(type).apply { set("bodyType", "") })?.contains("body type"))
        }
        val s = rider("TRUCK").apply { set("capacityTonnes", "8"); set("bodyType", "REFRIGERATED") }
        assertNull(stuckAt(s))
        assertEquals("8", submittedText(s)["capacityTonnes"]); assertEquals("REFRIGERATED", submittedText(s)["bodyType"])
        // Bicycles, motorbikes and cars aren't asked for tonnage.
        for (type in listOf("CYCLIST", "MOTORCYCLE", "CAR")) assertNull(type, stuckAt(rider(type).apply { set("capacityTonnes", ""); set("bodyType", "") }))
    }

    @Test fun datesTypedAsOnTheLicenceAreAcceptedAndSentAsIsoDates() {
        val s = rider("TRUCK").apply { set("licenceExpiry", "26/03/2029"); set("insuranceExpiry", "5.11.2027") }
        assertNull(stuckAt(s))
        val sent = submittedText(s)
        assertEquals("2029-03-26", sent["licenceExpiry"]); assertEquals("2027-11-05", sent["insuranceExpiry"])
    }

    @Test fun aMistypedYearIsCaughtOnTheLicencePageWithAClearMessage() {
        val msg = stuckAt(rider("CAR").apply { set("licenceExpiry", "26/03/3029") })!!
        assertTrue(msg, msg.startsWith("Licence & photo") && msg.contains("Check the year"))
        val bad = stuckAt(rider("MOTORCYCLE").apply { set("licenceExpiry", "03/2029") })!!
        assertTrue(bad, bad.contains("day/month/year"))
    }

    @Test fun passengerDriversNeedInsuranceOthersDont() {
        assertTrue(stuckAt(rider("CAR").apply { docs.remove("insurance"); set("insuranceExpiry", "") })!!.contains("insurance"))
        assertNull(stuckAt(rider("TRUCK").apply { docs.remove("insurance"); set("insuranceExpiry", "") }))
        assertNull(stuckAt(rider("MOTORCYCLE").apply { docs.remove("insurance"); set("insuranceExpiry", "") }))
    }

    @Test fun cyclistsAreNeverAskedForALicenceAndEveryoneOffersAService() {
        assertNull(stuckAt(rider("CYCLIST").apply { listOf("licenceFront", "licenceBack").forEach { docs.remove(it) }; set("licenceClass", ""); set("licenceExpiry", "") }))
        assertTrue(stuckAt(rider("VAN").apply { chips["services"] = emptySet() })!!.contains("at least one service"))
        assertEquals(listOf("cargo"), riderServicesOf(rider("TRUCK"))["requestedServices"])
    }

    @Test fun expiryDateRules() {
        val today = LocalDate.of(2026, 12, 18)
        assertEquals(LocalDate.of(2029, 3, 26), ExpiryDates.parse("26/03/2029"))
        assertEquals(LocalDate.of(2029, 3, 26), ExpiryDates.parse("2029-03-26"))
        assertNull(ExpiryDates.parse("31/02/2029"))
        assertTrue(ExpiryDates.problem("01/01/2020", "licence expiry date", true, today)!!.contains("has passed"))
        assertNull(ExpiryDates.problem("26/03/2029", "licence expiry date", true, today))
    }

    @Test fun driversWhoUseTheirLicenceAsIdAddItOnce() {
        for (type in listOf("MOTORCYCLE", "CAR", "VAN", "TRUCK")) {
            val s = rider(type).apply { set("idType", "Driver's licence"); set("idNumber", "50524753"); docs.remove("licenceFront"); docs.remove("licenceBack") }
            assertNull(type, stuckAt(s)) // the licence page doesn't ask for the photos again
            val sent = licenceFromId(s, s.docs.toMap())
            assertEquals(sent["idFront"], sent["licenceFront"]); assertEquals(sent["idBack"], sent["licenceBack"])
        }
        // With an NRC as ID the licence photos are still asked for.
        val nrc = rider("CAR").apply { docs.remove("licenceFront") }
        assertTrue(stuckAt(nrc)!!.contains("licence"))
        assertEquals(null, licenceFromId(nrc, nrc.docs.toMap())["licenceFront"])
    }
}
