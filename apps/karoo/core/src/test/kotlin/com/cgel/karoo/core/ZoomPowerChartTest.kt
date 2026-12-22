package com.cgel.karoo.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ZoomPowerChartTest {
    private val ftp = 200.0 // Z1 <110, Z2 110-150, Z3 150-180, Z4 180-210, Z5 210-240, Z6 240-300, Z7 300-400

    @Test
    fun allZ2ZoomsToSingleBandFillingChartWithIntraZoneVariation() {
        // 90 秒都在 Z2（110..150 W）起伏
        val samples = List(90) { i ->
            when {
                i == 0 -> 110.0  // Z2 下緣 (55% FTP)
                i == 45 -> 130.0 // Z2 中點 (65% FTP)
                i == 89 -> 146.0 // 接近 Z2 上緣 (73% FTP)
                else -> 120.0 + (i % 20)
            }
        }
        val layout = ZoomPowerChart.compute(samples, ftp)

        assertTrue(layout.hasData)
        assertTrue(layout.hasZones)
        assertEquals(PowerZone.Z2, layout.minZone)
        assertEquals(PowerZone.Z2, layout.maxZone)
        assertEquals(110.0, layout.minWatts!!, 1e-6)
        assertEquals(150.0, layout.maxWatts!!, 1e-6)

        assertEquals(1, layout.bands.size)
        val band = layout.bands.single()
        assertEquals(PowerZone.Z2, band.zone)
        assertEquals(0.0, band.bottomFraction, 1e-6)
        assertEquals(1.0, band.topFraction, 1e-6)

        // Z2 範圍內的起伏拉滿整張圖 [0.0, 1.0]
        assertEquals(0.0, layout.points[0]!!.yFraction, 1e-6)
        assertEquals(0.5, layout.points[45]!!.yFraction, 1e-6)
        assertEquals(0.9, layout.points[89]!!.yFraction, 1e-6)
        assertTrue(layout.points.all { it!!.zone == PowerZone.Z2 })
    }

    @Test
    fun z2WithMiddleZ4BurstExpandsToEqualHeightZ2Z3Z4Bands() {
        // 大部分在 Z2，中間踩到 Z4（即使完全沒經過 Z3，Z3 仍佔中間等高色帶）
        val samples = List(90) { i ->
            when (i) {
                in 35..50 -> 195.0 // Z4 中點 (97.5% FTP)
                0 -> 110.0         // Z2 下緣
                else -> 130.0      // Z2 中點
            }
        }
        val layout = ZoomPowerChart.compute(samples, ftp)

        assertTrue(layout.hasData)
        assertTrue(layout.hasZones)
        assertEquals(PowerZone.Z2, layout.minZone)
        assertEquals(PowerZone.Z4, layout.maxZone)
        assertEquals(110.0, layout.minWatts!!, 1e-6)
        assertEquals(210.0, layout.maxWatts!!, 1e-6)

        assertEquals(listOf(PowerZone.Z2, PowerZone.Z3, PowerZone.Z4), layout.bands.map { it.zone })
        assertEquals(0.0 / 3.0, layout.bands[0].bottomFraction, 1e-6)
        assertEquals(1.0 / 3.0, layout.bands[0].topFraction, 1e-6)
        assertEquals(1.0 / 3.0, layout.bands[1].bottomFraction, 1e-6)
        assertEquals(2.0 / 3.0, layout.bands[1].topFraction, 1e-6)
        assertEquals(2.0 / 3.0, layout.bands[2].bottomFraction, 1e-6)
        assertEquals(3.0 / 3.0, layout.bands[2].topFraction, 1e-6)

        // Z2 下緣在 0.0、Z2 中點在 0.5/3、Z4 中點在 2.5/3
        assertEquals(0.0, layout.points[0]!!.yFraction, 1e-6)
        assertEquals(0.5 / 3.0, layout.points[10]!!.yFraction, 1e-6)
        assertEquals(2.5 / 3.0, layout.points[40]!!.yFraction, 1e-6)
        assertEquals(PowerZone.Z4, layout.points[40]!!.zone)
    }

    @Test
    fun zoomsBackToZ2ImmediatelyAfterLastZ4PointShiftsOutOfWindow() {
        val buf = PowerTraceBuffer(capacitySeconds = 90)
        // t = 1..15: Z4 (195W)，之後 t = 16..104: 全部回到 Z2 (130W)
        for (sec in 1L..15L) {
            buf.add(195.0, sec * 1_000L + 500L)
        }
        for (sec in 16L..104L) {
            buf.add(130.0, sec * 1_000L + 500L)
        }

        // t = 104s：窗口涵蓋 15..104s，第 15 秒的 Z4 還在最左邊 index 0 -> 仍維持 Z2..Z4
        val stillInWindow = ZoomPowerChart.compute(buf.snapshot(104_800L), ftp)
        assertEquals(PowerZone.Z2, stillInWindow.minZone)
        assertEquals(PowerZone.Z4, stillInWindow.maxZone)
        assertEquals(3, stillInWindow.bands.size)
        assertEquals(PowerZone.Z4, stillInWindow.points.first()!!.zone)

        // 再推進 1 秒（t = 105s，Z2）：窗口涵蓋 16..105s，Z4 剛移出左邊 -> 立即縮放回只有 Z2
        buf.add(130.0, 105_500L)
        val afterShiftOut = ZoomPowerChart.compute(buf.snapshot(105_800L), ftp)
        assertEquals(PowerZone.Z2, afterShiftOut.minZone)
        assertEquals(PowerZone.Z2, afterShiftOut.maxZone)
        assertEquals(1, afterShiftOut.bands.size)
        assertEquals(0.5, afterShiftOut.points.last()!!.yFraction, 1e-6)
    }

    @Test
    fun z1StartsAtZeroAndZ7CapsAtTraceMaxRatio() {
        val samples = listOf<Double?>(0.0, 200.0, 350.0, 500.0) // Z1 (0W) 到 Z7 (>200% FTP)
        val layout = ZoomPowerChart.compute(samples, ftp)

        assertEquals(PowerZone.Z1, layout.minZone)
        assertEquals(PowerZone.Z7, layout.maxZone)
        assertEquals(0.0, layout.minWatts!!, 1e-6)
        assertEquals(ftp * PowerZone.TRACE_MAX_RATIO, layout.maxWatts!!, 1e-6)
        assertEquals(7, layout.bands.size)

        // 0W 在最底端 0.0
        assertEquals(0.0, layout.points[0]!!.yFraction, 1e-6)
        assertEquals(PowerZone.Z1, layout.points[0]!!.zone)
        // 350W = 175% FTP = Z7 中點 -> (6 + 0.5) / 7
        assertEquals(6.5 / 7.0, layout.points[2]!!.yFraction, 1e-6)
        // 500W (> 200% FTP) 夾在頂端 1.0
        assertEquals(1.0, layout.points[3]!!.yFraction, 1e-6)
        assertEquals(PowerZone.Z7, layout.points[3]!!.zone)
    }

    @Test
    fun withoutFtpUsesLinearScaleWithNoZones() {
        val samples = List<Double?>(90) { i -> 120.0 + (i % 10) * 10.0 } // max = 210W
        for (badFtp in listOf(null, 0.0, -100.0, Double.NaN)) {
            val layout = ZoomPowerChart.compute(samples, badFtp)
            assertTrue(layout.hasData)
            assertFalse(layout.hasZones)
            assertNull(layout.minZone)
            assertNull(layout.maxZone)
            assertTrue(layout.bands.isEmpty(), "沒有 FTP 不可產生假區間色帶")
            assertEquals(0.0, layout.minWatts!!, 1e-6)
            assertEquals(210.0 * 1.15, layout.maxWatts!!, 1e-6)
            assertTrue(layout.points.all { it != null && it.zone == null })
            // 最高點在 1 / 1.15
            assertEquals(210.0 / (210.0 * 1.15), layout.points[9]!!.yFraction, 1e-6)
        }
    }

    @Test
    fun preservesNullGapsAndHandlesAllNullWindow() {
        // 窗口內有缺值秒數（null），不得補 0 或影響區間判斷
        val withGaps = List<Double?>(90) { i ->
            when {
                i in 10..25 -> null
                i in 60..65 -> null
                else -> 130.0 // 全有效點都在 Z2
            }
        }
        val layout = ZoomPowerChart.compute(withGaps, ftp)
        assertTrue(layout.hasData)
        assertEquals(PowerZone.Z2, layout.minZone)
        assertEquals(PowerZone.Z2, layout.maxZone)
        assertNull(layout.points[15], "缺值秒數必須維持 null")
        assertNull(layout.points[62], "缺值秒數必須維持 null")
        assertNotNull(layout.points[0])
        assertEquals(0.5, layout.points[0]!!.yFraction, 1e-6)

        // 全部 null（沒功率計或剛開啟無資料）
        val allNull = List<Double?>(90) { null }
        val emptyLayout = ZoomPowerChart.compute(allNull, ftp)
        assertFalse(emptyLayout.hasData)
        assertTrue(emptyLayout.hasZones)
        assertNull(emptyLayout.minZone)
        assertNull(emptyLayout.maxZone)
        assertNull(emptyLayout.minWatts)
        assertNull(emptyLayout.maxWatts)
        assertTrue(emptyLayout.bands.isEmpty())
        assertEquals(90, emptyLayout.points.size)
        assertTrue(emptyLayout.points.all { it == null })
    }

    @Test
    fun zoomDashModeSwitchesByDimensions() {
        assertEquals(ZoomDashMode.FULL, ZoomDashMode.select(474, 191))
        assertEquals(ZoomDashMode.FULL, ZoomDashMode.select(478, 405))
        assertEquals(ZoomDashMode.FULL, ZoomDashMode.select(480, 800))
        assertEquals(ZoomDashMode.FULL, ZoomDashMode.select(260, 120))
        assertEquals(ZoomDashMode.SINGLE_LINE, ZoomDashMode.select(478, 119))
        assertEquals(ZoomDashMode.SINGLE_LINE, ZoomDashMode.select(236, 125))
    }
}
