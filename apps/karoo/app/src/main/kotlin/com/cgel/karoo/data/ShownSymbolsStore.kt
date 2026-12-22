package com.cgel.karoo.data

import android.content.Context

/**
 * 記錄目前已送到 Karoo 內建地圖的符號 id（與路線線段狀態）。
 * Karoo 在 map layer 重綁或擴充程序重啟後不會自動清掉舊符號，
 * 持久化各圖層已畫出的 id 後，重啟就能對殘留的舊符號補送 HideSymbols／HidePolyline。
 */
class ShownSymbolsStore(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    @Synchronized
    fun loadIds(layer: String): Set<String> =
        prefs.getStringSet(layer, emptySet())?.toSet().orEmpty()

    @Synchronized
    fun saveIds(layer: String, ids: Set<String>) {
        prefs.edit().apply {
            if (ids.isEmpty()) remove(layer)
            else putStringSet(layer, HashSet(ids))
        }.commit()
    }

    @Synchronized
    fun isRouteDrawn(): Boolean = prefs.getBoolean(KEY_ROUTE_DRAWN, false)

    @Synchronized
    fun setRouteDrawn(drawn: Boolean) {
        prefs.edit().putBoolean(KEY_ROUTE_DRAWN, drawn).commit()
    }

    companion object {
        private const val PREFS_NAME = "cgel_map_symbols"
        const val LAYER_POIS = "shown_poi_ids"
        const val LAYER_RIDERS = "shown_rider_ids"
        const val LAYER_SUPPORT = "shown_support_ids"
        private const val KEY_ROUTE_DRAWN = "shown_route"
    }
}
