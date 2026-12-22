package com.cgel.karoo.extension

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.cgel.karoo.R
import com.cgel.karoo.core.ContractJson
import com.cgel.karoo.core.FetchedSnapshot
import com.cgel.karoo.core.Poi
import com.cgel.karoo.core.RoomSnapshot
import com.cgel.karoo.core.poiSymbolId
import com.cgel.karoo.core.riderSymbolId
import com.cgel.karoo.data.ShownSymbolsStore
import com.cgel.karoo.ui.TestCgelApp
import com.cgel.karoo.ui.UiTestFixtures
import io.hammerhead.karooext.models.HideSymbols
import io.hammerhead.karooext.models.MapEffect
import io.hammerhead.karooext.models.ShowSymbols
import io.hammerhead.karooext.models.Symbol
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(application = TestCgelApp::class, sdk = [34])
class MapLayerCollectorsTest {

    private fun poi(id: String) = Poi(id, "convenience", "7-11 $id", "7-ELEVEN", 25.0, 121.5, 500.0, 10.0)

    private fun toPoiSymbol(p: Poi) = Symbol.Icon(poiSymbolId(p), p.lat, p.lng, R.drawable.ic_poi_convenience, 0f)

    private fun riderSnapshot(status: String = "live", riderIds: List<String>): RoomSnapshot {
        val riders = riderIds.joinToString(",") { id ->
            """{"id":"$id","eventId":"e","name":"Rider $id","avatarId":"a","color":"#38bdf8","weightKg":65,"ftpW":220,"shareMetrics":true,"joinedAt":1}"""
        }
        val states = riderIds.joinToString(",") { id ->
            """{"riderId":"$id","lat":25.0,"lng":121.5,"powerEstimated":false,"source":"karoo","lastSeenAt":1000,"online":true}"""
        }
        return ContractJson.decodeFromString(
            """{"eventId":"e","status":"$status","serverTime":2000,"endsAt":100000,"riders":[$riders],"states":[$states],"groups":[]}""",
        )
    }

    @Test
    fun poiToggleOffHidesAllCurrentPoisAndPersistsEmptySet() = runTest {
        val poisFlow = MutableStateFlow<List<Poi>?>(listOf(poi("a"), poi("b")))
        val showFlow = MutableStateFlow(true)
        val effects = mutableListOf<MapEffect>()
        var persisted = emptySet<String>()

        backgroundScope.launch {
            collectPoiSymbols(
                poisFlow = poisFlow,
                showPoisFlow = showFlow,
                initialShown = persisted,
                onShownChanged = { persisted = it },
                toSymbol = ::toPoiSymbol,
                send = effects::add,
            )
        }
        runCurrent()
        assertEquals(1, effects.size)
        assertEquals(listOf("poi-a", "poi-b"), (effects[0] as ShowSymbols).symbols.map { it.id })
        assertEquals(setOf("poi-a", "poi-b"), persisted)

        // 騎乘中關掉沿線地點：立即送出 HideSymbols
        showFlow.value = false
        runCurrent()
        assertEquals(2, effects.size)
        assertEquals(listOf("poi-a", "poi-b"), (effects[1] as HideSymbols).symbolIds)
        assertTrue(persisted.isEmpty())

        // 重新打開：再顯示一次
        showFlow.value = true
        runCurrent()
        assertEquals(3, effects.size)
        assertEquals(listOf("poi-a", "poi-b"), (effects[2] as ShowSymbols).symbols.map { it.id })
        assertEquals(setOf("poi-a", "poi-b"), persisted)
    }

    @Test
    fun poiRestartWithToggleOffHidesPersistedIdsImmediatelyAndLoadedIdsWhenReady() = runTest {
        val poisFlow = MutableStateFlow<List<Poi>?>(null)
        val showFlow = MutableStateFlow(false)
        val effects = mutableListOf<MapEffect>()
        var persisted = setOf("poi-old")

        backgroundScope.launch {
            collectPoiSymbols(
                poisFlow = poisFlow,
                showPoisFlow = showFlow,
                initialShown = persisted,
                onShownChanged = { persisted = it },
                toSymbol = ::toPoiSymbol,
                send = effects::add,
            )
        }
        runCurrent()
        // 還沒抓回地點清單前，先把上次記住的殘留地點清掉
        assertEquals(1, effects.size)
        assertEquals(listOf("poi-old"), (effects[0] as HideSymbols).symbolIds)
        assertTrue(persisted.isEmpty())

        // 地點清單抓回來後，即使 shownPois 已是空的，仍對整份清單發一次 HideSymbols（防舊版殘留）
        poisFlow.value = listOf(poi("a"), poi("b"))
        runCurrent()
        assertEquals(2, effects.size)
        assertEquals(listOf("poi-a", "poi-b"), (effects[1] as HideSymbols).symbolIds)
        assertTrue(effects.none { it is ShowSymbols })
        assertTrue(persisted.isEmpty())
    }

    @Test
    fun riderCollectorClearsPersistedStaleRidersAfterRestartAndOnEnd() = runTest {
        val latest = MutableStateFlow<FetchedSnapshot?>(
            FetchedSnapshot(riderSnapshot(riderIds = listOf("self", "alice")), 0),
        )
        val effects = mutableListOf<MapEffect>()
        var persisted = setOf("rider-ghost", "rider-alice")

        backgroundScope.launch {
            collectRiderSymbols(
                snapshots = latest,
                selfRiderId = { "self" },
                initialShown = persisted,
                onShownChanged = { persisted = it },
                toSymbol = { Symbol.Icon(riderSymbolId(it.riderId), it.lat, it.lng, R.drawable.ic_rider_0, 0f) },
                send = effects::add,
            )
        }
        runCurrent()
        assertEquals(listOf("rider-ghost"), (effects[0] as HideSymbols).symbolIds)
        assertEquals(listOf("rider-alice"), (effects[1] as ShowSymbols).symbols.map { it.id })
        assertEquals(setOf("rider-alice"), persisted)

        // 活動結束 → 清掉所有車友符號
        latest.value = FetchedSnapshot(riderSnapshot(status = "ended", riderIds = listOf("self", "alice")), 1000)
        runCurrent()
        assertEquals(listOf("rider-alice"), (effects[2] as HideSymbols).symbolIds)
        assertTrue(persisted.isEmpty())
    }

    @Test
    fun showPoisSettingPersistsSynchronouslyAndPropagatesFromPrefs() {
        val app = ApplicationProvider.getApplicationContext<TestCgelApp>()
        val g1 = app.installFakeGraph(UiTestFixtures.successPairTransport())
        g1.setShowPois(false)
        assertFalse(g1.showPois.value)

        // 模擬程序重啟：新建 AppGraph 應直接讀到 false
        val g2 = app.installFakeGraph(UiTestFixtures.successPairTransport())
        assertFalse(g2.showPois.value)

        // 透過 SharedPreferences 改值時，listener 應同步更新 StateFlow
        app.getSharedPreferences("cgel_settings", Context.MODE_PRIVATE)
            .edit()
            .putBoolean("show_pois", true)
            .commit()
        assertTrue(g2.showPois.value)
    }

    @Test
    fun shownSymbolsStorePersistsAcrossInstances() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val s1 = ShownSymbolsStore(context)
        s1.saveIds(ShownSymbolsStore.LAYER_POIS, setOf("poi-1", "poi-2"))
        s1.saveIds(ShownSymbolsStore.LAYER_RIDERS, setOf("rider-a"))
        s1.saveIds(ShownSymbolsStore.LAYER_SUPPORT, setOf("support-s1"))
        s1.setRouteDrawn(true)

        val s2 = ShownSymbolsStore(context)
        assertEquals(setOf("poi-1", "poi-2"), s2.loadIds(ShownSymbolsStore.LAYER_POIS))
        assertEquals(setOf("rider-a"), s2.loadIds(ShownSymbolsStore.LAYER_RIDERS))
        assertEquals(setOf("support-s1"), s2.loadIds(ShownSymbolsStore.LAYER_SUPPORT))
        assertTrue(s2.isRouteDrawn())

        s2.saveIds(ShownSymbolsStore.LAYER_POIS, emptySet())
        s2.setRouteDrawn(false)
        assertTrue(ShownSymbolsStore(context).loadIds(ShownSymbolsStore.LAYER_POIS).isEmpty())
        assertFalse(ShownSymbolsStore(context).isRouteDrawn())
    }
}
