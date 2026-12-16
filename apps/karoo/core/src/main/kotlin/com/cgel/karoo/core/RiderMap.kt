package com.cgel.karoo.core

import kotlin.math.PI
import kotlin.math.atan
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.ln
import kotlin.math.log2
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.tan

/** 地圖上的一位車手。colorArgb 已依 online 狀態處理好（離線變暗）。 */
data class RiderMarker(
    val riderId: String,
    val name: String,
    val lat: Double,
    val lng: Double,
    val headingDeg: Double?,
    /** 伺服器分配的原色 */
    val baseColorArgb: Int,
    /** 實際要畫的顏色：離線時調暗 */
    val colorArgb: Int,
    /** 對應 [RiderColors.PALETTE] 的索引，用來挑 Karoo 地圖圖層的預先著色圖示 */
    val paletteIndex: Int,
    val online: Boolean,
    val isSelf: Boolean,
)

object RiderColors {
    /** 與 packages/shared/src/avatars.ts 的 RIDER_COLORS 相同順序 */
    val PALETTE: List<String> = listOf(
        "#38bdf8", "#f59e0b", "#22c55e", "#ef4444", "#a855f7", "#ec4899",
        "#14b8a6", "#f97316", "#eab308", "#6366f1", "#84cc16", "#06b6d4",
        "#f43f5e", "#8b5cf6", "#10b981", "#fb923c", "#0ea5e9", "#d946ef",
        "#facc15", "#4ade80",
    )

    const val FALLBACK_ARGB: Int = 0xFF9CA3AF.toInt()

    /** "#rrggbb" 或 "#rgb" → ARGB；解析不了回傳 null */
    fun parse(hex: String): Int? {
        val h = hex.trim().removePrefix("#")
        val full = when (h.length) {
            3 -> h.map { "$it$it" }.joinToString("")
            6 -> h
            else -> return null
        }
        val rgb = full.toLongOrNull(16) ?: return null
        return (0xFF000000L or rgb).toInt()
    }

    /** 與背景（黑）混合，保留色相但明顯較暗 */
    fun dim(argb: Int, factor: Double = 0.4): Int {
        val r = ((argb shr 16) and 0xFF) * factor
        val g = ((argb shr 8) and 0xFF) * factor
        val b = (argb and 0xFF) * factor
        return (0xFF shl 24) or (r.toInt() shl 16) or (g.toInt() shl 8) or b.toInt()
    }

    /** 最接近的色盤顏色（RGB 歐氏距離）。伺服器顏色都來自色盤，通常是完全相等。 */
    fun nearestPaletteIndex(argb: Int): Int {
        var best = 0
        var bestD = Long.MAX_VALUE
        PALETTE.forEachIndexed { i, hex ->
            val p = parse(hex)!!
            val dr = ((p shr 16) and 0xFF) - ((argb shr 16) and 0xFF)
            val dg = ((p shr 8) and 0xFF) - ((argb shr 8) and 0xFF)
            val db = (p and 0xFF) - (argb and 0xFF)
            val d = (dr * dr + dg * dg + db * db).toLong()
            if (d < bestD) {
                bestD = d
                best = i
            }
        }
        return best
    }
}

/**
 * 地圖圖層圖示上的字：名字第一個字元若是 A–Z / 0–9（不分大小寫）就回傳小寫字元，
 * 否則（中文、符號、表情）回傳 null，改用不帶字的純色圓點。
 */
fun markerInitial(name: String): Char? {
    val c = name.trim().firstOrNull()?.lowercaseChar() ?: return null
    return c.takeIf { it in 'a'..'z' || it in '0'..'9' }
}

object RiderMarkers {
    /** 合併 riders 與 states；沒有位置的車手不畫。自己排最後（畫在最上層）。 */
    fun from(snapshot: RoomSnapshot, selfRiderId: String?): List<RiderMarker> {
        val ridersById = snapshot.riders.associateBy { it.id }
        return snapshot.states.mapNotNull { st ->
            val rider = ridersById[st.riderId] ?: return@mapNotNull null
            val base = RiderColors.parse(rider.color) ?: RiderColors.FALLBACK_ARGB
            RiderMarker(
                riderId = st.riderId,
                name = rider.name,
                lat = st.lat,
                lng = st.lng,
                headingDeg = st.headingDeg,
                baseColorArgb = base,
                colorArgb = if (st.online) base else RiderColors.dim(base),
                paletteIndex = RiderColors.nearestPaletteIndex(base),
                online = st.online,
                isSelf = st.riderId == selfRiderId,
            )
        }.sortedWith(compareBy<RiderMarker> { it.isSelf }.thenBy { it.online })
    }
}

/** Web Mercator 視野。zoom 與一般圖磚相同定義（256px 圖磚）。 */
data class Viewport(val centerLat: Double, val centerLng: Double, val zoom: Double) {
    fun zoomBy(delta: Double) = copy(zoom = (zoom + delta).coerceIn(MIN_ZOOM, MAX_ZOOM))

    /** 以螢幕上的 ([focusX], [focusY]) 為中心縮放，讓該點底下的地理座標留在原地。 */
    fun zoomAround(delta: Double, focusX: Double, focusY: Double, widthPx: Int, heightPx: Int): Viewport {
        val nextZoom = (zoom + delta).coerceIn(MIN_ZOOM, MAX_ZOOM)
        val actualDelta = nextZoom - zoom
        if (actualDelta == 0.0 || widthPx <= 0 || heightPx <= 0) return copy(zoom = nextZoom)
        val ratio = Math.pow(2.0, actualDelta)
        val dx = (focusX - widthPx / 2.0) * (1.0 - ratio)
        val dy = (focusY - heightPx / 2.0) * (1.0 - ratio)
        return copy(zoom = nextZoom).panByPixels(dx, dy)
    }

    /** 經緯度 → 螢幕像素（左上為原點） */
    fun project(lat: Double, lng: Double, widthPx: Int, heightPx: Int): Pair<Double, Double> {
        val scale = 256.0 * Math.pow(2.0, zoom)
        val cx = mercX(centerLng) * scale
        val cy = mercY(centerLat) * scale
        val x = mercX(lng) * scale - cx + widthPx / 2.0
        val y = mercY(lat) * scale - cy + heightPx / 2.0
        return x to y
    }

    /** 拖曳地圖：手指往右拖 dx 像素，畫面內容跟著往右，中心往西移 */
    fun panByPixels(dxPx: Double, dyPx: Double): Viewport {
        val scale = 256.0 * Math.pow(2.0, zoom)
        val x = (mercX(centerLng) - dxPx / scale).let { ((it % 1.0) + 1.0) % 1.0 }
        val y = (mercY(centerLat) - dyPx / scale).coerceIn(0.0, 1.0)
        return copy(centerLat = latFromMercY(y), centerLng = x * 360.0 - 180.0)
    }

    /** 中心緯度每像素幾公尺（比例尺用） */
    fun metersPerPixel(): Double =
        EARTH_CIRCUMFERENCE_M * cos(centerLat * PI / 180) / (256.0 * Math.pow(2.0, zoom))

    companion object {
        const val MIN_ZOOM = 3.0
        const val MAX_ZOOM = 19.0
        /** 只有一個人時的預設縮放（約街區尺度） */
        const val DEFAULT_ZOOM = 15.0
        private const val EARTH_CIRCUMFERENCE_M = 40_075_016.686

        fun mercX(lng: Double) = (lng + 180.0) / 360.0
        fun mercY(lat: Double): Double {
            val clamped = lat.coerceIn(-85.05112878, 85.05112878)
            val rad = clamped * PI / 180
            return (1 - ln(tan(rad) + 1 / cos(rad)) / PI) / 2
        }
        internal fun latFromMercY(y: Double): Double = atan(kotlin.math.sinh(PI * (1 - 2 * y))) * 180 / PI

        fun centeredOn(lat: Double, lng: Double, zoom: Double = DEFAULT_ZOOM) = Viewport(lat, lng, zoom)

        /**
         * 「看全部人」：讓所有點都落在畫面內（四周留 [paddingPx]）。
         * 縮放取整數級，方便與按鈕的 ±1 一致；最多放大到 [maxZoom]，避免兩人並排時放到最大。
         */
        fun fit(
            points: List<Pair<Double, Double>>,
            widthPx: Int,
            heightPx: Int,
            paddingPx: Int = 40,
            maxZoom: Double = 17.0,
        ): Viewport? {
            if (points.isEmpty()) return null
            val xs = points.map { mercX(it.second) }
            val ys = points.map { mercY(it.first) }
            val minX = xs.min(); val maxX = xs.max()
            val minY = ys.min(); val maxY = ys.max()
            val cx = (minX + maxX) / 2
            val cy = (minY + maxY) / 2
            val availW = max(1, widthPx - 2 * paddingPx).toDouble()
            val availH = max(1, heightPx - 2 * paddingPx).toDouble()
            val spanX = maxX - minX
            val spanY = maxY - minY
            val zx = if (spanX > 0) log2(availW / (spanX * 256)) else maxZoom
            val zy = if (spanY > 0) log2(availH / (spanY * 256)) else maxZoom
            val z = floor(min(min(zx, zy), maxZoom)).coerceIn(MIN_ZOOM, MAX_ZOOM)
            val centerLng = cx * 360.0 - 180.0
            return Viewport(latFromMercY(cy), centerLng, z)
        }
    }
}

/** 車友地圖標記與標籤的佈局常數（dp），繪製與點選測試共用避免偏移。 */
object MarkerGeometry {
    const val DOT_RADIUS_DP = 11.0
    const val SELF_DOT_SCALE = 1.3
    const val LABEL_GAP_DP = 4.0
    const val LABEL_TEXT_SIZE_DP = 15.0
    const val LABEL_BASELINE_OFFSET_DP = 5.0
    const val LABEL_TOP_OFFSET_DP = 10.0
    const val LABEL_BOTTOM_OFFSET_DP = 8.0
    const val HIT_RADIUS_DP = 48.0
}

fun markerLabel(marker: RiderMarker): String =
    if (marker.online) marker.name else "${marker.name}（離線）"

/** 估算標籤寬度（像素）：純 JVM 環境無 Android Paint 時使用。 */
fun estimateLabelWidthPx(label: String, textSizePx: Double): Double {
    var width = 0.0
    for (ch in label) {
        width += if (ch.code > 0x7F) textSizePx else textSizePx * 0.6
    }
    return width
}

private fun distanceToRect(
    px: Double,
    py: Double,
    left: Double,
    top: Double,
    right: Double,
    bottom: Double,
): Double {
    val dx = when {
        px < left -> left - px
        px > right -> px - right
        else -> 0.0
    }
    val dy = when {
        py < top -> top - py
        py > bottom -> py - bottom
        else -> 0.0
    }
    return hypot(dx, dy)
}

/**
 * 點選測試：回傳距離螢幕座標 ([tapX], [tapY]) 在 [maxDistanceDp] dp 內最近的車友 id
 * （光點與名字標籤範圍皆納入計算），沒有時回傳 null。
 *
 * 兩人重疊時優先取直接點中光點或標籤、且距離光點中心較近者；完全同點時取清單較後（畫在最上層）者。
 */
fun hitTestRider(
    tapX: Double,
    tapY: Double,
    viewport: Viewport,
    widthPx: Int,
    heightPx: Int,
    markers: List<RiderMarker>,
    density: Double = 1.0,
    maxDistanceDp: Double = MarkerGeometry.HIT_RADIUS_DP,
    measureLabelWidthPx: ((String) -> Double)? = null,
): String? {
    if (markers.isEmpty() || widthPx <= 0 || heightPx <= 0 || density <= 0.0) return null
    val maxDistPx = maxDistanceDp * density
    val textSizePx = MarkerGeometry.LABEL_TEXT_SIZE_DP * density
    var bestId: String? = null
    var bestPrimary = Double.POSITIVE_INFINITY
    var bestCenter = Double.POSITIVE_INFINITY

    for (m in markers) {
        val (mx, my) = viewport.project(m.lat, m.lng, widthPx, heightPx)
        val r = MarkerGeometry.DOT_RADIUS_DP * (if (m.isSelf) MarkerGeometry.SELF_DOT_SCALE else 1.0) * density
        val dotCenterDist = hypot(tapX - mx, tapY - my)

        val label = markerLabel(m)
        val labelWidth = measureLabelWidthPx?.invoke(label) ?: estimateLabelWidthPx(label, textSizePx)
        val labelLeft = mx + r + MarkerGeometry.LABEL_GAP_DP * density
        val labelRight = labelLeft + labelWidth
        val labelTop = my - MarkerGeometry.LABEL_TOP_OFFSET_DP * density
        val labelBottom = my + MarkerGeometry.LABEL_BOTTOM_OFFSET_DP * density
        val labelDist = distanceToRect(tapX, tapY, labelLeft, labelTop, labelRight, labelBottom)

        val minDist = min(dotCenterDist, labelDist)
        if (minDist > maxDistPx) continue

        val primary = if (dotCenterDist <= r || labelDist == 0.0) 0.0 else minDist
        val isBetter = when {
            primary < bestPrimary - 1e-9 -> true
            primary > bestPrimary + 1e-9 -> false
            dotCenterDist <= bestCenter + 1e-9 -> true
            else -> false
        }
        if (isBetter) {
            bestId = m.riderId
            bestPrimary = primary
            bestCenter = dotCenterDist
        }
    }
    return bestId
}

/**
 * 跟隨特定車友時的上方資訊列文字：
 * 第一行：名字、名次，之後依 [RoomSnapshot.rankingMode] 兩種：
 * - "free"（自由騎）：跟隨的不是自己且快照裡有自己的位置時顯示「相距 N」（直線距離），
 *   對方有 riddenM 時顯示「已騎 N」（跟隨自己時也顯示）。
 * - 其他（含 "route"）：與我的路線距離差（前方／後方 N m，兩邊都有 routeDistM 且非本人時才顯示）。
 * 第二行：速度、心率、功率（伺服器已依對方隱私設定過濾，只有快照裡有值時才顯示；估算功率標 ~）。
 * 找不到車友或無狀態時回傳 null。
 */
fun formatFollowedRiderInfo(
    snapshot: RoomSnapshot,
    riderId: String,
    selfRiderId: String?,
    stale: Boolean = false,
): String? {
    val rider = snapshot.riders.firstOrNull { it.id == riderId } ?: return null
    val state = snapshot.states.firstOrNull { it.riderId == riderId } ?: return null

    val line1 = buildList {
        add(rider.name)
        state.rank?.let { add("第 $it 名") }
        if (snapshot.rankingMode == "free") {
            if (riderId != selfRiderId) {
                val selfState = selfRiderId?.let { id -> snapshot.states.firstOrNull { it.riderId == id } }
                if (selfState != null) {
                    add("相距 ${Format.distance(haversineM(selfState.lat, selfState.lng, state.lat, state.lng))}")
                }
            }
            state.riddenM?.let { add("已騎 ${Format.distance(it)}") }
        } else {
            if (riderId != selfRiderId) {
                val myDist = selfRiderId?.let { id -> snapshot.states.firstOrNull { it.riderId == id }?.routeDistM }
                val targetDist = state.routeDistM
                if (myDist != null && targetDist != null) {
                    val diff = targetDist - myDist
                    add(
                        when {
                            diff > 0.5 -> "前方 ${Format.distance(diff)}"
                            diff < -0.5 -> "後方 ${Format.distance(-diff)}"
                            else -> "並排"
                        },
                    )
                }
            }
        }
        if (stale) add("連線中斷")
    }

    val line2 = buildList {
        state.speedKph?.let { add("${String.format(java.util.Locale.ROOT, "%.1f", it)} km/h") }
        state.hrBpm?.let { add("${it.roundToInt()} bpm") }
        state.powerW?.let {
            val prefix = if (state.powerEstimated) "~" else ""
            add("$prefix${it.roundToInt()} W")
        }
    }

    return if (line2.isEmpty()) line1.joinToString("・")
    else "${line1.joinToString("・")}\n${line2.joinToString("・")}"
}

private const val EARTH_RADIUS_M = 6_371_008.8

/** 兩點的大圓距離（公尺），與 `@cgel/shared` 的 haversineM 相同 */
fun haversineM(lat1: Double, lng1: Double, lat2: Double, lng2: Double): Double {
    val dLat = Math.toRadians(lat2 - lat1)
    val dLng = Math.toRadians(lng2 - lng1)
    val s = Math.sin(dLat / 2).let { it * it } +
        Math.cos(Math.toRadians(lat1)) * Math.cos(Math.toRadians(lat2)) * Math.sin(dLng / 2).let { it * it }
    return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1.0, Math.sqrt(s)))
}
