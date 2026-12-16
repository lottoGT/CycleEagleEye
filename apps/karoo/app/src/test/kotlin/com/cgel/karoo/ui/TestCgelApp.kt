package com.cgel.karoo.ui

import com.cgel.karoo.AppGraph
import com.cgel.karoo.CgelApp
import com.cgel.karoo.core.ContractJson
import com.cgel.karoo.core.EventStatus
import com.cgel.karoo.core.HttpRequest
import com.cgel.karoo.core.HttpResult
import com.cgel.karoo.core.HttpTransport
import com.cgel.karoo.core.PairDeviceResponse
import com.cgel.karoo.core.RideEvent
import com.cgel.karoo.core.Rider
import com.cgel.karoo.core.TelemetryAccepted
import kotlinx.serialization.encodeToString

/** Robolectric 測試用 Application：不自動連 Karoo IPC，可注入假 HttpTransport。 */
class TestCgelApp : CgelApp() {
    override fun autoStartGraph(): Boolean = false

    fun installFakeGraph(transport: HttpTransport): AppGraph {
        val g = AppGraph(this, transportOverride = transport)
        graphOverride = g
        return g
    }
}

class RecordingFakeTransport(
    private val responder: (HttpRequest) -> HttpResult,
) : HttpTransport {
    val requests = mutableListOf<HttpRequest>()

    override suspend fun execute(request: HttpRequest): HttpResult {
        requests += request
        return responder(request)
    }
}

object UiTestFixtures {
    const val FAKE_SERVER_URL = "https://example.ts.net"
    const val FAKE_PAIRING_CODE = "482913"

    fun samplePairResponse(
        eventId: String = "evt-demo-1",
        eventTitle: String = "陽金 3P 晨騎",
        riderName: String = "阿明",
        riderColor: String = "#38BDF8",
        nowMs: Long = System.currentTimeMillis(),
    ): PairDeviceResponse {
        val event = RideEvent(
            id = eventId,
            title = eventTitle,
            startsAt = nowMs - 15 * 60_000L,
            endsAt = nowMs + 3 * 60 * 60_000L,
            status = EventStatus.LIVE,
        )
        val rider = Rider(
            id = "rider-1",
            eventId = eventId,
            name = riderName,
            avatarId = "roadie-1",
            color = riderColor,
            weightKg = 68.0,
            ftpW = 240.0,
            shareMetrics = true,
            shareHeartRate = true,
            sharePower = true,
            joinedAt = nowMs - 60_000L,
        )
        return PairDeviceResponse(
            riderToken = "fake-token-for-test",
            eventId = eventId,
            rider = rider,
            event = event,
        )
    }

    fun successPairTransport(
        response: PairDeviceResponse = samplePairResponse(),
    ): RecordingFakeTransport = RecordingFakeTransport { req ->
        when {
            req.url.endsWith("/api/pair") -> {
                val json = ContractJson.encodeToString(response)
                HttpResult.Response(200, json.toByteArray(Charsets.UTF_8))
            }
            req.url.contains("/telemetry") -> {
                val json = ContractJson.encodeToString(TelemetryAccepted(accepted = 1, status = EventStatus.LIVE))
                HttpResult.Response(200, json.toByteArray(Charsets.UTF_8))
            }
            else -> HttpResult.Response(200, "{}".toByteArray(Charsets.UTF_8))
        }
    }
}
