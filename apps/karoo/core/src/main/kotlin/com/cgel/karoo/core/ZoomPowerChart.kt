package com.cgel.karoo.core

/**
 * 縮放功率圖中單一區間色帶在縱軸 [0.0, 1.0] 的位置（0.0 為圖表底部、1.0 為圖表頂部）。
 */
data class ZoomZoneBand(
    val zone: PowerZone,
    val bottomFraction: Double,
    val topFraction: Double,
    val minWatts: Double,
    val maxWatts: Double,
)

/**
 * 縮放功率圖中單一秒取樣的繪圖點。
 * [yFraction] 範圍為 0.0（底）..1.0（頂）；沒有 FTP 時 [zone] 為 null。
 */
data class ZoomPowerPoint(
    val watts: Double,
    val zone: PowerZone?,
    val yFraction: Double,
)

/**
 * 90 秒自動縮放功率圖的純計算結果：
 * - 有有效 FTP 且窗口內有有效取樣：[hasZones] = true，[bands] 為 [minZone]..[maxZone] 等高色帶（由低到高），
 *   [minWatts] / [maxWatts] 為該範圍的下緣與上緣瓦數（Z1 下緣 0 W、Z7 上緣為 FTP × [PowerZone.TRACE_MAX_RATIO]）。
 * - 無有效 FTP 但有有效取樣：[hasZones] = false，[bands] 為空，改採線性刻度（0 W 到 max(100 W, maxSample × 1.15)），
 *   絕不假設 FTP。
 * - 窗口內無有效取樣（空序列或全 null）：[hasData] = false，[bands] 為空，[points] 全為 null。
 */
data class ZoomPowerChartLayout(
    val hasData: Boolean,
    val hasZones: Boolean,
    val minZone: PowerZone?,
    val maxZone: PowerZone?,
    val minWatts: Double?,
    val maxWatts: Double?,
    val bands: List<ZoomZoneBand>,
    val points: List<ZoomPowerPoint?>,
)

/**
 * 縮放功率儀表板（dash-zoom）依格子像素尺寸決定完整版面或單行退回版面。
 */
enum class ZoomDashMode {
    FULL,
    SINGLE_LINE,
    ;

    companion object {
        const val MIN_FULL_WIDTH_PX = CombinedDashLayout.MIN_MULTI_ROW_WIDTH_PX
        const val MIN_FULL_HEIGHT_PX = 120

        fun select(widthPx: Int, heightPx: Int): ZoomDashMode =
            if (widthPx < MIN_FULL_WIDTH_PX || heightPx < MIN_FULL_HEIGHT_PX) SINGLE_LINE else FULL
    }
}

/**
 * 90 秒自動縮放功率圖純函式：
 * 依窗口內實際出現過的 Coggan 區間決定縱軸範圍（以整個區間為單位，各區間等高），
 * 範圍只由窗口內出現過哪些區間決定，不隨小幅波動抖動。
 */
object ZoomPowerChart {
    private const val NO_FTP_MIN_MAX_W = 100.0
    private const val NO_FTP_HEADROOM = 1.15

    fun compute(samples: List<Double?>, ftpW: Double?): ZoomPowerChartLayout {
        val validFtp = ftpW?.takeIf { it.isFinite() && it > 0.0 }
        val sanitized = samples.map { it?.takeIf { w -> w.isFinite() && w >= 0.0 } }

        val validValues = sanitized.filterNotNull()
        if (validValues.isEmpty()) {
            return ZoomPowerChartLayout(
                hasData = false,
                hasZones = validFtp != null,
                minZone = null,
                maxZone = null,
                minWatts = null,
                maxWatts = null,
                bands = emptyList(),
                points = List(samples.size) { null },
            )
        }

        if (validFtp == null) {
            val maxSample = validValues.max()
            val linearMaxW = maxOf(NO_FTP_MIN_MAX_W, maxSample * NO_FTP_HEADROOM)
            val points = sanitized.map { w ->
                w?.let {
                    ZoomPowerPoint(
                        watts = it,
                        zone = null,
                        yFraction = (it / linearMaxW).coerceIn(0.0, 1.0),
                    )
                }
            }
            return ZoomPowerChartLayout(
                hasData = true,
                hasZones = false,
                minZone = null,
                maxZone = null,
                minWatts = 0.0,
                maxWatts = linearMaxW,
                bands = emptyList(),
                points = points,
            )
        }

        var minOrdinal = Int.MAX_VALUE
        var maxOrdinal = Int.MIN_VALUE
        val sampleZones = sanitized.map { w ->
            w?.let {
                val z = PowerZone.of(it, validFtp)!!
                if (z.ordinal < minOrdinal) minOrdinal = z.ordinal
                if (z.ordinal > maxOrdinal) maxOrdinal = z.ordinal
                z
            }
        }

        val allZones = PowerZone.entries
        val minZone = allZones[minOrdinal]
        val maxZone = allZones[maxOrdinal]
        val bandCount = maxOrdinal - minOrdinal + 1

        val bands = List(bandCount) { idx ->
            val zone = allZones[minOrdinal + idx]
            val upperRatio = zone.maxRatio ?: PowerZone.TRACE_MAX_RATIO
            ZoomZoneBand(
                zone = zone,
                bottomFraction = idx.toDouble() / bandCount.toDouble(),
                topFraction = (idx + 1).toDouble() / bandCount.toDouble(),
                minWatts = validFtp * zone.minRatio,
                maxWatts = validFtp * upperRatio,
            )
        }

        val points = sanitized.indices.map { i ->
            val w = sanitized[i] ?: return@map null
            val zone = sampleZones[i] ?: return@map null
            val ratio = (w / validFtp).coerceIn(0.0, PowerZone.TRACE_MAX_RATIO)
            val upperRatio = zone.maxRatio ?: PowerZone.TRACE_MAX_RATIO
            val within = ((ratio - zone.minRatio) / (upperRatio - zone.minRatio)).coerceIn(0.0, 1.0)
            val bandIdx = zone.ordinal - minOrdinal
            val yFrac = ((bandIdx + within) / bandCount.toDouble()).coerceIn(0.0, 1.0)
            ZoomPowerPoint(
                watts = w,
                zone = zone,
                yFraction = yFrac,
            )
        }

        return ZoomPowerChartLayout(
            hasData = true,
            hasZones = true,
            minZone = minZone,
            maxZone = maxZone,
            minWatts = bands.first().minWatts,
            maxWatts = bands.last().maxWatts,
            bands = bands,
            points = points,
        )
    }
}
