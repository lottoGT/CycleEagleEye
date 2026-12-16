package com.cgel.karoo.data

import android.util.Log
import com.cgel.karoo.core.HttpRequest
import com.cgel.karoo.core.HttpResult
import com.cgel.karoo.core.HttpTransport
import io.hammerhead.karooext.KarooSystemService
import io.hammerhead.karooext.models.HttpResponseState
import io.hammerhead.karooext.models.OnHttpResponse
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import kotlin.coroutines.resume

/**
 * 透過 Karoo 的 MakeHttpRequest 送出：有 Wi-Fi（包括手機熱點）走 Wi-Fi，
 * 否則經藍牙由手機上的 Hammerhead App 轉送。
 *
 * waitForConnection = false：沒網路時立刻失敗，由 RideSessionController 自己暫存與退避，
 * 不讓 Karoo 系統替我們排隊（排隊的請求在活動結束後仍可能送出，違反結束即停止）。
 */
class KarooHttpTransport(
    private val karoo: KarooSystemService,
    private val timeoutMs: Long = 20_000,
) : HttpTransport {
    override suspend fun execute(request: HttpRequest): HttpResult {
        if (!karoo.connected) return HttpResult.NetworkError("Karoo 服務未連線")
        val params = try {
            OnHttpResponse.MakeHttpRequest(
                method = request.method,
                url = request.url,
                headers = request.headers,
                body = request.body,
                waitForConnection = false,
            )
        } catch (e: IllegalStateException) {
            return HttpResult.NetworkError(e.message ?: "request too large")
        }
        return withTimeoutOrNull(timeoutMs) {
            suspendCancellableCoroutine { cont ->
                val consumerId = AtomicReference<String?>(null)
                val done = AtomicBoolean(false)
                fun finish(result: HttpResult) {
                    if (!done.compareAndSet(false, true)) return
                    consumerId.get()?.let(karoo::removeConsumer)
                    if (cont.isActive) cont.resume(result)
                }
                val id = karoo.addConsumer<OnHttpResponse>(
                    params,
                    onError = { msg -> finish(HttpResult.NetworkError(msg)) },
                    onComplete = { finish(HttpResult.NetworkError("連線中斷")) },
                ) { event ->
                    val state = event.state
                    if (state is HttpResponseState.Complete) {
                        // 不記 URL 與標頭（含 token），只記結果
                        Log.i(
                            "cgel-http",
                            "${request.method} status=${state.statusCode} body=${state.body?.size ?: "null"}B error=${state.error}",
                        )
                        finish(
                            if (state.statusCode in 100..599) {
                                HttpResult.Response(state.statusCode, state.body)
                            } else {
                                HttpResult.NetworkError(state.error ?: "HTTP ${state.statusCode}")
                            },
                        )
                    }
                }
                consumerId.set(id)
                if (done.get()) karoo.removeConsumer(id)
                cont.invokeOnCancellation { karoo.removeConsumer(id) }
            }
        } ?: HttpResult.NetworkError("逾時")
    }
}

/** Karoo 服務連上時用它，否則（例如在一般 Android 手機上測試）直接用 OkHttp。 */
class KarooFirstTransport(
    private val karoo: KarooSystemService,
    private val karooTransport: HttpTransport,
    private val fallback: HttpTransport,
) : HttpTransport {
    override suspend fun execute(request: HttpRequest): HttpResult =
        if (karoo.connected) karooTransport.execute(request) else fallback.execute(request)
}
