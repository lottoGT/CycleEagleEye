package com.cgel.karoo.extension

import com.cgel.karoo.core.EventStatus
import com.cgel.karoo.core.FetchedSnapshot
import com.cgel.karoo.core.Poi
import com.cgel.karoo.core.RiderMarker
import com.cgel.karoo.core.RiderMarkers
import com.cgel.karoo.core.reconcileActiveSymbols
import com.cgel.karoo.core.reconcilePoiSymbols
import com.cgel.karoo.core.riderSymbolId
import io.hammerhead.karooext.models.HideSymbols
import io.hammerhead.karooext.models.MapEffect
import io.hammerhead.karooext.models.ShowSymbols
import io.hammerhead.karooext.models.Symbol
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.combine

/**
 * 收集沿線地點清單與開關，轉為 Karoo 的 [HideSymbols]／[ShowSymbols]。
 * [initialShown] 來自持久化快取；開關關閉時會連同目前地點清單所有 id 一起送出 [HideSymbols]。
 */
internal suspend fun collectPoiSymbols(
    poisFlow: Flow<List<Poi>?>,
    showPoisFlow: Flow<Boolean>,
    initialShown: Set<String> = emptySet(),
    onShownChanged: (Set<String>) -> Unit = {},
    toSymbol: (Poi) -> Symbol.Icon,
    log: (String) -> Unit = {},
    send: (MapEffect) -> Unit,
) {
    var shown = initialShown
    combine(poisFlow, showPoisFlow) { pois, on -> pois to on }.collect { (pois, on) ->
        val diff = reconcilePoiSymbols(previousShown = shown, pois = pois, showPois = on)
        if (diff.hideIds.isNotEmpty() || diff.showItems.isNotEmpty()) {
            log("pois map effect: show=$on hide=${diff.hideIds.size} showSymbols=${diff.showItems.size}")
        }
        if (diff.hideIds.isNotEmpty()) send(HideSymbols(diff.hideIds))
        if (diff.showItems.isNotEmpty()) send(ShowSymbols(diff.showItems.map(toSymbol)))
        if (diff.nextShown != shown) {
            shown = diff.nextShown
            onShownChanged(shown)
        }
    }
}

/**
 * 收集房間快照中的其他車友位置，轉為 Karoo 的 [HideSymbols]／[ShowSymbols]。
 * [initialShown] 來自持久化快取，讓 map layer 重綁或擴充重啟後仍能清掉殘留的車友符號。
 */
internal suspend fun collectRiderSymbols(
    snapshots: Flow<FetchedSnapshot?>,
    selfRiderId: () -> String?,
    initialShown: Set<String> = emptySet(),
    onShownChanged: (Set<String>) -> Unit = {},
    toSymbol: (RiderMarker) -> Symbol.Icon,
    send: (MapEffect) -> Unit,
) {
    var shown = initialShown
    snapshots.collect { fetched ->
        val markers = if (fetched == null || fetched.snapshot.status == EventStatus.ENDED) {
            emptyList()
        } else {
            val selfId = selfRiderId()
            // 自己的位置 Karoo 本來就畫了，不重複
            RiderMarkers.from(fetched.snapshot, selfId).filterNot { it.isSelf }
        }
        val diff = reconcileActiveSymbols(shown, markers) { riderSymbolId(it.riderId) }
        if (diff.hideIds.isNotEmpty()) send(HideSymbols(diff.hideIds))
        if (diff.showItems.isNotEmpty()) send(ShowSymbols(diff.showItems.map(toSymbol)))
        if (diff.nextShown != shown) {
            shown = diff.nextShown
            onShownChanged(shown)
        }
    }
}
