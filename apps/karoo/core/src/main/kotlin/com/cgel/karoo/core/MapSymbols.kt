package com.cgel.karoo.core

/**
 * Karoo 地圖符號的穩定識別碼前綴：
 * - 沿線地點：`poi-<poi.id>`（見 [poiSymbolId]）
 * - 其他車友：`rider-<riderId>`
 * - 補給車：`support-<vehicleId>`
 * 三者前綴互斥，避免一個圖層把另一個圖層的符號收掉。
 */
fun riderSymbolId(riderId: String): String = "rider-$riderId"

fun supportSymbolId(vehicleId: String): String = "support-$vehicleId"

/**
 * 一次地圖圖層狀態更新要送給 Karoo 的符號差異：
 * - [hideIds]：要放進 `HideSymbols` 的符號 id（空清單時不發）
 * - [showItems]：要放進 `ShowSymbols` 的項目（空清單時不發）
 * - [nextShown]：更新後仍顯示在地圖上的符號 id 集合
 */
data class SymbolDiff<T>(
    val hideIds: List<String>,
    val showItems: List<T>,
    val nextShown: Set<String>,
)

/**
 * 一般圖層（車友、補給車）的符號差集計算：
 * [previousShown] 減去本輪要顯示的 id 即為要隱藏的符號。
 */
fun <T> reconcileActiveSymbols(
    previousShown: Set<String>,
    items: List<T>,
    idOf: (T) -> String,
): SymbolDiff<T> {
    val nextIds = items.mapTo(LinkedHashSet(), idOf)
    val hideIds = previousShown.filterNot { it in nextIds }
    return SymbolDiff(
        hideIds = hideIds,
        showItems = items,
        nextShown = nextIds,
    )
}

/**
 * 沿線地點圖層的符號差集計算：
 * - 開關開啟（[showPois] == true）：比照一般圖層，隱藏已消失的舊 id 並顯示目前清單。
 * - 開關關閉（[showPois] == false）：除了先前已知顯示的 [previousShown]，
 *   也要對目前地點清單 [pois] 產生的所有 id 發一次隱藏，確保擴充重啟或 map layer 重連時，
 *   Karoo 地圖上殘留的舊地點一定會被清掉。
 */
fun reconcilePoiSymbols(
    previousShown: Set<String>,
    pois: List<Poi>?,
    showPois: Boolean,
): SymbolDiff<Poi> {
    val list = pois.orEmpty()
    if (showPois) {
        return reconcileActiveSymbols(previousShown, list, ::poiSymbolId)
    }
    val toHide = LinkedHashSet<String>(previousShown)
    for (poi in list) {
        toHide.add(poiSymbolId(poi))
    }
    return SymbolDiff(
        hideIds = toHide.toList(),
        showItems = emptyList(),
        nextShown = emptySet(),
    )
}
