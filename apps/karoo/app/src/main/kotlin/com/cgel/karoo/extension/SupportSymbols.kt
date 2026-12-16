package com.cgel.karoo.extension

import com.cgel.karoo.R
import com.cgel.karoo.core.EventStatus
import com.cgel.karoo.core.FetchedSnapshot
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
    send: (MapEffect) -> Unit,
) {
    var shown = emptySet<String>()
    collectLatest { fetched ->
        if (fetched == null || fetched.snapshot.status == EventStatus.ENDED) {
            if (shown.isNotEmpty()) send(HideSymbols(shown.toList()))
            shown = emptySet()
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
                Symbol.Icon("support-${car.id}", lat, lng, R.drawable.ic_support_car, 0f)
            }
            val ids = symbols.mapTo(HashSet()) { it.id }
            val gone = shown - ids
            if (gone.isNotEmpty()) send(HideSymbols(gone.toList()))
            if (symbols.isNotEmpty()) send(ShowSymbols(symbols))
            shown = ids
            if (symbols.isEmpty()) break
            delay(nextExpiry - now)
        }
    }
}
