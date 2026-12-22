package com.cgel.karoo.core

import kotlin.math.pow
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class DashCalcTest {
    @Test
    fun rollingPower3sAveragesWindowAndReturnsNullWhenMissingOrStale() {
        val r = RollingPower3s()
        assertNull(r.average(1_000), "沒有功率計必須是 null")

        r.add(100.0, 1_000)
        assertEquals(100.0, r.average(1_000)!!, 1e-6)
        r.add(200.0, 2_000)
        assertEquals(150.0, r.average(2_000)!!, 1e-6)
        r.add(300.0, 3_000)
        assertEquals(200.0, r.average(3_000)!!, 1e-6)

        // 第 4 秒加入 400：第 1 秒（距今 3000ms）被移除，剩 200, 300, 400 -> 300
        r.add(400.0, 4_000)
        assertEquals(300.0, r.average(4_000)!!, 1e-6)

        // 0W 滑行（有功率計）仍是有效值 0.0
        r.clear()
        assertNull(r.average(5_000))
        r.add(0.0, 5_000)
        assertEquals(0.0, r.average(5_000)!!, 1e-6)

        // 超過 3 秒沒有新讀數 -> null
        assertNull(r.average(8_000))
    }

    @Test
    fun lapNpMatchesCogganFormulaAndResetsOnLap() {
        val np = LapNpCalculator()
        assertNull(np.currentNp())

        // 未滿 30 秒回傳 null
        repeat(29) { np.addSample(200.0) }
        assertNull(np.currentNp())

        // 第 30 秒：恆定 200W -> NP = 200W
        np.addSample(200.0)
        assertEquals(200.0, np.currentNp()!!, 1e-6)

        // 重設單圈後：30 秒 100W + 30 秒 300W，NP 應明顯高於算術平均 200W 並等於精確值
        np.resetLap()
        assertNull(np.currentNp())
        repeat(30) { np.addSample(100.0) }
        repeat(30) { np.addSample(300.0) }
        val expected = ((0..30).sumOf { k ->
            val avg30 = 100.0 + k * (200.0 / 30.0)
            avg30.pow(4)
        } / 31.0).pow(0.25)
        val actual = assertNotNull(np.currentNp())
        assertTrue(actual > 200.0, "變動功率的 NP 應高於平均功率")
        assertEquals(expected, actual, 1e-6)

        // 再按 Lap：前圈資料不影響新圈
        np.resetLap()
        assertNull(np.currentNp())
        repeat(30) { np.addSample(250.0) }
        assertEquals(250.0, np.currentNp()!!, 1e-6)
    }

    @Test
    fun lapNpTimeBucketedDeduplicatesSameSecond() {
        val np = LapNpCalculator()
        // 同一秒內餵 50 筆不應被當成 50 秒
        for (ms in 0L until 900L step 20L) {
            np.addSample(200.0, 10_000L + ms)
        }
        assertNull(np.currentNp())

        // 接下來 29 個不同的秒
        for (s in 1..29) {
            np.addSample(200.0, 10_000L + s * 1_000L)
        }
        assertEquals(200.0, np.currentNp()!!, 1e-6)
    }

    @Test
    fun powerZoneBoundariesChipLabelsRangesAndPiecewiseFraction() {
        val ftp = 200.0
        assertNull(PowerZone.of(null, ftp))
        assertNull(PowerZone.of(200.0, 0.0))
        assertNull(PowerZone.of(-5.0, ftp))

        assertEquals(PowerZone.Z1, PowerZone.of(0.0, ftp))
        assertEquals(PowerZone.Z1, PowerZone.of(109.9, ftp))
        assertEquals(PowerZone.Z2, PowerZone.of(110.0, ftp)) // 55%
        assertEquals(PowerZone.Z2, PowerZone.of(149.9, ftp))
        assertEquals(PowerZone.Z3, PowerZone.of(150.0, ftp)) // 75%
        assertEquals(PowerZone.Z3, PowerZone.of(179.9, ftp))
        assertEquals(PowerZone.Z4, PowerZone.of(180.0, ftp)) // 90%
        assertEquals(PowerZone.Z4, PowerZone.of(209.9, ftp))
        assertEquals(PowerZone.Z5, PowerZone.of(210.0, ftp)) // 105%
        assertEquals(PowerZone.Z5, PowerZone.of(239.9, ftp))
        assertEquals(PowerZone.Z6, PowerZone.of(240.0, ftp)) // 120%
        assertEquals(PowerZone.Z6, PowerZone.of(299.9, ftp))
        assertEquals(PowerZone.Z7, PowerZone.of(300.0, ftp)) // 150%
        assertEquals(PowerZone.Z7, PowerZone.of(500.0, ftp))

        // 標籤與上下限（對齊設計稿 FTP = 250 W）
        assertEquals("Z1 恢復", PowerZone.Z1.chipLabel)
        assertEquals("Z4 閾值", PowerZone.Z4.chipLabel)
        assertEquals("Z5 VO2", PowerZone.Z5.chipLabel)
        assertEquals("Z6 無氧", PowerZone.Z6.chipLabel)
        assertEquals("Z7 衝刺", PowerZone.Z7.chipLabel)
        assertEquals(listOf(138, 188, 225, 263, 300, 375), PowerZone.boundaryWatts(250.0))
        assertNull(PowerZone.boundaryWatts(null))
        assertNull(PowerZone.boundaryWatts(0.0))
        assertEquals("0\u2013138 W", PowerZone.Z1.rangeText(250.0))
        assertEquals("225\u2013263 W", PowerZone.Z4.rangeText(250.0))
        assertEquals("300\u2013375 W", PowerZone.Z6.rangeText(250.0))
        assertEquals("375 W 以上", PowerZone.Z7.rangeText(250.0))
        assertEquals("225–263", PowerZone.Z4.rangeText(250.0, compact = true))
        assertEquals("375+", PowerZone.Z7.rangeText(250.0, compact = true))
        assertNull(PowerZone.Z4.rangeText(null, compact = true))
        assertNull(PowerZone.Z4.rangeText(null))
        assertNull(PowerZone.Z4.rangeText(0.0))

        // 分段線性 Y 軸：每個區間等高（各佔 1/7），無 FTP 或無功率回傳 null
        assertNull(PowerZone.piecewiseFraction(null, ftp))
        assertNull(PowerZone.piecewiseFraction(200.0, null))
        assertNull(PowerZone.piecewiseFraction(200.0, 0.0))
        assertNull(PowerZone.piecewiseFraction(-5.0, ftp))

        assertEquals(0.0 / 7.0, PowerZone.piecewiseFraction(0.0, ftp)!!, 1e-6)
        assertEquals(1.0 / 7.0, PowerZone.piecewiseFraction(110.0, ftp)!!, 1e-6) // 55%
        assertEquals(2.0 / 7.0, PowerZone.piecewiseFraction(150.0, ftp)!!, 1e-6) // 75%
        assertEquals(3.0 / 7.0, PowerZone.piecewiseFraction(180.0, ftp)!!, 1e-6) // 90%
        assertEquals(4.0 / 7.0, PowerZone.piecewiseFraction(210.0, ftp)!!, 1e-6) // 105%
        assertEquals(5.0 / 7.0, PowerZone.piecewiseFraction(240.0, ftp)!!, 1e-6) // 120%
        assertEquals(6.0 / 7.0, PowerZone.piecewiseFraction(300.0, ftp)!!, 1e-6) // 150%
        assertEquals(7.0 / 7.0, PowerZone.piecewiseFraction(400.0, ftp)!!, 1e-6) // 200%
        assertEquals(1.0, PowerZone.piecewiseFraction(600.0, ftp)!!, 1e-6)       // >200% 夾住

        // 區內線性內插（Z2 65% 在 Z2 中點 1.5/7；Z4 100% 在 (3 + 2/3)/7）
        assertEquals(1.5 / 7.0, PowerZone.piecewiseFraction(130.0, ftp)!!, 1e-6)
        assertEquals((3.0 + 2.0 / 3.0) / 7.0, PowerZone.piecewiseFraction(200.0, ftp)!!, 1e-6)
    }

    @Test
    fun powerTraceBufferKeeps90SecondsAndLeavesMissingSecondsNull() {
        val buf = PowerTraceBuffer(capacitySeconds = 90)
        val empty = buf.snapshot(100_000L)
        assertEquals(90, empty.size)
        assertTrue(empty.all { it == null }, "尚未收到資料時全部應為 null")

        // 寫入第 10、11、13 秒（刻意跳過第 12 秒），第 11 秒給 0W（滑行），第 13 秒給兩筆取平均
        buf.add(200.0, 10_200L)
        buf.add(0.0, 11_100L)
        buf.add(240.0, 13_100L)
        buf.add(260.0, 13_600L)

        val snap = buf.snapshot(13_900L)
        assertEquals(90, snap.size)
        assertEquals(200.0, snap[86]!!, 1e-6) // sec 10
        assertEquals(0.0, snap[87]!!, 1e-6)   // sec 11 (真實 0W 保留，不當成缺值)
        assertNull(snap[88], "缺值秒數必須保持 null，不可補 0 或內插")
        assertEquals(250.0, snap[89]!!, 1e-6) // sec 13 (240 + 260 平均)
        assertNull(snap[85])

        // 畫面早於感測器 200ms 更新（sec 14 剛開始，距最後一筆 400ms）：對齊最後一筆不閃爍
        val jitterSnap = buf.snapshot(14_000L)
        assertEquals(250.0, jitterSnap[89]!!, 1e-6)

        // 超過寬限期（距最後一筆 >= 1.5s）後，沒資料的新秒數必須顯示為 null
        val staleSnap = buf.snapshot(15_200L)
        assertNull(staleSnap[89])
        assertNull(staleSnap[88])
        assertEquals(250.0, staleSnap[87]!!, 1e-6)

        // 連續寫入 120 秒（環形覆寫）：只保留最新 90 秒（sec 100..189）
        buf.clear()
        for (s in 70L..189L) {
            buf.add(100.0 + s, s * 1_000L + 500L)
        }
        val wrapped = buf.snapshot(189_800L)
        assertEquals(90, wrapped.size)
        assertEquals(200.0, wrapped.first()!!, 1e-6) // sec 100
        assertEquals(289.0, wrapped.last()!!, 1e-6)  // sec 189
    }

    @Test
    fun relativeWindClassificationAndSpeedThreshold() {
        // 速度 < 3 km/h 不判斷
        assertNull(RelativeWind.compute(fromDeg = 0.0, headingDeg = 0.0, speedKph = 0.0, speedMps = 4.0))
        assertNull(RelativeWind.compute(fromDeg = 0.0, headingDeg = 0.0, speedKph = 2.99, speedMps = 4.0))
        assertNull(RelativeWind.compute(fromDeg = null, headingDeg = 0.0, speedKph = 30.0, speedMps = 4.0))
        assertNull(RelativeWind.compute(fromDeg = 0.0, headingDeg = null, speedKph = 30.0, speedMps = 4.0))

        // 正逆風（北風往北騎）
        val head = assertNotNull(RelativeWind.compute(fromDeg = 0.0, headingDeg = 0.0, speedKph = 3.0, speedMps = 4.2))
        assertEquals(WindKind.HEADWIND, head.kind)
        assertEquals(0.0, head.relativeFromDeg, 1e-6)
        assertEquals(180.0, head.blowToScreenDeg, 1e-6)

        // 跨 0°/360° 逆風：風從 350° 來、車往 10° 騎 -> 相對 -20°
        val wrapHead = assertNotNull(RelativeWind.compute(fromDeg = 350.0, headingDeg = 10.0, speedKph = 30.0, speedMps = 4.2))
        assertEquals(WindKind.HEADWIND, wrapHead.kind)
        assertEquals(-20.0, wrapHead.relativeFromDeg, 1e-6)
        assertEquals(160.0, wrapHead.blowToScreenDeg, 1e-6)

        // 正順風（南風往北騎）
        val tail = assertNotNull(RelativeWind.compute(fromDeg = 180.0, headingDeg = 0.0, speedKph = 35.0, speedMps = 3.0))
        assertEquals(WindKind.TAILWIND, tail.kind)
        assertEquals(180.0, tail.relativeFromDeg, 1e-6)
        assertEquals(0.0, tail.blowToScreenDeg, 1e-6)

        // 右側風（東風往北騎）-> 從右吹向左（270°）
        val rightCross = assertNotNull(RelativeWind.compute(fromDeg = 90.0, headingDeg = 0.0, speedKph = 30.0, speedMps = 5.0))
        assertEquals(WindKind.CROSSWIND, rightCross.kind)
        assertEquals(90.0, rightCross.relativeFromDeg, 1e-6)
        assertEquals(270.0, rightCross.blowToScreenDeg, 1e-6)

        // 左側風（西風往北騎）-> 從左吹向右（90°）
        val leftCross = assertNotNull(RelativeWind.compute(fromDeg = 270.0, headingDeg = 0.0, speedKph = 30.0, speedMps = 5.0))
        assertEquals(WindKind.CROSSWIND, leftCross.kind)
        assertEquals(-90.0, leftCross.relativeFromDeg, 1e-6)
        assertEquals(90.0, leftCross.blowToScreenDeg, 1e-6)

        // 邊界：±45° 逆風、±46° 側風、±134° 側風、±135° 順風
        assertEquals(WindKind.HEADWIND, RelativeWind.compute(45.0, 0.0, 20.0)!!.kind)
        assertEquals(WindKind.CROSSWIND, RelativeWind.compute(46.0, 0.0, 20.0)!!.kind)
        assertEquals(WindKind.CROSSWIND, RelativeWind.compute(134.0, 0.0, 20.0)!!.kind)
        assertEquals(WindKind.TAILWIND, RelativeWind.compute(135.0, 0.0, 20.0)!!.kind)
    }

    @Test
    fun formatsGapWindSpeedAndGrade() {
        assertEquals("—", DashFormat.gapText(null))
        assertEquals("距第1名 1.2 km", DashFormat.gapText(DashGap("leader", 1200.0, "阿明")))
        assertEquals("領先第2名 300 m", DashFormat.gapText(DashGap("second", 300.0, "小華")))

        val rw = RelativeWind.compute(fromDeg = 0.0, headingDeg = 0.0, speedKph = 32.0, speedMps = 4.2)
        assertEquals("逆 4.2", DashFormat.windCompactText(rw))
        assertEquals("—", DashFormat.windCompactText(null))

        assertEquals("32.4", DashFormat.speedKphOrDash(9.0))
        assertEquals("--", DashFormat.speedKphOrDash(null))
        assertEquals("1.2%", DashFormat.gradeOrDash(1.2))
        assertEquals("-3.5%", DashFormat.gradeOrDash(-3.5))
        assertEquals("--", DashFormat.gradeOrDash(null))
    }

    @Test
    fun combinedDashLayoutSwitchesByHeightAndWidth() {
        // 全頁：資料頁 1 欄 (480×800 / 478×730 / 478×642)、邊界 260×520
        assertEquals(CombinedDashLayout.TALL, CombinedDashLayout.select(480, 800))
        assertEquals(CombinedDashLayout.TALL, CombinedDashLayout.select(478, 730))
        assertEquals(CombinedDashLayout.TALL, CombinedDashLayout.select(478, 642))
        assertEquals(CombinedDashLayout.TALL, CombinedDashLayout.select(260, 520))

        // 只有地圖欄位的高度範圍採用 1/4 版
        assertEquals(CombinedDashLayout.COMPACT_HALF, CombinedDashLayout.select(474, 149))
        assertEquals(CombinedDashLayout.MAP_QUARTER, CombinedDashLayout.select(474, 150))
        assertEquals(CombinedDashLayout.MAP_QUARTER, CombinedDashLayout.select(474, 191))
        assertEquals(CombinedDashLayout.MAP_QUARTER, CombinedDashLayout.select(474, 260))
        assertEquals(CombinedDashLayout.COMPACT_HALF, CombinedDashLayout.select(474, 261))
        assertEquals(CombinedDashLayout.SINGLE_LINE, CombinedDashLayout.select(259, 191))

        // 半頁與其他尺寸維持原版
        assertEquals(CombinedDashLayout.COMPACT_HALF, CombinedDashLayout.select(480, 400))
        assertEquals(CombinedDashLayout.COMPACT_HALF, CombinedDashLayout.select(478, 519))
        assertEquals(CombinedDashLayout.COMPACT_HALF, CombinedDashLayout.select(478, 360))
        assertEquals(CombinedDashLayout.COMPACT_HALF, CombinedDashLayout.select(478, 380))
        assertEquals(CombinedDashLayout.COMPACT_HALF, CombinedDashLayout.select(478, 405))
        assertEquals(CombinedDashLayout.COMPACT_HALF, CombinedDashLayout.select(260, 120))

        // 極矮或窄格：單行模式
        assertEquals(CombinedDashLayout.SINGLE_LINE, CombinedDashLayout.select(478, 119))
        assertEquals(CombinedDashLayout.SINGLE_LINE, CombinedDashLayout.select(478, 85))
        assertEquals(CombinedDashLayout.SINGLE_LINE, CombinedDashLayout.select(236, 125))
        assertEquals(CombinedDashLayout.SINGLE_LINE, CombinedDashLayout.select(259, 600))
    }

    @Test
    fun statusBarAlternatesEvery5SecondsBetweenUploadAndRideTime() {
        val now0 = 1_000_000L // 1000s -> floorDiv(5000) = 200 (偶數：上傳狀態)
        val pairing = Pairing(
            serverUrl = Fixtures.URL,
            eventId = "ev1",
            riderToken = Fixtures.TOKEN,
            rider = Fixtures.rider(),
            event = Fixtures.event(now0),
        )
        val uploading = SessionState.Uploading(
            pairing = pairing,
            pending = 0,
            offline = false,
            lastAcceptedAt = now0 - 5_000L,
            dropped = 0,
        )

        // t = 0..4.999s：顯示上傳狀態
        val s0 = DashStatusBar.leftSegment(uploading, elapsedTimeMs = 5_025_000L, nowMs = now0, compact = false)
        assertFalse(s0.showingRideTime)
        assertTrue(s0.showDot)
        assertEquals(StatusTone.OK, s0.tone)
        assertEquals("已上傳 5 秒前", s0.text)

        val s4 = DashStatusBar.leftSegment(uploading, elapsedTimeMs = 5_025_000L, nowMs = now0 + 4_999L, compact = true)
        assertFalse(s4.showingRideTime)
        assertEquals("9秒前", s4.text)

        // t = 5..9.999s：切換顯示騎乘時間
        val s5 = DashStatusBar.leftSegment(uploading, elapsedTimeMs = 5_025_000L, nowMs = now0 + 5_000L, compact = false)
        assertTrue(s5.showingRideTime)
        assertFalse(s5.showDot)
        assertEquals("1:23:45", s5.text)

        val s9 = DashStatusBar.leftSegment(uploading, elapsedTimeMs = null, nowMs = now0 + 9_999L, compact = true)
        assertTrue(s9.showingRideTime)
        assertEquals("--:--", s9.text)

        // t = 10s：切回上傳狀態
        val s10 = DashStatusBar.leftSegment(uploading, elapsedTimeMs = 5_025_000L, nowMs = now0 + 10_000L, compact = false)
        assertFalse(s10.showingRideTime)
        assertEquals("已上傳 15 秒前", s10.text)

        // 其他狀態
        val offline = uploading.copy(offline = true)
        assertEquals("離線暫存", DashStatusBar.leftSegment(offline, 0L, now0, compact = false).text)
        assertEquals("離線", DashStatusBar.leftSegment(offline, 0L, now0, compact = true).text)
        assertEquals("未配對", DashStatusBar.leftSegment(SessionState.Unpaired, null, now0).text)
        assertEquals("待開始", DashStatusBar.leftSegment(SessionState.Waiting(pairing, WaitReason.NOT_RECORDING, 0), null, now0).text)
        assertEquals("已結束", DashStatusBar.leftSegment(SessionState.Ended(pairing, EndReason.SERVER), null, now0).text)
        assertEquals("重配對", DashStatusBar.leftSegment(SessionState.Rejected(pairing, "401"), null, now0).text)

        // 矮格狀態列合併心率／踏頻（無感測器顯示 --）
        assertEquals(
            listOf("5秒前 · 152♥ · 88rpm", "5秒前 · 152♥", "5秒前"),
            DashStatusBar.compactLeftCandidates("5秒前", hrBpm = 152, cadenceRpm = 88),
        )
        assertEquals(
            listOf("1:23:45 · --♥ · --rpm", "1:23:45 · --♥", "1:23:45"),
            DashStatusBar.compactLeftCandidates("1:23:45", hrBpm = null, cadenceRpm = null),
        )
    }

    @Test
    fun formatsCombinedMetricsAndSingleLineWithMissingPowerAsDashes() {
        val rw = RelativeWind.compute(fromDeg = 0.0, headingDeg = 0.0, speedKph = 32.4, speedMps = 4.2)
        assertEquals("245W 32.4 1.2% 逆4.2", DashFormat.combinedSingleLine(245.0, 9.0, 1.2, rw))
        assertEquals("--W 32.4 1.2% 逆4.2", DashFormat.combinedSingleLine(null, 9.0, 1.2, rw))
        assertEquals("--W -- --% --", DashFormat.combinedSingleLine(null, null, null, null))

        // 無功率計顯示 "--"，不可顯示 0；有功率計且實際讀數為 0 時才顯示 "0"
        assertEquals("--", DashFormat.power3sText(null))
        assertEquals("0", DashFormat.power3sText(0.0))
        assertEquals("245", DashFormat.power3sText(245.4))
        assertEquals("單圈NP --", DashFormat.lapNpText(null))
        assertEquals("單圈NP 231", DashFormat.lapNpText(231.2))
        assertEquals("Z4 · 單圈NP 231", DashFormat.powerZoneAndNpText(PowerZone.Z4, 231.0))
        assertEquals("單圈NP --", DashFormat.powerZoneAndNpText(null, null))

        // 心率、踏頻、距離、騎乘時間、緊湊差距
        assertEquals("152", DashFormat.heartRateText(152))
        assertEquals("--", DashFormat.heartRateText(null))
        assertEquals("--", DashFormat.heartRateText(10))
        assertEquals("88", DashFormat.cadenceText(88))
        assertEquals("--", DashFormat.cadenceText(null))
        assertEquals("42.15", DashFormat.distanceKmText(42_150.0))
        assertEquals("123.5", DashFormat.distanceKmText(123_480.0))
        assertEquals("--", DashFormat.distanceKmText(null))
        assertEquals("0:00:00", DashFormat.rideTimeText(0L))
        assertEquals("1:23:45", DashFormat.rideTimeText(5_025_000L))
        assertEquals("--:--", DashFormat.rideTimeText(null))
        assertEquals("距第1名 1.2 km", DashFormat.gapOrDash(DashGap("leader", 1200.0, "阿明")))
        assertEquals("領先第2名 300 m", DashFormat.gapOrDash(DashGap("second", 300.0, "小華")))
        assertEquals("--", DashFormat.gapOrDash(null))
        assertEquals("第1 -1.2km", DashFormat.gapCompactText(DashGap("leader", 1200.0, "阿明")))
        assertEquals("領先 +300m", DashFormat.gapCompactText(DashGap("second", 300.0, "小華")))
        assertEquals("--", DashFormat.gapCompactText(null))
    }

    @Test
    fun powerStreamTrackerDistinguishesMissingSensorFromZeroWatts() {
        val tracker = PowerStreamTracker()

        // 初始 Idle：沒有功率計 -> null -> "--"，不可顯示 0
        assertFalse(tracker.isSensorStreaming)
        assertNull(tracker.power3s(1_000L))
        assertNull(tracker.lapNp())
        assertEquals("--", DashFormat.power3sText(tracker.power3s(1_000L)))
        assertEquals("單圈NP --", DashFormat.lapNpText(tracker.lapNp()))

        // NotAvailable / Searching 即使帶 0.0 也絕不採納
        tracker.onStreamState(PowerStreamStatus.NOT_AVAILABLE, 0.0, 2_000L, isRecording = true)
        assertFalse(tracker.isSensorStreaming)
        assertNull(tracker.power3s(2_000L))
        assertEquals("--", DashFormat.power3sText(tracker.power3s(2_000L)))

        tracker.onStreamState(PowerStreamStatus.SEARCHING, 0.0, 3_000L, isRecording = true)
        assertFalse(tracker.isSensorStreaming)
        assertNull(tracker.power3s(3_000L))
        assertEquals("--", DashFormat.power3sText(tracker.power3s(3_000L)))

        // 有功率計連線（Streaming）且真實讀數為 0 W（滑行或靜止）：應顯示 0
        tracker.onStreamState(PowerStreamStatus.STREAMING, 0.0, 4_000L, isRecording = true)
        assertTrue(tracker.isSensorStreaming)
        assertEquals(0.0, tracker.power3s(4_000L)!!, 1e-6)
        assertEquals("0", DashFormat.power3sText(tracker.power3s(4_000L)))

        // 持續串流滿 30 秒後算出單圈 NP，同時 90 秒走勢保留這 30 秒
        for (sec in 1..30) {
            tracker.onStreamState(PowerStreamStatus.STREAMING, 220.0, 4_000L + sec * 1_000L, isRecording = true)
        }
        assertEquals(220.0, tracker.power3s(34_000L)!!, 1e-6)
        assertNotNull(tracker.lapNp())
        val traceConnected = tracker.powerTrace(34_000L)
        assertEquals(90, traceConnected.size)
        assertEquals(220.0, traceConnected.last()!!, 1e-6)
        assertEquals(0.0, traceConnected[59]!!, 1e-6)
        assertNull(traceConnected[58])

        // 感測器變成 NotAvailable（拔除／無感測器）後立即回到 "--" 與空走勢
        tracker.onStreamState(PowerStreamStatus.NOT_AVAILABLE, null, 35_000L, isRecording = true)
        assertFalse(tracker.isSensorStreaming)
        assertNull(tracker.power3s(35_000L))
        assertNull(tracker.lapNp())
        assertTrue(tracker.powerTrace(35_000L).all { it == null })
        assertEquals("--", DashFormat.power3sText(tracker.power3s(35_000L)))
        assertEquals("單圈NP --", DashFormat.lapNpText(tracker.lapNp()))
    }

    @Test
    fun formatsLapNpShortLabelAndStatusCenterDistance() {
        assertEquals("單圈NP 231", DashFormat.lapNpText(231.0, shortLabel = false))
        assertEquals("Lap NP 231", DashFormat.lapNpText(231.0, shortLabel = true))
        assertEquals("單圈NP --", DashFormat.lapNpText(null, shortLabel = false))
        assertEquals("Lap NP --", DashFormat.lapNpText(null, shortLabel = true))
        assertEquals("Z4 · 單圈NP 231", DashFormat.powerZoneAndNpText(PowerZone.Z4, 231.0, shortLabel = false))
        assertEquals("Z4 · Lap NP 231", DashFormat.powerZoneAndNpText(PowerZone.Z4, 231.0, shortLabel = true))

        assertEquals("42.1 / 88.0 km", DashStatusBar.centerDistance(42_100.0, 88_000.0))
        assertEquals("-- / 88.0 km", DashStatusBar.centerDistance(null, 88_000.0))
        assertEquals("42.1 km", DashStatusBar.centerDistance(42_100.0, null))
        assertEquals("42.1 km", DashStatusBar.centerDistance(42_100.0, 0.0))
        assertEquals("-- km", DashStatusBar.centerDistance(null, null))
    }

    @Test
    fun formatsLapTimeDistanceGradeAndGapDisplay() {
        assertEquals("--", DashFormat.lapTimeText(null))
        assertEquals("--", DashFormat.lapTimeText(-1L))
        assertEquals("00:00", DashFormat.lapTimeText(0L))
        assertEquals("12:48", DashFormat.lapTimeText((12 * 60 + 48) * 1_000L))
        assertEquals("1:02:05", DashFormat.lapTimeText((3600 + 125) * 1_000L))

        assertEquals("42.7", DashFormat.distanceKm1Decimal(42_700.0))
        assertEquals("--", DashFormat.distanceKm1Decimal(null))
        assertEquals("6.5", DashFormat.gradeValueOrDash(6.5))
        assertEquals("-3.2", DashFormat.gradeValueOrDash(-3.2))
        assertEquals("0.0", DashFormat.gradeValueOrDash(-0.01))
        assertEquals("--", DashFormat.gradeValueOrDash(null))

        assertEquals(DashFormat.GapDisplay("距第 1 名", "1.2", "km"), DashFormat.gapDisplay(DashGap("leader", 1200.0, "阿明")))
        assertEquals(DashFormat.GapDisplay("領先第 2 名", "300", "m"), DashFormat.gapDisplay(DashGap("second", 300.0, "小華")))
        assertEquals(DashFormat.GapDisplay("距第 1 名", "--", ""), DashFormat.gapDisplay(null))
    }

    @Test
    fun statusAlertBannerShowsOnlyOnDisruption() {
        val now = 1_000_000L
        val pairing = Pairing(
            serverUrl = Fixtures.URL,
            eventId = "ev1",
            riderToken = Fixtures.TOKEN,
            rider = Fixtures.rider(),
            event = Fixtures.event(now),
        )
        val healthy = SessionState.Uploading(pairing, pending = 0, offline = false, lastAcceptedAt = now - 5_000L, dropped = 0)
        assertNull(DashStatusBar.alertBanner(healthy, now))
        assertNull(DashStatusBar.alertBanner(SessionState.Unpaired, now))
        assertNull(DashStatusBar.alertBanner(SessionState.Waiting(pairing, WaitReason.NOT_RECORDING, 0), now))

        val offline = healthy.copy(offline = true)
        assertEquals(StatusTone.WARN, DashStatusBar.alertBanner(offline, now)?.tone)

        val stale = healthy.copy(lastAcceptedAt = now - 45_000L)
        val staleAlert = assertNotNull(DashStatusBar.alertBanner(stale, now))
        assertEquals(StatusTone.WARN, staleAlert.tone)
        assertTrue(staleAlert.text.contains("45"))

        val rejected = SessionState.Rejected(pairing, "401")
        assertEquals(StatusTone.ERROR, DashStatusBar.alertBanner(rejected, now)?.tone)

        val ended = SessionState.Ended(pairing, EndReason.SERVER)
        assertEquals(StatusTone.WARN, DashStatusBar.alertBanner(ended, now)?.tone)
    }

    @Test
    fun chatRowStylingColorsBySenderAndHighlightsWithLeftStripe() {
        val riderSelf = DashChatMessage("c1", 1000L, "rider", "Luo", "左轉", "left")
        val riderOther = DashChatMessage("c2", 1000L, "rider", "阿明", "前面補給", null)
        val hostMsg = DashChatMessage("c3", 1000L, "host", "主辦人", "下坡濕滑", null)
        val spectatorMsg = DashChatMessage("c4", 1000L, "spectator", "小美", "衝啊！", null)
        val mechMsg = DashChatMessage("c5", 1000L, "rider", "大雄", "機械故障了", DashChatMessage.MECHANICAL_QUICK_ID)

        assertEquals(
            ChatRowStyle(ChatSenderBg.RIDER_BLUE, ChatLeftStripe.NEW_YELLOW, boldName = true, mechanicalText = false),
            ChatRowStyling.resolve(riderSelf, selfRiderName = "Luo", isHighlighted = true),
        )
        assertEquals(
            ChatRowStyle(ChatSenderBg.RIDER_BLUE, ChatLeftStripe.NONE, boldName = false, mechanicalText = false),
            ChatRowStyling.resolve(riderOther, selfRiderName = "Luo", isHighlighted = false),
        )
        assertEquals(
            ChatRowStyle(ChatSenderBg.HOST_ORANGE, ChatLeftStripe.NEW_YELLOW, boldName = false, mechanicalText = false),
            ChatRowStyling.resolve(hostMsg, selfRiderName = "Luo", isHighlighted = true),
        )
        assertEquals(
            ChatRowStyle(ChatSenderBg.SPECTATOR_WHITE, ChatLeftStripe.NONE, boldName = false, mechanicalText = false),
            ChatRowStyling.resolve(spectatorMsg, selfRiderName = "Luo", isHighlighted = false),
        )
        // 機械故障保留發話者底色，左側改紅色粗線（即使超過 30 秒仍維持紅線醒目）
        assertEquals(
            ChatRowStyle(ChatSenderBg.RIDER_BLUE, ChatLeftStripe.MECHANICAL_RED, boldName = false, mechanicalText = true),
            ChatRowStyling.resolve(mechMsg, selfRiderName = "Luo", isHighlighted = false),
        )
    }

    @Test
    fun heartRateZoneUsesKarooZonesThenMaxHrFallbackThenNull() {
        // 1. Karoo 設定檔有 5 區心率區間時優先採用
        val karooZones = listOf(
            HrZoneRange(0, 118),
            HrZoneRange(119, 138),
            HrZoneRange(139, 156),
            HrZoneRange(157, 174),
            HrZoneRange(175, 195),
        )
        assertEquals(HeartRateZone.Z1, HeartRateZone.of(95, karooZones, maxHr = 190))
        assertEquals(HeartRateZone.Z1, HeartRateZone.of(118, karooZones, maxHr = 190))
        assertEquals(HeartRateZone.Z2, HeartRateZone.of(119, karooZones, maxHr = 190))
        assertEquals(HeartRateZone.Z2, HeartRateZone.of(138, karooZones, maxHr = 190))
        assertEquals(HeartRateZone.Z3, HeartRateZone.of(139, karooZones, maxHr = 190))
        assertEquals(HeartRateZone.Z3, HeartRateZone.of(156, karooZones, maxHr = 190))
        assertEquals(HeartRateZone.Z4, HeartRateZone.of(157, karooZones, maxHr = 190))
        assertEquals(HeartRateZone.Z4, HeartRateZone.of(174, karooZones, maxHr = 190))
        assertEquals(HeartRateZone.Z5, HeartRateZone.of(175, karooZones, maxHr = 190))
        assertEquals(HeartRateZone.Z5, HeartRateZone.of(205, karooZones, maxHr = 190))

        // 低於第一區下限仍歸為 Z1；相鄰邊界重疊時歸入較高區間
        val customZones = listOf(
            HrZoneRange(100, 120),
            HrZoneRange(120, 140),
            HrZoneRange(140, 160),
            HrZoneRange(160, 180),
            HrZoneRange(180, 200),
        )
        assertEquals(HeartRateZone.Z1, HeartRateZone.of(85, customZones, maxHr = null))
        assertEquals(HeartRateZone.Z2, HeartRateZone.of(120, customZones, maxHr = null))
        assertEquals(HeartRateZone.Z5, HeartRateZone.of(180, customZones, maxHr = null))

        // 2. 沒有設定區間（或區間無效）時，用最大心率百分比估算 5 區（60/70/80/90%）
        val maxHr = 200
        assertEquals(HeartRateZone.Z1, HeartRateZone.of(119, emptyList(), maxHr)) // 59.5%
        assertEquals(HeartRateZone.Z2, HeartRateZone.of(120, emptyList(), maxHr)) // 60.0%
        assertEquals(HeartRateZone.Z2, HeartRateZone.of(139, emptyList(), maxHr)) // 69.5%
        assertEquals(HeartRateZone.Z3, HeartRateZone.of(140, emptyList(), maxHr)) // 70.0%
        assertEquals(HeartRateZone.Z3, HeartRateZone.of(159, emptyList(), maxHr)) // 79.5%
        assertEquals(HeartRateZone.Z4, HeartRateZone.of(160, emptyList(), maxHr)) // 80.0%
        assertEquals(HeartRateZone.Z4, HeartRateZone.of(179, emptyList(), maxHr)) // 89.5%
        assertEquals(HeartRateZone.Z5, HeartRateZone.of(180, emptyList(), maxHr)) // 90.0%
        assertEquals(HeartRateZone.Z5, HeartRateZone.of(205, emptyList(), maxHr)) // >100%

        // 無效的全零區間應退回最大心率估算
        val zeroZones = listOf(HrZoneRange(0, 0), HrZoneRange(0, 0))
        assertEquals(HeartRateZone.Z4, HeartRateZone.of(165, zeroZones, maxHr))

        // 3. 沒有區間也沒有最大心率（或沒有心率／超範圍）：回傳 null（不上色）
        assertNull(HeartRateZone.of(152, emptyList(), maxHr = null))
        assertNull(HeartRateZone.of(152, emptyList(), maxHr = 0))
        assertNull(HeartRateZone.of(null, karooZones, maxHr = 190))
        assertNull(HeartRateZone.of(10, karooZones, maxHr = 190))
        assertNull(HeartRateZone.of(260, karooZones, maxHr = 190))

        // 五個區間在白底與深色底皆各自有不同顏色
        assertEquals(5, HeartRateZone.entries.map { it.colorArgb(isDark = false) }.toSet().size)
        assertEquals(5, HeartRateZone.entries.map { it.colorArgb(isDark = true) }.toSet().size)
    }

    @Test
    fun splitDashLayoutSplitsHalfAndHalfOnTallSlotsAndFallsBackToChatOnlyWhenShortOrNarrow() {
        // 整頁 480×800：上下各半（398 + 4 + 398 = 800），上半走 COMPACT_HALF
        val full = SplitDashLayout.compute(480, 800)
        assertEquals(SplitDashMode.SPLIT_50_50, full.mode)
        assertEquals(398, full.dashHeightPx)
        assertEquals(4, full.dividerHeightPx)
        assertEquals(402, full.chatTopPx)
        assertEquals(398, full.chatHeightPx)
        assertEquals(CombinedDashLayout.COMPACT_HALF, full.dashLayout)

        // 騎乘中整頁（扣除系統列 478×642）：上下各半（319 + 4 + 319 = 642）
        val rideFull = SplitDashLayout.compute(478, 642)
        assertEquals(SplitDashMode.SPLIT_50_50, rideFull.mode)
        assertEquals(319, rideFull.dashHeightPx)
        assertEquals(319, rideFull.chatHeightPx)
        assertEquals(CombinedDashLayout.COMPACT_HALF, rideFull.dashLayout)

        // 半頁（478×405）：仍可 50/50（上半 200px 走 MAP_QUARTER、下半 201px 聊天）
        val half = SplitDashLayout.compute(478, 405)
        assertEquals(SplitDashMode.SPLIT_50_50, half.mode)
        assertEquals(200, half.dashHeightPx)
        assertEquals(201, half.chatHeightPx)
        assertEquals(CombinedDashLayout.MAP_QUARTER, half.dashLayout)

        // 太矮（地圖上格 474×191、上格 478×212、單排 478×85）或太窄（236×400）：退回只顯示聊天
        for ((w, h) in listOf(474 to 191, 478 to 212, 478 to 85, 236 to 400, 480 to 359)) {
            val fallback = SplitDashLayout.compute(w, h)
            assertEquals(SplitDashMode.CHAT_ONLY, fallback.mode, "${w}x${h} 應退回只顯示聊天")
            assertEquals(0, fallback.dashHeightPx)
            assertEquals(0, fallback.chatTopPx)
            assertEquals(h, fallback.chatHeightPx)
            assertNull(fallback.dashLayout)
        }
    }
}
