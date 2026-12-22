package com.cgel.karoo.extension

import com.cgel.karoo.R
import com.cgel.karoo.core.ContractJson
import com.cgel.karoo.core.FetchedSnapshot
import com.cgel.karoo.core.RoomSnapshot
import io.hammerhead.karooext.models.HideSymbols
import io.hammerhead.karooext.models.MapEffect
import io.hammerhead.karooext.models.ShowSymbols
import io.hammerhead.karooext.models.Symbol
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class SupportSymbolsTest {
    private val car = """{"id":"a","name":"補給","color":"#38bdf8","sharing":true,"lat":25.0,"lng":121.5,"ts":1000}"""

    private fun snapshot(cars: String? = null): RoomSnapshot = ContractJson.decodeFromString(
        """{"eventId":"e","status":"live","serverTime":11000,"endsAt":100000,"riders":[],"states":[],"groups":[]
            ${if (cars == null) "" else ""","supportVehicles":[$cars]"""}}""",
    )

    @Test
    fun mapsOnlySharedFixesAndMovesTheSameSymbolUntilOffline() = runTest {
        val latest = MutableStateFlow<FetchedSnapshot?>(FetchedSnapshot(snapshot(), 0))
        val effects = mutableListOf<MapEffect>()
        backgroundScope.launch { latest.collectSupportSymbols({ currentTime }) { effects.add(it) } }
        runCurrent()
        assertTrue(effects.isEmpty())
        val missing = """{"id":"b","sharing":true,"lat":null,"lng":null,"ts":null}"""
        val offline = car.replace("true", "false")
        latest.value = FetchedSnapshot(snapshot("$car,$missing"), 0)
        runCurrent()
        val icon = (effects.single() as ShowSymbols).symbols.single() as Symbol.Icon
        assertEquals("support-a", icon.id)
        assertEquals(R.drawable.ic_support_car, icon.iconRes)
        assertEquals(25.0, icon.lat, 0.0)
        assertEquals(121.5, icon.lng, 0.0)

        latest.value = FetchedSnapshot(snapshot(car.replace("25.0", "25.1")), 0)
        runCurrent()
        val moved = (effects.last() as ShowSymbols).symbols.single() as Symbol.Icon
        assertEquals(icon.id, moved.id)
        assertEquals(25.1, moved.lat, 0.0)
        latest.value = FetchedSnapshot(snapshot(offline), 0)
        runCurrent()
        assertEquals(listOf(icon.id), (effects.last() as HideSymbols).symbolIds)
        assertEquals(3, effects.size)
    }

    @Test
    fun newerFixReplacesExpiryAndEmptySnapshotHidesTheCar() = runTest {
        val latest = MutableStateFlow<FetchedSnapshot?>(FetchedSnapshot(snapshot(car), 0))
        val effects = mutableListOf<MapEffect>()
        backgroundScope.launch { latest.collectSupportSymbols({ currentTime }) { effects.add(it) } }
        advanceTimeBy(30000)
        val updated = snapshot(car.replace("1000", "41000")).copy(serverTime = 41000)
        latest.value = FetchedSnapshot(updated, currentTime)
        advanceTimeBy(6000)
        assertEquals(2, effects.size)
        assertTrue(effects.all { it is ShowSymbols })
        latest.value = FetchedSnapshot(snapshot(""), currentTime)
        runCurrent()
        assertEquals(listOf("support-a"), (effects.last() as HideSymbols).symbolIds)
        advanceTimeBy(50000)
        assertEquals(3, effects.size)
    }

    @Test
    fun expiresEachFixOnServerTimeWithoutAnotherPollAndClearsOnUnpair() = runTest {
        val newer = """{"id":"b","sharing":true,"lat":25.1,"lng":121.6,"ts":11000}"""
        val latest = MutableStateFlow<FetchedSnapshot?>(FetchedSnapshot(snapshot("$car,$newer"), 600000))
        val effects = mutableListOf<MapEffect>()
        backgroundScope.launch { latest.collectSupportSymbols({ 600000 + currentTime }) { effects.add(it) } }
        advanceTimeBy(35000)
        runCurrent()
        assertEquals(2, (effects.single() as ShowSymbols).symbols.size)
        advanceTimeBy(1)
        runCurrent()
        assertEquals(listOf("support-a"), (effects[1] as HideSymbols).symbolIds)
        assertEquals("support-b", (effects[2] as ShowSymbols).symbols.single().id)
        latest.value = null
        runCurrent()
        assertEquals(listOf("support-b"), (effects.last() as HideSymbols).symbolIds)
        advanceTimeBy(20000)
        assertEquals(4, effects.size)
    }

    @Test
    fun hidesPersistedSupportCarsAfterRestartWhenClearedOrOffline() = runTest {
        val latest = MutableStateFlow<FetchedSnapshot?>(null)
        val effects = mutableListOf<MapEffect>()
        var persisted = setOf("support-a")
        backgroundScope.launch {
            latest.collectSupportSymbols(
                clock = { currentTime },
                initialShown = persisted,
                onShownChanged = { persisted = it },
                send = effects::add,
            )
        }
        runCurrent()
        assertEquals(listOf("support-a"), (effects.single() as HideSymbols).symbolIds)
        assertTrue(persisted.isEmpty())

        latest.value = FetchedSnapshot(snapshot(car), 0)
        runCurrent()
        assertEquals(setOf("support-a"), persisted)

        // 模擬 map layer 重綁後車子已停止分享
        val effects2 = mutableListOf<MapEffect>()
        var persisted2 = persisted
        val latest2 = MutableStateFlow<FetchedSnapshot?>(FetchedSnapshot(snapshot(car.replace("true", "false")), 0))
        backgroundScope.launch {
            latest2.collectSupportSymbols(
                clock = { currentTime },
                initialShown = persisted2,
                onShownChanged = { persisted2 = it },
                send = effects2::add,
            )
        }
        runCurrent()
        assertEquals(listOf("support-a"), (effects2.single() as HideSymbols).symbolIds)
        assertTrue(persisted2.isEmpty())
    }
}
