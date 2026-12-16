package com.cgel.karoo.core

import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assume.assumeTrue
import org.junit.Before
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

/**
 * 用真的 HTTP 伺服器（MockWebServer）驗證 OkHttp 傳輸與 ApiClient 組出的請求。
 * 沙箱若禁止綁定本機連接埠就略過（不算失敗）。
 */
class OkHttpTransportTest {
    private var server: MockWebServer? = null

    @Before
    fun start() {
        val s = MockWebServer()
        val started = runCatching { s.start() }.isSuccess
        assumeTrue("無法綁定本機連接埠，略過", started)
        server = s
    }

    @After
    fun stop() {
        runCatching { server?.shutdown() }
    }

    private fun client() = ApiClient(server!!.url("/").toString().trimEnd('/'), OkHttpTransport())

    @Test
    fun uploadSendsJsonWithBearer() = runTest {
        server!!.enqueue(MockResponse().setBody("""{"accepted":1,"status":"live"}"""))
        val r = client().uploadTelemetry("ev1", "tok", listOf(TelemetryReport(ts = 1, lat = 25.0, lng = 121.0)))
        assertEquals(TelemetryAccepted(1, EventStatus.LIVE), assertIs<ApiResult.Ok<TelemetryAccepted>>(r).value)
        val req = server!!.takeRequest()
        assertEquals("POST", req.method)
        assertEquals("/api/events/ev1/telemetry", req.path)
        assertEquals("Bearer tok", req.getHeader("Authorization"))
        assertEquals(true, req.getHeader("Content-Type")?.startsWith("application/json"))
        assertEquals("""{"reports":[{"ts":1,"lat":25.0,"lng":121.0,"source":"karoo"}]}""", req.body.readUtf8())
    }

    @Test
    fun patchIsSupported() = runTest {
        server!!.enqueue(MockResponse().setResponseCode(204))
        val r = client().setShareMetrics("ev1", "tok", false)
        assertEquals(false, assertIs<ApiResult.Ok<Boolean>>(r).value)
        assertEquals("PATCH", server!!.takeRequest().method)
    }

    @Test
    fun errorBodyIsParsed() = runTest {
        server!!.enqueue(
            MockResponse().setResponseCode(409).setBody("""{"error":{"code":"ride_ended","message":"活動已結束"}}"""),
        )
        val r = client().snapshot("ev1", "tok")
        val e = assertIs<ApiResult.HttpError>(r)
        assertEquals(409, e.status)
        assertEquals("ride_ended", e.code)
        assertEquals("活動已結束", e.message)
    }

    @Test
    fun connectionRefusedIsNetworkError() = runTest {
        val url = server!!.url("/").toString().trimEnd('/')
        server!!.shutdown()
        val r = ApiClient(url, OkHttpTransport()).pair("123456")
        assertIs<ApiResult.NetworkError>(r)
    }
}
