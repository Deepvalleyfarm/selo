package selo.Nachipa01.domain

import org.junit.Assert.*
import org.junit.Test
import selo.Nachipa01.domain.MenuOptions.Group
import selo.Nachipa01.domain.MenuOptions.Option

class MenuOptionsTest {
    private val size = Group("size", "Size", true, 1, 1, listOf(Option("reg", "Regular", 0), Option("lg", "Large", 1500)))
    private val extras = Group("extras", "Extras", false, 0, 2, listOf(Option("cheese", "Extra cheese", 500), Option("sauce", "Sauce", 300), Option("x", "Gone", 100, available = false)))
    private val groups = listOf(size, extras)

    @Test fun parsesTheServerShape() {
        val raw = listOf(mapOf("id" to "size", "name" to "Size", "required" to true, "min" to 1, "max" to 1,
            "options" to listOf(mapOf("id" to "reg", "name" to "Regular", "priceNgwee" to 0), mapOf("id" to "lg", "name" to "Large", "priceNgwee" to 1500L, "available" to false))),
            mapOf("id" to "empty", "name" to "Empty", "options" to emptyList<Any>()))
        val g = MenuOptions.parse(raw)
        assertEquals(1, g.size); assertEquals(1500L, g[0].options[1].priceNgwee); assertFalse(g[0].options[1].available)
        assertTrue(MenuOptions.parse(null).isEmpty())
    }

    @Test fun defaultsPickRequiredSingleChoices() {
        assertEquals(mapOf("size" to listOf("reg")), MenuOptions.defaults(groups))
        assertNull(MenuOptions.problem(groups, MenuOptions.defaults(groups)))
    }

    @Test fun validatesLikeTheServer() {
        assertTrue(MenuOptions.problem(groups, emptyMap())!!.contains("Size"))
        assertTrue(MenuOptions.problem(groups, mapOf("size" to listOf("reg"), "extras" to listOf("cheese", "sauce", "x")))!!.contains("at most 2"))
        assertTrue(MenuOptions.problem(groups, mapOf("size" to listOf("reg"), "extras" to listOf("x")))!!.contains("not available"))
        assertTrue(MenuOptions.problem(groups, mapOf("size" to listOf("xl")))!!.contains("no longer"))
    }

    @Test fun pricesAndLabels() {
        val p = mapOf("size" to listOf("lg"), "extras" to listOf("cheese", "sauce"))
        assertEquals(2300L, MenuOptions.extraNgwee(groups, p))
        assertEquals(listOf("Large", "Extra cheese", "Sauce"), MenuOptions.labels(groups, p))
    }

    @Test fun togglingIsRadioOrCheckboxUpToMax() {
        var p = MenuOptions.defaults(groups)
        p = MenuOptions.toggle(size, p, "lg"); assertEquals(listOf("lg"), p["size"])
        p = MenuOptions.toggle(size, p, "lg"); assertEquals(listOf("lg"), p["size"]) // required radio can't be emptied
        p = MenuOptions.toggle(extras, p, "cheese"); p = MenuOptions.toggle(extras, p, "sauce"); p = MenuOptions.toggle(extras, p, "x")
        assertEquals(listOf("cheese", "sauce"), p["extras"])
        p = MenuOptions.toggle(extras, p, "cheese"); assertEquals(listOf("sauce"), p["extras"])
    }
}
