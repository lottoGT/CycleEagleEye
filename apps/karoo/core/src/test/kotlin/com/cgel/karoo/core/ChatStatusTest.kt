package com.cgel.karoo.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull

class ChatStatusTest {
    private val pairing = Pairing(
        serverUrl = Fixtures.URL,
        eventId = "ev1",
        riderToken = Fixtures.TOKEN,
        rider = Fixtures.rider(),
        event = Fixtures.event(1_763_190_000_000L),
    )

    private fun uploading(
        offline: Boolean = false,
        offlineSince: Long? = null,
    ) = SessionState.Uploading(
        pairing = pairing,
        pending = if (offline) 2 else 0,
        offline = offline,
        lastAcceptedAt = if (offline) null else 1_763_190_000_000L,
        dropped = 0L,
        offlineSince = offlineSince,
    )

    private fun chatItem(id: String, text: String, at: Long): DashChatItem = DashChatItem(
        message = DashChatMessage(id, at, "rider", "阿明", text, null),
        receivedAt = at,
        highlightUntil = 0L,
    )

    @Test
    fun distinguishesTrulyEmptyFromConnectingAndOffline() {
        val online = uploading(offline = false)

        // 還沒成功同步過且還沒失敗：顯示連線中，不可誤導成「尚無聊天訊息」
        assertEquals(
            ChatViewState.Connecting,
            ChatStatus.resolve(
                sessionState = online,
                chatHistory = emptyList(),
                hasSyncedOnce = false,
                lastSyncedAtMs = null,
                consecutiveFailures = 0,
            ),
        )

        // 成功同步過且真的沒有訊息：才顯示 Empty（「尚無聊天訊息」）
        assertEquals(
            ChatViewState.Empty,
            ChatStatus.resolve(
                sessionState = online,
                chatHistory = emptyList(),
                hasSyncedOnce = true,
                lastSyncedAtMs = 1_763_190_000_000L,
                consecutiveFailures = 0,
            ),
        )

        // dash 輪詢失敗且沒收過訊息：顯示離線提示，絕不是 Empty
        val dashFail = assertIs<ChatViewState.OfflineEmpty>(
            ChatStatus.resolve(
                sessionState = online,
                chatHistory = emptyList(),
                hasSyncedOnce = false,
                lastSyncedAtMs = null,
                consecutiveFailures = 1,
            ),
        )
        assertEquals(ChatStatus.OFFLINE_EMPTY_MESSAGE, dashFail.message)

        // 遙測上傳離線（騎乘中 Karoo 關閉 Wi-Fi）且沒收過訊息：立即顯示離線提示
        val telemetryFail = assertIs<ChatViewState.OfflineEmpty>(
            ChatStatus.resolve(
                sessionState = uploading(offline = true, offlineSince = 1_763_190_005_000L),
                chatHistory = emptyList(),
                hasSyncedOnce = false,
                lastSyncedAtMs = null,
                consecutiveFailures = 0,
            ),
        )
        assertEquals(ChatStatus.OFFLINE_EMPTY_MESSAGE, telemetryFail.message)
    }

    @Test
    fun keepsPreviousMessagesWithOfflineBannerAndClearsOnRecovery() {
        val t0 = 1_763_190_000_000L
        val items = listOf(chatItem("m1", "前面 7-11 補給", t0))
        val fmt: (Long) -> String = { ts -> if (ts == t0) "08:30" else "08:45" }

        // 曾成功同步並收到訊息，後來 dash 輪詢失敗：保留舊訊息 + 頂部離線條
        val offlineState = assertIs<ChatViewState.Messages>(
            ChatStatus.resolve(
                sessionState = uploading(offline = false),
                chatHistory = items,
                hasSyncedOnce = true,
                lastSyncedAtMs = t0,
                consecutiveFailures = 1,
                formatTimeHm = fmt,
            ),
        )
        assertEquals(items, offlineState.items)
        assertEquals("離線中．上次更新 08:30", offlineState.offlineBanner)

        // 遙測比上次 dash 成功還晚斷線：也立即出現頂部離線條
        val telemetryDropped = assertIs<ChatViewState.Messages>(
            ChatStatus.resolve(
                sessionState = uploading(offline = true, offlineSince = t0 + 5_000L),
                chatHistory = items,
                hasSyncedOnce = true,
                lastSyncedAtMs = t0,
                consecutiveFailures = 0,
                formatTimeHm = fmt,
            ),
        )
        assertEquals("離線中．上次更新 08:30", telemetryDropped.offlineBanner)

        // 恢復連線：dash 重新成功（時間晚於 telemetry offlineSince），離線條自動消失
        val recovered = assertIs<ChatViewState.Messages>(
            ChatStatus.resolve(
                sessionState = uploading(offline = true, offlineSince = t0 + 5_000L),
                chatHistory = items,
                hasSyncedOnce = true,
                lastSyncedAtMs = t0 + 15_000L,
                consecutiveFailures = 0,
                formatTimeHm = fmt,
            ),
        )
        assertEquals(items, recovered.items)
        assertNull(recovered.offlineBanner)
    }

    @Test
    fun respectsFailureThresholdAndNonUploadingSessionStates() {
        val t0 = 1_763_190_000_000L
        val online = uploading(offline = false)

        // 若設定連續失敗門檻為 2，單次失敗尚未進離線，第 2 次進離線
        assertEquals(
            ChatViewState.Empty,
            ChatStatus.resolve(
                sessionState = online,
                chatHistory = emptyList(),
                hasSyncedOnce = true,
                lastSyncedAtMs = t0,
                consecutiveFailures = 1,
                failureThreshold = 2,
            ),
        )
        assertIs<ChatViewState.OfflineEmpty>(
            ChatStatus.resolve(
                sessionState = online,
                chatHistory = emptyList(),
                hasSyncedOnce = true,
                lastSyncedAtMs = t0,
                consecutiveFailures = 2,
                failureThreshold = 2,
            ),
        )

        // 非上傳中狀態各自回傳明確文字
        assertEquals(
            ChatViewState.Inactive("未配對"),
            ChatStatus.resolve(SessionState.Unpaired, emptyList(), false, null, 0),
        )
        assertEquals(
            ChatViewState.Inactive("活動已結束"),
            ChatStatus.resolve(SessionState.Ended(pairing, EndReason.SERVER), emptyList(), false, null, 0),
        )
        assertEquals(
            ChatViewState.Inactive("已完成約騎"),
            ChatStatus.resolve(SessionState.Finished(pairing), emptyList(), false, null, 0),
        )
        assertEquals(
            ChatViewState.Inactive("需重新配對"),
            ChatStatus.resolve(SessionState.Rejected(pairing, "401"), emptyList(), false, null, 0),
        )
        assertEquals(
            ChatViewState.Inactive("開始記錄騎乘後載入聊天"),
            ChatStatus.resolve(SessionState.Waiting(pairing, WaitReason.NOT_RECORDING, 0), emptyList(), false, null, 0),
        )
    }

    @Test
    fun dashAlertBannerReflectsDashOfflineEvenWhenTelemetryHasNoPendingSamples() {
        val t0 = 1_763_190_000_000L
        val onlineNoUploadYet = SessionState.Uploading(
            pairing = pairing,
            pending = 0,
            offline = false,
            lastAcceptedAt = null,
            dropped = 0L,
        )
        assertNull(DashStatusBar.alertBanner(onlineNoUploadYet, t0, dashOffline = false))
        val alert = DashStatusBar.alertBanner(onlineNoUploadYet, t0, dashOffline = true)
        assertEquals(StatusAlert("離線中・無法連線伺服器", StatusTone.WARN), alert)
    }
}
