package com.cgel.karoo.extension

import com.cgel.karoo.R
import com.cgel.karoo.core.EventStatus
import com.cgel.karoo.core.FetchedSnapshot
import com.cgel.karoo.core.reconcileActiveSymbols
import com.cgel.karoo.core.supportSymbolId
import io.hammerhead.karooext.models.HideSymbols
import io.hammerhead.karooext.models.MapEffect
import io.hammerhead.karooext.models.ShowSymbols
import io.hammerhead.karooext.models.Symbol
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.collectLatest

// 與 packages/shared/src/liveSnapshot.ts 的 POSITION_MAX_AGE_MS 一致，剛好 45 秒仍有效。
private const val POSITION_MAX_AGE_MS = 45_000L

/** 新快照會取消上一次的到期排程。輪詢失敗時仍以收到快照後經過的時間清除舊位置。 */
internal suspend fun Flow<FetchedSnapshot?>.collectSupportSymbols(
    clock: () -> Long = System::currentTimeMillis,
    initialShown: Set<String> = emptySet(),
    onShownChanged: (Set<String>) -> Unit = {},
    send: (MapEffect) -> Unit,
) {
    var shown = initialShown
    collectLatest { fetched ->
        if (fetched == null || fetched.snapshot.status == EventStatus.ENDED) {
            val diff = reconcileActiveSymbols<Symbol.Icon>(shown, emptyList()) { it.id }
            if (diff.hideIds.isNotEmpty()) send(HideSymbols(diff.hideIds))
            if (diff.nextShown != shown) {
                shown = diff.nextShown
                onShownChanged(shown)
            }
            return@collectLatest
        }
        val snap = fetched.snapshot
        while (true) {
            val now = snap.serverTime + (clock() - fetched.fetchedAt).coerceAtLeast(0)
            var nextExpiry = snap.endsAt
            val symbols = snap.supportVehicles.mapNotNull { car ->
                if (!car.sharing) return@mapNotNull null
                val lat = car.lat ?: return@mapNotNull null
                val lng = car.lng ?: return@mapNotNull null
                val ts = car.ts ?: return@mapNotNull null
                val expiry = minOf(snap.endsAt, ts + POSITION_MAX_AGE_MS + 1)
                if (expiry <= now) return@mapNotNull null
                nextExpiry = minOf(nextExpiry, expiry)
                Symbol.Icon(supportSymbolId(car.id), lat, lng, R.drawable.ic_support_car, 0f)
            }
            val diff = reconcileActiveSymbols(shown, symbols) { it.id }
            if (diff.hideIds.isNotEmpty()) send(HideSymbols(diff.hideIds))
            if (diff.showItems.isNotEmpty()) send(ShowSymbols(diff.showItems))
            if (diff.nextShown != shown) {
                shown = diff.nextShown
                onShownChanged(shown)
            }
            if (symbols.isEmpty()) break
            delay(nextExpiry - now)
        }
    }
}
