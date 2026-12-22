package com.cgel.karoo.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class MapSymbolsTest {
    private fun poi(id: String, category: String = "convenience") =
        Poi(id, category, "地點 $id", null, 25.0, 121.5, 1000.0, 20.0)

    @Test
    fun symbolIdPrefixesAreStableAndMutuallyDisjoint() {
        val p = poiSymbolId(poi("abc"))
        val r = riderSymbolId("abc")
        val s = supportSymbolId("abc")
        assertEquals("poi-abc", p)
        assertEquals("rider-abc", r)
        assertEquals("support-abc", s)
        assertEquals(3, setOf(p, r, s).size)
    }

    @Test
    fun reconcilePoiSymbolsShowsAllWhenEnabledAndHidesRemovedOnUpdate() {
        val p1 = poi("1")
        val p2 = poi("2")
        val p3 = poi("3")

        val first = reconcilePoiSymbols(previousShown = emptySet(), pois = listOf(p1, p2), showPois = true)
        assertTrue(first.hideIds.isEmpty())
        assertEquals(listOf(p1, p2), first.showItems)
        assertEquals(setOf("poi-1", "poi-2"), first.nextShown)

        val updated = reconcilePoiSymbols(previousShown = first.nextShown, pois = listOf(p2, p3), showPois = true)
        assertEquals(listOf("poi-1"), updated.hideIds)
        assertEquals(listOf(p2, p3), updated.showItems)
        assertEquals(setOf("poi-2", "poi-3"), updated.nextShown)
    }

    @Test
    fun reconcilePoiSymbolsHidesAllCurrentPoisWhenDisabledEvenIfPreviousShownIsEmpty() {
        val p1 = poi("1")
        val p2 = poi("2")

        // 模擬擴充重啟或 map layer 重綁後 shownPois 為空，但開關已關閉
        val diff = reconcilePoiSymbols(previousShown = emptySet(), pois = listOf(p1, p2), showPois = false)
        assertEquals(listOf("poi-1", "poi-2"), diff.hideIds)
        assertTrue(diff.showItems.isEmpty())
        assertTrue(diff.nextShown.isEmpty())
    }

    @Test
    fun reconcilePoiSymbolsHidesUnionOfPreviousAndCurrentWhenDisabled() {
        val p1 = poi("1")
        val p2 = poi("2")

        val diff = reconcilePoiSymbols(
            previousShown = setOf("poi-old", "poi-1"),
            pois = listOf(p1, p2),
            showPois = false,
        )
        assertEquals(listOf("poi-old", "poi-1", "poi-2"), diff.hideIds)
        assertTrue(diff.showItems.isEmpty())
        assertTrue(diff.nextShown.isEmpty())
    }

    @Test
    fun reconcilePoiSymbolsHidesPersistedIdsWhenDisabledBeforePoisLoad() {
        val diff = reconcilePoiSymbols(
            previousShown = setOf("poi-1", "poi-2"),
            pois = null,
            showPois = false,
        )
        assertEquals(listOf("poi-1", "poi-2"), diff.hideIds)
        assertTrue(diff.showItems.isEmpty())
        assertTrue(diff.nextShown.isEmpty())

        val nothing = reconcilePoiSymbols(previousShown = emptySet(), pois = null, showPois = false)
        assertTrue(nothing.hideIds.isEmpty())
        assertTrue(nothing.showItems.isEmpty())
        assertTrue(nothing.nextShown.isEmpty())
    }

    @Test
    fun reconcilePoiSymbolsHidesPreviousWhenPoisClearedWhileEnabled() {
        val diff = reconcilePoiSymbols(
            previousShown = setOf("poi-1", "poi-2"),
            pois = null,
            showPois = true,
        )
        assertEquals(listOf("poi-1", "poi-2"), diff.hideIds)
        assertTrue(diff.showItems.isEmpty())
        assertTrue(diff.nextShown.isEmpty())
    }

    @Test
    fun reconcileActiveSymbolsClearsStaleIdsAfterRestart() {
        val diff = reconcileActiveSymbols(
            previousShown = setOf("rider-old", "rider-active"),
            items = listOf("active", "new"),
            idOf = ::riderSymbolId,
        )
        assertEquals(listOf("rider-old"), diff.hideIds)
        assertEquals(listOf("active", "new"), diff.showItems)
        assertEquals(setOf("rider-active", "rider-new"), diff.nextShown)

        val cleared = reconcileActiveSymbols(
            previousShown = diff.nextShown,
            items = emptyList<String>(),
            idOf = ::riderSymbolId,
        )
        assertEquals(listOf("rider-active", "rider-new"), cleared.hideIds)
        assertTrue(cleared.showItems.isEmpty())
        assertTrue(cleared.nextShown.isEmpty())
    }
}
