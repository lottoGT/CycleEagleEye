package com.cgel.karoo.core

import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** 聊天欄位當下的顯示狀態（明確區分「真的沒有訊息」與「連不上伺服器」）。 */
sealed class ChatViewState {
    /** 非進行中狀態（未配對、活動已結束、已完成約騎、需重新配對、或尚未開始記錄）。 */
    data class Inactive(val message: String) : ChatViewState()

    /** 正在初次連線（尚未成功取得過資料，也尚未發生連線失敗）。 */
    data object Connecting : ChatViewState()

    /** 已成功連線，且伺服器上確實沒有任何聊天訊息。 */
    data object Empty : ChatViewState()

    /** 連不上伺服器，且過去沒有收過任何聊天訊息。 */
    data class OfflineEmpty(val message: String) : ChatViewState()

    /**
     * 有聊天訊息可顯示；若目前處於離線狀態，[offlineBanner] 為「離線中．上次更新 HH:MM」，
     * 恢復連線後自動變回 null。
     */
    data class Messages(
        val items: List<DashChatItem>,
        val offlineBanner: String?,
    ) : ChatViewState()
}

/**
 * 聊天欄位網路與顯示狀態的純函式判斷：
 * - 連不上伺服器（dash 輪詢失敗或遙測上傳離線）時，絕不可回傳 [ChatViewState.Empty]（「尚無聊天訊息」）；
 * - 過去沒有訊息時回傳 [ChatViewState.OfflineEmpty]；
 * - 過去有收過訊息時保留舊訊息，並在頂部顯示「離線中．上次更新 HH:MM」；
 * - 恢復連線後離線條自動消失。
 */
object ChatStatus {
    const val OFFLINE_EMPTY_MESSAGE =
        "目前無法連線，請確認手機的 Hammerhead App 連線（騎乘中 Karoo 會關閉 Wi-Fi）"
    const val EMPTY_MESSAGE = "尚無聊天訊息"
    const val CONNECTING_MESSAGE = "連線中…"
    const val DEFAULT_FAILURE_THRESHOLD = 1

    fun formatOfflineBanner(
        lastUpdatedAtMs: Long,
        formatTimeHm: (Long) -> String = ::defaultFormatHm,
    ): String = "離線中．上次更新 ${formatTimeHm(lastUpdatedAtMs)}"

    fun resolve(
        sessionState: SessionState,
        chatHistory: List<DashChatItem>,
        hasSyncedOnce: Boolean,
        lastSyncedAtMs: Long?,
        consecutiveFailures: Int,
        failureThreshold: Int = DEFAULT_FAILURE_THRESHOLD,
        formatTimeHm: (Long) -> String = ::defaultFormatHm,
    ): ChatViewState = when (sessionState) {
        SessionState.Unpaired -> ChatViewState.Inactive("未配對")
        is SessionState.Ended -> ChatViewState.Inactive("活動已結束")
        is SessionState.Finished -> ChatViewState.Inactive("已完成約騎")
        is SessionState.Rejected -> ChatViewState.Inactive("需重新配對")
        is SessionState.Waiting -> {
            if (chatHistory.isNotEmpty()) {
                ChatViewState.Messages(chatHistory, offlineBanner = null)
            } else {
                val msg = when (sessionState.reason) {
                    WaitReason.NOT_RECORDING -> "開始記錄騎乘後載入聊天"
                    WaitReason.BEFORE_WINDOW -> "活動開始前 30 分鐘載入聊天"
                    WaitReason.NOT_LIVE -> "活動尚未開放"
                }
                ChatViewState.Inactive(msg)
            }
        }
        is SessionState.Uploading -> {
            val threshold = failureThreshold.coerceAtLeast(1)
            val telemetryIndicatesOffline = sessionState.offline && (
                lastSyncedAtMs == null ||
                    sessionState.offlineSince == null ||
                    sessionState.offlineSince >= lastSyncedAtMs
                )
            val isOffline = consecutiveFailures >= threshold || telemetryIndicatesOffline

            if (isOffline) {
                if (chatHistory.isNotEmpty()) {
                    val updatedAt = lastSyncedAtMs ?: chatHistory.maxOf { it.receivedAt }
                    ChatViewState.Messages(
                        items = chatHistory,
                        offlineBanner = formatOfflineBanner(updatedAt, formatTimeHm),
                    )
                } else {
                    ChatViewState.OfflineEmpty(OFFLINE_EMPTY_MESSAGE)
                }
            } else {
                when {
                    chatHistory.isNotEmpty() -> ChatViewState.Messages(chatHistory, offlineBanner = null)
                    hasSyncedOnce -> ChatViewState.Empty
                    else -> ChatViewState.Connecting
                }
            }
        }
    }

    private fun defaultFormatHm(epochMs: Long): String =
        SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date(epochMs))
}
