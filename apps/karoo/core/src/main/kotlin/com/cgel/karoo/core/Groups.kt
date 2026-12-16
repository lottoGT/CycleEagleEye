package com.cgel.karoo.core

import kotlin.math.roundToLong

object Format {
    /** 950 m、1.2 km、12 km */
    fun distance(m: Double): String = when {
        m < 1000 -> "${m.roundToLong()} m"
        m < 10_000 -> "${String.format(java.util.Locale.ROOT, "%.1f", m / 1000)} km"
        else -> "${(m / 1000).roundToLong()} km"
    }
}

/** Google Encoded Polyline（precision 5），Karoo ShowPolyline 用的格式 */
object Polyline {
    fun encode(points: List<Pair<Double, Double>>, precision: Int = 5): String {
        val factor = Math.pow(10.0, precision.toDouble())
        val sb = StringBuilder()
        var lastLat = 0L
        var lastLng = 0L
        for ((lat, lng) in points) {
            val la = Math.round(lat * factor)
            val ln = Math.round(lng * factor)
            encodeValue(la - lastLat, sb)
            encodeValue(ln - lastLng, sb)
            lastLat = la
            lastLng = ln
        }
        return sb.toString()
    }

    private fun encodeValue(v: Long, sb: StringBuilder) {
        var x = if (v < 0) (v shl 1).inv() else v shl 1
        while (x >= 0x20) {
            sb.append(((0x20 or (x and 0x1f).toInt()) + 63).toChar())
            x = x shr 5
        }
        sb.append((x + 63).toInt().toChar())
    }
}
