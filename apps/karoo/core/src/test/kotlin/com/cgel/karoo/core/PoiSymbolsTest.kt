package com.cgel.karoo.core

import kotlin.test.Test
import kotlin.test.assertEquals

class PoiSymbolsTest {
    private fun poi(id: String = "osm-n1", category: String = "fuel", name: String = "中油") =
        Poi(id, category, name, null, 25.0, 121.5, 1000.0, 40.0)

    @Test
    fun symbolIdHasPoiPrefix() {
        assertEquals("poi-osm-n1", poiSymbolId(poi()))
        assertEquals("poi-osm-n1", poiSymbolId(poi(category = "atm")), "未知分類也用同樣前綴")
    }

    @Test
    fun knownCategoriesMapToThemselves() {
        for (c in listOf("convenience", "fuel", "water", "toilet", "bike_shop", "police", "train_station", "favorite")) {
            assertEquals(c, poiIconKey(c))
        }
    }

    @Test
    fun unknownCategoryFallsBackToOther() {
        assertEquals(OTHER, poiIconKey("atm"))
        assertEquals(OTHER, poiIconKey(""))
        assertEquals(OTHER, poiIconKey("FAVORITE"), "分類是大寫小寫固定列舉，不寬容")
    }
}
