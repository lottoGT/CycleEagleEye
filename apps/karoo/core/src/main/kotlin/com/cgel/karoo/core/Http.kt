package com.cgel.karoo.core

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.util.concurrent.TimeUnit

data class HttpRequest(
    val method: String,
    val url: String,
    val headers: Map<String, String> = emptyMap(),
    val body: ByteArray? = null,
)

sealed class HttpResult {
    /** 伺服器有回應（任何狀態碼）。 */
    data class Response(val status: Int, val body: ByteArray?) : HttpResult() {
        val text: String get() = body?.toString(Charsets.UTF_8) ?: ""
    }

    /** 沒有拿到回應：斷網、DNS、逾時、TLS 失敗。 */
    data class NetworkError(val message: String) : HttpResult()
}

/**
 * 傳輸層。車錶上用 Karoo 的 MakeHttpRequest（可走 Wi-Fi 或藍牙接手機 App），
 * 測試與 Karoo 服務沒連上時用 OkHttp。
 */
fun interface HttpTransport {
    suspend fun execute(request: HttpRequest): HttpResult
}

class OkHttpTransport(
    private val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS)
        .writeTimeout(15, TimeUnit.SECONDS)
        .build(),
) : HttpTransport {
    override suspend fun execute(request: HttpRequest): HttpResult = withContext(Dispatchers.IO) {
        val body = request.body?.toRequestBody(
            (request.headers["Content-Type"] ?: "application/json").toMediaType(),
        )
        val built = try {
            Request.Builder().url(request.url).method(request.method, body).apply {
                request.headers.forEach { (k, v) -> header(k, v) }
            }.build()
        } catch (e: IllegalArgumentException) {
            return@withContext HttpResult.NetworkError("invalid request: ${e.message}")
        }
        try {
            client.newCall(built).execute().use { resp ->
                HttpResult.Response(resp.code, resp.body?.bytes())
            }
        } catch (e: IOException) {
            HttpResult.NetworkError(e.message ?: e.javaClass.simpleName)
        }
    }
}
