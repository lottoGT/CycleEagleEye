package com.cgel.karoo.extension

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Typeface
import android.text.TextPaint
import android.text.TextUtils
import android.util.Log
import android.widget.RemoteViews
import com.cgel.karoo.AppGraph
import com.cgel.karoo.BuildConfig
import com.cgel.karoo.R
import com.cgel.karoo.core.ChatStatus
import com.cgel.karoo.core.DashFormat
import com.cgel.karoo.core.DashStatusBar
import com.cgel.karoo.core.EventStatus
import com.cgel.karoo.core.HeartRateZone
import com.cgel.karoo.core.HrZoneRange
import com.cgel.karoo.core.Pairing
import com.cgel.karoo.core.PowerTraceBuffer
import com.cgel.karoo.core.PowerZone
import com.cgel.karoo.core.RelativeWind
import com.cgel.karoo.core.RideEvent
import com.cgel.karoo.core.Rider
import com.cgel.karoo.core.SessionState
import com.cgel.karoo.core.StatusAlert
import com.cgel.karoo.core.StatusTone
import com.cgel.karoo.core.WindKind
import com.cgel.karoo.core.ZoomDashMode
import com.cgel.karoo.core.ZoomPowerChart
import io.hammerhead.karooext.extension.DataTypeImpl
import io.hammerhead.karooext.internal.ViewEmitter
import io.hammerhead.karooext.models.UpdateGraphicConfig
import io.hammerhead.karooext.models.ViewConfig
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.util.Locale
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * 縮放功率儀表板欄位（「約騎儀表板（縮放功率）」，`dash-zoom`）：
 * 專為地圖頁上半部（約半個畫面高或置頂單欄）設計，不含聊天：
 * - 左 3/4：上半 90 秒自動縮放功率圖（左上角疊大字 3 秒平均功率、背景淡色區間色帶與區間標籤），
 *   下半 2×2 數值（速度、距離、坡度、單圈 NP）。
 * - 右 1/4（整高一格）：由上到下為相對風向箭頭＋風速、心率、踏頻。
 * - 最下方（異常或活動已結束時）：沿用現有樣式的活動狀態細條。
 *
 * 透過 [AppGraph.acquireDash] 共用既有感測與遙測管線，放此欄位時仍持續回報位置。
 */
class ZoomDashDataType(
    extension: String,
    private val graph: AppGraph,
) : DataTypeImpl(extension, TYPE_ID) {

    override fun startView(context: Context, config: ViewConfig, emitter: ViewEmitter) {
        emitter.onNext(UpdateGraphicConfig(showHeader = false))
        val (w, h) = bitmapSizeFor(config)
        val viewW = config.viewSize.first.coerceAtLeast(120)
        val viewH = config.viewSize.second.coerceAtLeast(64)
        val theme = DashTheme.of(context)

        if (BuildConfig.DEBUG) {
            Log.i(
                AppGraph.TAG,
                "dash-zoom startView grid=${config.gridSize} view=${config.viewSize} bmp=${w}x${h} preview=${config.preview}",
            )
        }

        if (config.preview) {
            val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.RGB_565)
            try {
                val now = System.currentTimeMillis()
                val trace = previewZoomPowerSeries()
                val samplePairing = graph.session.pairing ?: Pairing(
                    serverUrl = "",
                    eventId = "preview",
                    riderToken = "",
                    rider = Rider("r1", "preview", "車手", "a1", "#2563eb", 70.0, 250.0, true, true, true, 0L),
                    event = RideEvent("preview", "約騎", startsAt = 0L, endsAt = Long.MAX_VALUE, status = EventStatus.LIVE),
                )
                val previewState = SessionState.Uploading(
                    pairing = samplePairing,
                    pending = 0,
                    offline = false,
                    lastAcceptedAt = now - 5_000L,
                    dropped = 0L,
                )
                ZoomDashRenderer(w, h, theme, viewW = viewW, viewH = viewH).draw(
                    Canvas(bitmap),
                    ZoomDashModel(
                        nowMs = now,
                        sessionState = previewState,
                        power3sW = trace.last(),
                        powerTrace = trace,
                        isPowerConnected = true,
                        ftpW = 250.0,
                        speedMps = 31.2 / 3.6,
                        distanceM = 42_700.0,
                        gradePct = 3.2,
                        lapNpW = 214.0,
                        wind = RelativeWind(WindKind.HEADWIND, 15.0, 195.0, 4.2, 6.0),
                        hrBpm = 158,
                        karooMaxHr = 190,
                        karooHrZones = emptyList(),
                        cadenceRpm = 88,
                    ),
                )
                val rv = RemoteViews(context.packageName, R.layout.field_image)
                rv.setImageViewBitmap(R.id.field_image, bitmap)
                emitter.updateView(rv)
            } finally {
                bitmap.recycle()
            }
            return
        }

        val release = graph.acquireDash()
        val job = graph.scope.launch {
            val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.RGB_565)
            val canvas = Canvas(bitmap)
            val renderer = ZoomDashRenderer(w, h, theme, viewW = viewW, viewH = viewH)
            try {
                while (isActive) {
                    val now = System.currentTimeMillis()
                    val state = graph.session.state.value
                    val live = graph.dashMetrics.snapshot(now)
                    val dash = graph.dashPoller.latest.value?.dash
                    val ftp = live.karooFtpW?.takeIf { it > 0.0 }
                    val speedKph = live.speedMps?.let { it * 3.6 }
                    val wind = RelativeWind.compute(dash?.wind, live.headingDeg, speedKph)

                    renderer.draw(
                        canvas,
                        ZoomDashModel(
                            nowMs = now,
                            sessionState = state,
                            power3sW = live.power3sW,
                            powerTrace = live.powerTrace,
                            isPowerConnected = live.isPowerConnected,
                            ftpW = ftp,
                            speedMps = live.speedMps,
                            distanceM = live.distanceM,
                            gradePct = live.gradePct,
                            lapNpW = live.lapNpW,
                            wind = wind,
                            hrBpm = live.hrBpm,
                            karooMaxHr = live.karooMaxHr,
                            karooHrZones = live.karooHrZones,
                            cadenceRpm = live.cadenceRpm,
                            dashOffline = graph.dashPoller.consecutiveFailures.value >= ChatStatus.DEFAULT_FAILURE_THRESHOLD,
                        ),
                    )
                    val rv = RemoteViews(context.packageName, R.layout.field_image)
                    rv.setImageViewBitmap(R.id.field_image, bitmap)
                    emitter.updateView(rv)
                    delay(1_000L)
                }
            } finally {
                bitmap.recycle()
            }
        }
        emitter.setCancellable {
            job.cancel()
            release()
        }
    }

    companion object {
        const val TYPE_ID = "dash-zoom"
    }
}

/** 預覽用的 90 秒序列：Z2 起步、中段爬坡到 Z4、後段回落 Z2（FTP = 250W）。 */
internal fun previewZoomPowerSeries(): List<Double> = List(PowerTraceBuffer.DEFAULT_SECONDS) { t ->
    val base = when {
        t < 28 -> 162.0 + sin(t / 4.0) * 12.0
        t < 34 -> 165.0 + (t - 28) * 13.0
        t < 52 -> 240.0 + sin(t / 3.0) * 10.0
        t < 58 -> 240.0 - (t - 52) * 12.0
        else -> 168.0 + sin(t / 5.0) * 11.0
    }
    base.roundToInt().toDouble()
}

internal data class ZoomDashModel(
    val nowMs: Long,
    val sessionState: SessionState,
    val power3sW: Double?,
    val powerTrace: List<Double?>,
    val isPowerConnected: Boolean,
    val ftpW: Double?,
    val speedMps: Double?,
    val distanceM: Double?,
    val gradePct: Double?,
    val lapNpW: Double?,
    val wind: RelativeWind?,
    val hrBpm: Int?,
    val karooMaxHr: Int?,
    val karooHrZones: List<HrZoneRange>,
    val cadenceRpm: Int?,
    val dashOffline: Boolean = false,
)

internal class ZoomDashRenderer(
    private val w: Int,
    private val h: Int,
    private val theme: DashTheme,
    private val viewW: Int = w,
    private val viewH: Int = h,
    private val regularTypeface: Typeface = Typeface.DEFAULT,
    private val boldTypeface: Typeface = Typeface.DEFAULT_BOLD,
) {
    private val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val strokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    private val borderPaint = Paint().apply {
        color = theme.gridBorder
        style = Paint.Style.STROKE
    }
    private val dashedPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = theme.dashedGrid
        style = Paint.Style.STROKE
    }
    private val linePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeJoin = Paint.Join.ROUND
        strokeCap = Paint.Cap.ROUND
    }
    private val ringPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    private val boldText = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        color = theme.primary
        typeface = boldTypeface
    }
    private val regularText = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        color = theme.secondary
        typeface = regularTypeface
    }
    private val valueText = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        color = theme.primary
        typeface = boldTypeface
        isFakeBoldText = true
    }
    private val tracePath = Path()
    private val arrowPath = Path()
    private val heartPath = Path()
    private val rectF = RectF()
    private val textBounds = Rect()

    fun draw(canvas: Canvas, m: ZoomDashModel) {
        val logicalW = viewW.coerceAtLeast(120)
        val logicalH = viewH.coerceAtLeast(64)

        canvas.save()
        canvas.scale(w.toFloat() / logicalW.toFloat(), h.toFloat() / logicalH.toFloat())
        canvas.drawColor(theme.bg)

        if (ZoomDashMode.select(logicalW, logicalH) == ZoomDashMode.SINGLE_LINE) {
            drawSingleLine(canvas, m, logicalW.toFloat(), logicalH.toFloat())
            canvas.restore()
            return
        }

        drawFullLayout(canvas, m, logicalW.toFloat(), logicalH.toFloat())
        canvas.restore()
    }

    private fun drawSingleLine(canvas: Canvas, m: ZoomDashModel, lw: Float, lh: Float) {
        val pad = 6f
        val validPower = m.power3sW.takeIf { m.isPowerConnected }
        val line = DashFormat.combinedSingleLine(validPower, m.speedMps, m.gradePct, m.wind)
        val availW = (lw - pad * 2f).coerceAtLeast(40f)
        var size = (lh * 0.44f).coerceIn(13f, 28f)
        boldText.textAlign = Paint.Align.CENTER
        boldText.color = theme.primary
        boldText.letterSpacing = 0f
        boldText.textScaleX = 1f
        boldText.textSize = size
        while (boldText.measureText(line) > availW && size > 11f) {
            size -= 1f
            boldText.textSize = size
        }
        val clipped = TextUtils.ellipsize(line, boldText, availW, TextUtils.TruncateAt.END).toString()
        val fm = boldText.fontMetrics
        val baseline = lh * 0.5f - (fm.ascent + fm.descent) * 0.5f
        canvas.drawText(clipped, lw * 0.5f, baseline, boldText)
    }

    private fun drawFullLayout(canvas: Canvas, m: ZoomDashModel, lw: Float, lh: Float) {
        val alert = DashStatusBar.alertBanner(m.sessionState, m.nowMs, dashOffline = m.dashOffline)
        val alertH = if (alert != null) (lh * 0.11f).coerceIn(19f, 32f) else 0f
        val availH = (lh - alertH).coerceAtLeast(100f)

        val borderW = (lh / 120f).coerceIn(1.6f, 2.5f)
        borderPaint.strokeWidth = borderW

        // 左 3/4（約 74%）、右 1/4（約 26%，整高一格）
        val splitX = (lw * 0.74f).roundToInt().toFloat()
        val chartH = (availH * 0.54f).roundToInt().toFloat()
        val gridH = availH - chartH
        val gridRowH = gridH * 0.5f
        val midGridY = chartH + gridRowH
        val midGridX = splitX * 0.5f

        // 1. 左上：90 秒自動縮放功率圖 + 左上角大字 3 秒功率
        drawZoomPowerChart(
            canvas = canvas,
            m = m,
            left = 0f,
            top = 0f,
            right = splitX - borderW * 0.5f,
            bottom = chartH - borderW * 0.5f,
        )

        // 2. 左下：2×2 數值（速度、距離 / 坡度、單圈 NP）
        val speedStr = DashFormat.speedKphOrDash(m.speedMps)
        val distStr = DashFormat.distanceKm1Decimal(m.distanceM)
        val gradeStr = DashFormat.gradeValueOrDash(m.gradePct)
        val lapNpStr = m.lapNpW?.takeIf { it.isFinite() && it >= 0.0 }?.roundToInt()?.toString() ?: "--"

        drawMetricCell(canvas, 0f, chartH, midGridX, midGridY, "速度", speedStr, if (gridRowH >= 64f) "km/h" else "")
        drawMetricCell(canvas, midGridX, chartH, splitX, midGridY, "距離", distStr, "km")
        drawMetricCell(canvas, 0f, midGridY, midGridX, availH, "坡度", gradeStr, "%")
        drawMetricCell(canvas, midGridX, midGridY, splitX, availH, "單圈NP", lapNpStr, "W")

        // 3. 右側整高一格：由上到下 風向箭頭＋風速、心率、踏頻
        drawRightColumn(
            canvas = canvas,
            m = m,
            left = splitX + borderW * 0.5f,
            top = 0f,
            right = lw,
            bottom = availH,
        )

        // 4. 格線（對齊草圖：左區功率圖底線 + 2×2 格線；右側整高一格無橫隔線）
        canvas.drawLine(splitX, 0f, splitX, availH, borderPaint)
        canvas.drawLine(0f, chartH, splitX, chartH, borderPaint)
        canvas.drawLine(0f, midGridY, splitX, midGridY, borderPaint)
        canvas.drawLine(midGridX, chartH, midGridX, availH, borderPaint)

        // 5. 最下方活動狀態細條
        if (alert != null) {
            drawAlertStrip(canvas, alert, topY = availH, width = lw, height = alertH)
        }
    }

    // ───────────────────────── 左上：90 秒縮放功率圖 + 3 秒大字功率 ─────────────────────────

    private fun drawZoomPowerChart(
        canvas: Canvas,
        m: ZoomDashModel,
        left: Float,
        top: Float,
        right: Float,
        bottom: Float,
    ) {
        val chartW = (right - left).coerceAtLeast(60f)
        val chartH = (bottom - top).coerceAtLeast(48f)
        val effectiveTrace = if (m.isPowerConnected) m.powerTrace else List(m.powerTrace.size) { null }
        val chart = ZoomPowerChart.compute(effectiveTrace, m.ftpW)

        val padTop = 2f
        val plotTop = top + padTop
        val plotBottom = bottom
        val plotH = (plotBottom - plotTop).coerceAtLeast(24f)

        val hasBands = chart.hasData && chart.hasZones && chart.bands.isNotEmpty()
        val labelStripW = if (hasBands) (chartW * 0.10f).coerceIn(30f, 42f) else 0f
        val plotLeft = left
        val plotRight = (right - labelStripW).coerceAtLeast(plotLeft + 48f)
        val plotW = plotRight - plotLeft

        fun yOf(frac: Double): Float = plotBottom - (plotH * frac.coerceIn(0.0, 1.0)).toFloat()

        canvas.save()
        canvas.clipRect(left, top, right, bottom)

        if (!chart.hasData) {
            // 沒功率計或尚未收到資料：背景留空，中間偏右顯示「無功率」
            boldText.textAlign = Paint.Align.CENTER
            boldText.letterSpacing = 0f
            boldText.textScaleX = 1f
            boldText.color = theme.secondary
            boldText.textSize = (chartH * 0.24f).coerceIn(18f, 34f)
            val fm = boldText.fontMetrics
            val msgCx = left + chartW * 0.62f
            val msgCy = top + chartH * 0.54f - (fm.ascent + fm.descent) * 0.5f
            canvas.drawText("無功率", msgCx, msgCy, boldText)
        } else {
            // 1. 淡色區間背景色帶（橫跨整個圖表含右側標籤欄）＋ 區間邊界虛線
            if (hasBands) {
                val bandAlpha = if (theme.isDark) 0.24f else 0.16f
                for (band in chart.bands) {
                    val yTop = yOf(band.topFraction)
                    val yBot = yOf(band.bottomFraction)
                    fillPaint.color = withAlpha(band.zone.colorArgb, bandAlpha)
                    canvas.drawRect(plotLeft, yTop, right, yBot, fillPaint)
                }
                dashedPaint.strokeWidth = (chartH / 90f).coerceIn(1f, 1.8f)
                dashedPaint.pathEffect = DashPathEffect(floatArrayOf(5f, 4f), 0f)
                for (i in 1 until chart.bands.size) {
                    val yy = yOf(chart.bands[i].bottomFraction)
                    canvas.drawLine(plotLeft, yy, right, yy, dashedPaint)
                }
                dashedPaint.pathEffect = null
            }

            // 2. 90 秒柱狀圖（缺值秒數留空白，有效 0W 或區間下緣至少畫 2px 細條）
            val count = chart.points.size.coerceAtLeast(1)
            val bw = plotW / count.toFloat()
            val minBarPx = 2f
            for (i in chart.points.indices) {
                val pt = chart.points[i] ?: continue
                val barTop = min(plotBottom - minBarPx, yOf(pt.yFraction))
                fillPaint.color = pt.zone?.colorArgb ?: theme.primary
                val x0 = plotLeft + i * bw
                val x1 = min(plotRight, x0 + bw + 0.4f)
                canvas.drawRect(x0, barTop, x1, plotBottom, fillPaint)
            }

            // 3. 頂緣折線（跨 null 斷開，不內插）
            tracePath.reset()
            var inRun = false
            for (i in chart.points.indices) {
                val pt = chart.points[i]
                if (pt == null) {
                    inRun = false
                    continue
                }
                val x = plotLeft + (i + 0.5f) * bw
                val y = yOf(pt.yFraction)
                if (!inRun) {
                    tracePath.moveTo(x, y)
                    inRun = true
                } else {
                    tracePath.lineTo(x, y)
                }
            }
            linePaint.color = theme.primary
            linePaint.strokeWidth = (chartH / 55f).coerceIn(1.5f, 2.6f)
            canvas.drawPath(tracePath, linePaint)

            // 4. 最右端最新一點圓點
            val latest = chart.points.lastOrNull()
            if (latest != null) {
                val dotR = (chartH / 28f).coerceIn(3f, 6f)
                val dotCx = (plotRight - bw * 0.5f).coerceAtMost(plotRight - dotR - 1f)
                val dotCy = yOf(latest.yFraction).coerceIn(plotTop + dotR, plotBottom - dotR)
                fillPaint.color = latest.zone?.colorArgb ?: theme.primary
                canvas.drawCircle(dotCx, dotCy, dotR, fillPaint)
                strokePaint.color = theme.primary
                strokePaint.strokeWidth = (dotR * 0.45f).coerceAtLeast(1.3f)
                canvas.drawCircle(dotCx, dotCy, dotR, strokePaint)
            }

            // 5. 右側區間標籤（Z2、Z3...），附細色條方便一眼辨識縮放到哪幾區
            if (hasBands) {
                val maxLabelSize = (chartH * 0.16f).coerceIn(13f, 22f)
                val axisGap = 2f
                val accentW = 3f
                val accentLeft = plotRight + axisGap
                val labelCx = accentLeft + accentW + (right - (accentLeft + accentW)) * 0.5f
                boldText.textAlign = Paint.Align.CENTER
                boldText.letterSpacing = 0f
                boldText.textScaleX = 1f
                boldText.color = theme.axisLabel
                for (band in chart.bands) {
                    val yTop = yOf(band.topFraction)
                    val yBot = yOf(band.bottomFraction)
                    val bandH = yBot - yTop
                    // 色帶左緣細色標（與右側最後一根柱子隔開 2px，黃/綠/藍等在色帶上更明確）
                    fillPaint.color = band.zone.colorArgb
                    canvas.drawRect(accentLeft, yTop + 0.5f, accentLeft + accentW, yBot - 0.5f, fillPaint)

                    val labelSize = (bandH * 0.62f).coerceIn(9.5f, maxLabelSize)
                    boldText.textSize = labelSize
                    val fm = boldText.fontMetrics
                    val baseline = (yTop + yBot) * 0.5f - (fm.ascent + fm.descent) * 0.5f
                    canvas.drawText(band.zone.label, labelCx, baseline, boldText)
                }
            }
        }

        // 6. 左上角疊加：大字 3 秒平均功率（加半透明底確保波形經過時仍清晰可讀）
        drawPowerOverlay(canvas, m, left, top, chartW, chartH)
        canvas.restore()
    }

    private fun drawPowerOverlay(
        canvas: Canvas,
        m: ZoomDashModel,
        left: Float,
        top: Float,
        chartW: Float,
        chartH: Float,
    ) {
        val validPower = m.power3sW.takeIf { m.isPowerConnected }
        val pwrStr = DashFormat.power3sText(validPower)
        val hasPower = validPower != null
        val curZone = PowerZone.of(validPower, m.ftpW)

        val margin = (chartH * 0.04f).coerceIn(3f, 7f)
        val padH = (chartH * 0.06f).coerceIn(5f, 10f)
        val padV = (chartH * 0.04f).coerceIn(3f, 7f)
        val accentW = if (curZone != null) (chartH * 0.045f).coerceIn(4f, 6f) else 0f
        val accentGap = if (curZone != null) 4f else 0f

        var pwSize = min(chartH * 0.44f, chartW * 0.165f).coerceIn(34f, 64f)
        val unitSize = (pwSize * 0.36f).coerceIn(13f, 24f)
        val unitGap = 2f
        val maxTextW = (chartW * 0.40f).coerceAtLeast(70f)

        boldText.letterSpacing = 0f
        boldText.textScaleX = 1f
        boldText.textSize = unitSize
        val unitW = boldText.measureText("W")

        valueText.textAlign = Paint.Align.LEFT
        valueText.letterSpacing = if (hasPower) -0.03f else 0.08f
        valueText.textScaleX = 1f
        valueText.textSize = pwSize
        while (valueText.measureText(pwrStr) + unitGap + unitW > maxTextW && pwSize > 24f) {
            pwSize -= 2f
            valueText.textSize = pwSize
        }

        val sampleBoundsStr = if (hasPower) pwrStr else "88"
        valueText.getTextBounds(sampleBoundsStr, 0, sampleBoundsStr.length, textBounds)
        val glyphH = textBounds.height().toFloat().coerceAtLeast(pwSize * 0.68f)
        val pwW = valueText.measureText(pwrStr)

        val pillLeft = left + margin
        val pillTop = top + margin
        val pillW = accentW + accentGap + padH + pwW + unitGap + unitW + padH
        val pillH = glyphH + padV * 2f
        val radius = (chartH * 0.06f).coerceIn(4f, 9f)

        rectF.set(pillLeft, pillTop, pillLeft + pillW, pillTop + pillH)
        fillPaint.color = withAlpha(theme.bg, 0.86f)
        canvas.drawRoundRect(rectF, radius, radius, fillPaint)

        if (curZone != null) {
            fillPaint.color = curZone.colorArgb
            rectF.set(pillLeft, pillTop, pillLeft + accentW, pillTop + pillH)
            canvas.drawRoundRect(rectF, radius * 0.6f, radius * 0.6f, fillPaint)
        }

        val textX = pillLeft + accentW + accentGap + padH
        val baseline = pillTop + pillH * 0.5f - textBounds.exactCenterY()
        valueText.color = if (hasPower) theme.primary else theme.secondary
        canvas.drawText(pwrStr, textX, baseline, valueText)

        boldText.textAlign = Paint.Align.LEFT
        boldText.letterSpacing = 0f
        boldText.textSize = unitSize
        boldText.color = if (hasPower) theme.unitText else theme.secondary
        canvas.drawText("W", textX + pwW + unitGap, baseline, boldText)
    }

    // ───────────────────────── 左下：2×2 數值格（速度、距離、坡度、單圈 NP） ─────────────────────────

    private fun drawMetricCell(
        canvas: Canvas,
        x0: Float,
        y0: Float,
        x1: Float,
        y1: Float,
        label: String,
        value: String,
        unit: String,
    ) {
        val cellW = (x1 - x0).coerceAtLeast(40f)
        val cellH = (y1 - y0).coerceAtLeast(24f)
        val showUnit = value != "--" && unit.isNotEmpty()
        val padX = (cellW * 0.045f).coerceIn(6f, 14f)

        if (cellH < 64f) {
            // 緊湊版（例如地圖上欄 474×191，每列約 40–45px）：標籤在左、大字數值＋單位靠右，同一水平中線
            val labelSize = (cellH * 0.34f).coerceIn(13f, 17f)
            val unitSize = (cellH * 0.32f).coerceIn(12f, 16f)
            val valSize = (cellH * 0.78f).coerceIn(24f, 38f)

            boldText.textAlign = Paint.Align.LEFT
            boldText.letterSpacing = 0f
            boldText.textScaleX = 1f
            boldText.textSize = labelSize
            boldText.color = theme.secondary
            val labelW = boldText.measureText(label)

            val unitGap = if (showUnit) 2f else 0f
            boldText.textSize = unitSize
            val unitW = if (showUnit) boldText.measureText(unit) else 0f

            val gap = 4f
            val availValW = (cellW - padX * 2f - labelW - gap - unitW - unitGap).coerceAtLeast(28f)

            valueText.textAlign = Paint.Align.LEFT
            valueText.letterSpacing = if (value == "--") 0.08f else -0.02f
            valueText.textScaleX = 1f
            valueText.textSize = valSize
            valueText.color = if (value == "--") theme.secondary else theme.primary
            val rawValW = valueText.measureText(value)
            val scaleX = min(1f, availValW / rawValW.coerceAtLeast(1f))
            val drawnValW = rawValW * scaleX

            val cy = (y0 + y1) * 0.5f
            valueText.getTextBounds("88", 0, 2, textBounds)
            val baseline = cy - textBounds.exactCenterY()

            boldText.textSize = labelSize
            boldText.color = theme.secondary
            val lblFm = boldText.fontMetrics
            val lblBaseline = cy - (lblFm.ascent + lblFm.descent) * 0.5f
            canvas.drawText(label, x0 + padX, lblBaseline, boldText)

            val valRightEdge = x1 - padX - unitW - unitGap
            val valLeftX = valRightEdge - drawnValW
            canvas.save()
            canvas.translate(valLeftX, baseline)
            canvas.scale(scaleX, 1f)
            canvas.drawText(value, 0f, 0f, valueText)
            canvas.restore()

            if (showUnit) {
                boldText.textSize = unitSize
                boldText.color = theme.unitText
                canvas.drawText(unit, valRightEdge + unitGap, baseline, boldText)
            }
        } else {
            // 較高版面（例如半頁 478×360..405 或全頁 480×800）：標籤在左上、特大字數值在下
            val padTop = (cellH * 0.09f).coerceIn(6f, 14f)
            val padBot = (cellH * 0.12f).coerceIn(8f, 18f)
            val labelSize = (cellH * 0.21f).coerceIn(16f, 24f)
            val unitSize = (cellH * 0.22f).coerceIn(16f, 24f)
            var valSize = (cellH * 0.56f).coerceIn(34f, 76f)

            regularText.textAlign = Paint.Align.LEFT
            regularText.letterSpacing = 0f
            regularText.textScaleX = 1f
            regularText.color = theme.secondary
            regularText.textSize = labelSize
            val lblFm = regularText.fontMetrics
            canvas.drawText(label, x0 + padX, y0 + padTop - lblFm.ascent, regularText)

            val unitGap = if (showUnit) 3f else 0f
            boldText.textAlign = Paint.Align.LEFT
            boldText.letterSpacing = 0f
            boldText.textScaleX = 1f
            boldText.textSize = unitSize
            val unitW = if (showUnit) boldText.measureText(unit) else 0f

            val availValW = (cellW - padX * 2f - unitW - unitGap).coerceAtLeast(32f)
            valueText.textAlign = Paint.Align.LEFT
            valueText.letterSpacing = if (value == "--") 0.08f else -0.02f
            valueText.textScaleX = 1f
            valueText.textSize = valSize
            while (valueText.measureText(value) > availValW && valSize > 24f) {
                valSize -= 2f
                valueText.textSize = valSize
            }
            val rawValW = valueText.measureText(value)
            val scaleX = min(1f, availValW / rawValW.coerceAtLeast(1f))
            val drawnValW = rawValW * scaleX
            valueText.color = if (value == "--") theme.secondary else theme.primary

            val baseline = y1 - padBot
            canvas.save()
            canvas.translate(x0 + padX, baseline)
            canvas.scale(scaleX, 1f)
            canvas.drawText(value, 0f, 0f, valueText)
            canvas.restore()

            if (showUnit) {
                boldText.color = theme.unitText
                boldText.textSize = unitSize
                canvas.drawText(unit, x0 + padX + drawnValW + unitGap, baseline, boldText)
            }
        }
    }

    // ───────────────────────── 右側整高一格：風向＋風速、心率、踏頻 ─────────────────────────

    private fun drawRightColumn(
        canvas: Canvas,
        m: ZoomDashModel,
        left: Float,
        top: Float,
        right: Float,
        bottom: Float,
    ) {
        val colW = (right - left).coerceAtLeast(60f)
        val colH = (bottom - top).coerceAtLeast(90f)
        val slotH = colH / 3f

        drawWindSlot(canvas, m.wind, left, top, colW, slotH)
        drawHeartRateSlot(canvas, m, left, top + slotH, colW, slotH)
        drawCadenceSlot(canvas, m.cadenceRpm, left, top + slotH * 2f, colW, slotH)
    }

    private fun drawWindSlot(
        canvas: Canvas,
        wind: RelativeWind?,
        x0: Float,
        y0: Float,
        slotW: Float,
        slotH: Float,
    ) {
        val padX = (slotW * 0.06f).coerceIn(5f, 10f)
        val cy = y0 + slotH * 0.5f

        if (wind == null) {
            // 無風資料：顯示「風 --」，不可造假
            val labelSize = (min(slotH * 0.28f, slotW * 0.16f)).coerceIn(13f, 20f)
            val valSize = (min(slotH * 0.52f, slotW * 0.30f)).coerceIn(22f, 38f)
            boldText.textAlign = Paint.Align.CENTER
            boldText.letterSpacing = 0f
            boldText.textScaleX = 1f
            boldText.color = theme.secondary
            boldText.textSize = labelSize
            val lblFm = boldText.fontMetrics
            val lblY = y0 + slotH * 0.28f - (lblFm.ascent + lblFm.descent) * 0.5f
            canvas.drawText("風", x0 + slotW * 0.5f, lblY, boldText)

            valueText.textAlign = Paint.Align.CENTER
            valueText.letterSpacing = 0.08f
            valueText.textScaleX = 1f
            valueText.color = theme.secondary
            valueText.textSize = valSize
            valueText.getTextBounds("88", 0, 2, textBounds)
            canvas.drawText("--", x0 + slotW * 0.5f, y0 + slotH * 0.68f - textBounds.exactCenterY(), valueText)
            return
        }

        val col = windColor(wind.kind)
        val spdStr = wind.speedMps?.let { String.format(Locale.ROOT, "%.1f", it) } ?: "--"

        if (slotH >= 96f) {
            // 較高版面：上方較大風向圓箭頭、下方大字風速＋風向短標
            val radius = min(slotH * 0.23f, slotW * 0.25f).coerceIn(18f, 28f)
            val arrowCy = y0 + slotH * 0.29f
            drawWindArrowBadge(
                canvas = canvas,
                cx = x0 + slotW * 0.5f,
                cy = arrowCy,
                radius = radius,
                blowToScreenDeg = wind.blowToScreenDeg,
                color = col,
                ringPaint = ringPaint,
                fillPaint = fillPaint,
                path = arrowPath,
            )

            val valSize = (min(slotH * 0.28f, slotW * 0.31f)).coerceIn(26f, 40f)
            val subSize = (valSize * 0.40f).coerceIn(12f, 17f)
            val availW = (slotW - padX * 2f).coerceAtLeast(40f)
            valueText.textAlign = Paint.Align.CENTER
            valueText.letterSpacing = -0.02f
            valueText.textScaleX = 1f
            valueText.color = col
            valueText.textSize = valSize
            val rawW = valueText.measureText(spdStr)
            val scaleX = min(1f, availW / rawW.coerceAtLeast(1f))
            valueText.getTextBounds("88", 0, 2, textBounds)
            val valBaseline = y0 + slotH * 0.67f - textBounds.exactCenterY()
            canvas.save()
            canvas.translate(x0 + slotW * 0.5f, valBaseline)
            canvas.scale(scaleX, 1f)
            canvas.drawText(spdStr, 0f, 0f, valueText)
            canvas.restore()

            boldText.textAlign = Paint.Align.CENTER
            boldText.letterSpacing = 0f
            boldText.textScaleX = 1f
            boldText.color = col
            boldText.textSize = subSize
            val subLabel = if (wind.speedMps != null) "${wind.kind.shortLabel} m/s" else wind.kind.fullLabel
            val subFm = boldText.fontMetrics
            canvas.drawText(subLabel, x0 + slotW * 0.5f, y0 + slotH * 0.90f - (subFm.ascent + subFm.descent) * 0.5f, boldText)
        } else {
            // 緊湊版（地圖上欄 474×191）：左側風向圓箭頭、右側大字風速＋下方小字「逆/順/側」
            val radius = min(slotH * 0.34f, slotW * 0.17f).coerceIn(13f, 22f)
            val arrowCx = x0 + padX + radius
            drawWindArrowBadge(
                canvas = canvas,
                cx = arrowCx,
                cy = cy,
                radius = radius,
                blowToScreenDeg = wind.blowToScreenDeg,
                color = col,
                ringPaint = ringPaint,
                fillPaint = fillPaint,
                path = arrowPath,
            )

            val textLeft = arrowCx + radius + 4f
            val availW = (x0 + slotW - padX - textLeft).coerceAtLeast(28f)
            val textCx = textLeft + availW * 0.5f

            val valSize = (min(slotH * 0.46f, slotW * 0.27f)).coerceIn(20f, 32f)
            valueText.textAlign = Paint.Align.CENTER
            valueText.letterSpacing = -0.02f
            valueText.textScaleX = 1f
            valueText.color = col
            valueText.textSize = valSize
            val rawW = valueText.measureText(spdStr)
            val scaleX = min(1f, availW / rawW.coerceAtLeast(1f))
            valueText.getTextBounds("88", 0, 2, textBounds)
            val valBaseline = y0 + slotH * 0.35f - textBounds.exactCenterY()
            canvas.save()
            canvas.translate(textCx, valBaseline)
            canvas.scale(scaleX, 1f)
            canvas.drawText(spdStr, 0f, 0f, valueText)
            canvas.restore()

            val subSize = (slotH * 0.21f).coerceIn(11f, 14f)
            boldText.textAlign = Paint.Align.CENTER
            boldText.letterSpacing = 0f
            boldText.textScaleX = 1f
            boldText.color = col
            boldText.textSize = subSize
            val subText = if (wind.speedMps != null) "${wind.kind.shortLabel} m/s" else wind.kind.fullLabel
            val subFm = boldText.fontMetrics
            canvas.drawText(subText, textCx, y0 + slotH * 0.78f - (subFm.ascent + subFm.descent) * 0.5f, boldText)
        }
    }

    private fun drawHeartRateSlot(
        canvas: Canvas,
        m: ZoomDashModel,
        x0: Float,
        y0: Float,
        slotW: Float,
        slotH: Float,
    ) {
        val padX = (slotW * 0.06f).coerceIn(5f, 10f)
        val hrStr = DashFormat.heartRateText(m.hrBpm)
        val hasHr = hrStr != "--"
        val hrZone = HeartRateZone.of(m.hrBpm, m.karooHrZones, m.karooMaxHr)
        val valColor = if (!hasHr) theme.secondary else (hrZone?.colorArgb(theme.isDark) ?: theme.primary)
        val heartColor = if (!hasHr) theme.secondary else (hrZone?.colorArgb(theme.isDark) ?: Color.rgb(220, 38, 38))

        if (slotH >= 96f) {
            // 較高版面：愛心圖示在上方、超大字心率置中
            val heartSize = min(slotH * 0.20f, slotW * 0.20f).coerceIn(16f, 24f)
            drawHeartIcon(canvas, x0 + slotW * 0.5f, y0 + slotH * 0.26f, heartSize, heartColor)

            val availW = (slotW - padX * 2f).coerceAtLeast(40f)
            val valSize = (min(slotH * 0.44f, slotW * 0.44f)).coerceIn(32f, 56f)
            valueText.textAlign = Paint.Align.CENTER
            valueText.letterSpacing = if (hasHr) -0.02f else 0.08f
            valueText.textScaleX = 1f
            valueText.color = valColor
            valueText.textSize = valSize
            val rawW = valueText.measureText(hrStr)
            val scaleX = min(1f, availW / rawW.coerceAtLeast(1f))
            valueText.getTextBounds("88", 0, 2, textBounds)
            val baseline = y0 + slotH * 0.66f - textBounds.exactCenterY()
            canvas.save()
            canvas.translate(x0 + slotW * 0.5f, baseline)
            canvas.scale(scaleX, 1f)
            canvas.drawText(hrStr, 0f, 0f, valueText)
            canvas.restore()
        } else {
            // 緊湊版：愛心圖示在左、大字心率置中偏右
            val cy = y0 + slotH * 0.5f
            val heartSize = min(slotH * 0.30f, slotW * 0.16f).coerceIn(14f, 20f)
            val heartGap = 4f
            val valSize = (min(slotH * 0.66f, slotW * 0.36f)).coerceIn(26f, 44f)
            val availValW = (slotW - padX * 2f - heartSize - heartGap).coerceAtLeast(36f)

            valueText.textAlign = Paint.Align.LEFT
            valueText.letterSpacing = if (hasHr) -0.02f else 0.08f
            valueText.textScaleX = 1f
            valueText.color = valColor
            valueText.textSize = valSize
            val rawW = valueText.measureText(hrStr)
            val scaleX = min(1f, availValW / rawW.coerceAtLeast(1f))
            val drawnW = rawW * scaleX
            val groupW = heartSize + heartGap + drawnW
            val groupLeft = x0 + (slotW - groupW) * 0.5f

            drawHeartIcon(canvas, groupLeft + heartSize * 0.5f, cy, heartSize, heartColor)

            valueText.getTextBounds("88", 0, 2, textBounds)
            val baseline = cy - textBounds.exactCenterY()
            canvas.save()
            canvas.translate(groupLeft + heartSize + heartGap, baseline)
            canvas.scale(scaleX, 1f)
            canvas.drawText(hrStr, 0f, 0f, valueText)
            canvas.restore()
        }
    }

    private fun drawCadenceSlot(
        canvas: Canvas,
        cadenceRpm: Int?,
        x0: Float,
        y0: Float,
        slotW: Float,
        slotH: Float,
    ) {
        val padX = (slotW * 0.06f).coerceIn(5f, 10f)
        val cadStr = DashFormat.cadenceText(cadenceRpm)
        val hasCad = cadStr != "--"
        val valColor = if (hasCad) theme.primary else theme.secondary

        if (slotH >= 96f) {
            val labelSize = (min(slotH * 0.17f, slotW * 0.16f)).coerceIn(14f, 20f)
            boldText.textAlign = Paint.Align.CENTER
            boldText.letterSpacing = 0f
            boldText.textScaleX = 1f
            boldText.color = theme.secondary
            boldText.textSize = labelSize
            val lblFm = boldText.fontMetrics
            canvas.drawText("踏頻", x0 + slotW * 0.5f, y0 + slotH * 0.24f - (lblFm.ascent + lblFm.descent) * 0.5f, boldText)

            val availW = (slotW - padX * 2f).coerceAtLeast(40f)
            val valSize = (min(slotH * 0.44f, slotW * 0.44f)).coerceIn(32f, 56f)
            valueText.textAlign = Paint.Align.CENTER
            valueText.letterSpacing = if (hasCad) -0.02f else 0.08f
            valueText.textScaleX = 1f
            valueText.color = valColor
            valueText.textSize = valSize
            val rawW = valueText.measureText(cadStr)
            val scaleX = min(1f, availW / rawW.coerceAtLeast(1f))
            valueText.getTextBounds("88", 0, 2, textBounds)
            val baseline = y0 + slotH * 0.62f - textBounds.exactCenterY()
            canvas.save()
            canvas.translate(x0 + slotW * 0.5f, baseline)
            canvas.scale(scaleX, 1f)
            canvas.drawText(cadStr, 0f, 0f, valueText)
            canvas.restore()

            if (hasCad) {
                boldText.color = theme.unitText
                boldText.textSize = (labelSize * 0.9f).coerceIn(12f, 18f)
                val uFm = boldText.fontMetrics
                canvas.drawText("rpm", x0 + slotW * 0.5f, y0 + slotH * 0.88f - (uFm.ascent + uFm.descent) * 0.5f, boldText)
            }
        } else {
            val cy = y0 + slotH * 0.5f
            val unitStr = if (hasCad) "rpm" else ""
            val unitSize = (slotH * 0.23f).coerceIn(11f, 15f)
            val unitGap = if (hasCad) 2f else 0f
            boldText.textAlign = Paint.Align.LEFT
            boldText.letterSpacing = 0f
            boldText.textScaleX = 1f
            boldText.textSize = unitSize
            val unitW = if (hasCad) boldText.measureText(unitStr) else 0f

            val valSize = (min(slotH * 0.66f, slotW * 0.36f)).coerceIn(26f, 44f)
            val availValW = (slotW - padX * 2f - unitW - unitGap).coerceAtLeast(36f)
            valueText.textAlign = Paint.Align.LEFT
            valueText.letterSpacing = if (hasCad) -0.02f else 0.08f
            valueText.textScaleX = 1f
            valueText.color = valColor
            valueText.textSize = valSize
            val rawW = valueText.measureText(cadStr)
            val scaleX = min(1f, availValW / rawW.coerceAtLeast(1f))
            val drawnW = rawW * scaleX

            val groupW = drawnW + unitGap + unitW
            val groupLeft = x0 + (slotW - groupW) * 0.5f
            valueText.getTextBounds("88", 0, 2, textBounds)
            val baseline = cy - textBounds.exactCenterY()

            canvas.save()
            canvas.translate(groupLeft, baseline)
            canvas.scale(scaleX, 1f)
            canvas.drawText(cadStr, 0f, 0f, valueText)
            canvas.restore()

            if (hasCad) {
                boldText.color = theme.unitText
                canvas.drawText(unitStr, groupLeft + drawnW + unitGap, baseline, boldText)
            }
        }
    }

    /** 向量愛心圖示（不依賴字型 emoji，確保實機與 JVM 截圖一致）。 */
    private fun drawHeartIcon(canvas: Canvas, cx: Float, cy: Float, size: Float, color: Int) {
        val r = size * 0.5f
        heartPath.reset()
        heartPath.moveTo(cx, cy + r * 0.85f)
        heartPath.cubicTo(
            cx - r * 1.15f, cy + r * 0.15f,
            cx - r * 1.15f, cy - r * 0.85f,
            cx, cy - r * 0.32f,
        )
        heartPath.cubicTo(
            cx + r * 1.15f, cy - r * 0.85f,
            cx + r * 1.15f, cy + r * 0.15f,
            cx, cy + r * 0.85f,
        )
        heartPath.close()
        fillPaint.color = color
        canvas.drawPath(heartPath, fillPaint)
    }

    // ───────────────────────── 最下方活動狀態細條 ─────────────────────────

    private fun drawAlertStrip(
        canvas: Canvas,
        alert: StatusAlert,
        topY: Float,
        width: Float,
        height: Float,
    ) {
        val bgColor = when (alert.tone) {
            StatusTone.ERROR -> theme.statusError
            StatusTone.WARN -> theme.statusWarn
            else -> theme.badgeBg
        }
        val fgColor = when (alert.tone) {
            StatusTone.ERROR -> Color.WHITE
            StatusTone.WARN -> Color.rgb(17, 17, 17)
            else -> theme.primary
        }
        fillPaint.color = bgColor
        canvas.drawRect(0f, topY, width, topY + height, fillPaint)

        boldText.textAlign = Paint.Align.CENTER
        boldText.letterSpacing = 0f
        boldText.textScaleX = 1f
        boldText.color = fgColor
        boldText.textSize = (height * 0.68f).coerceIn(12f, 20f)
        val fm = boldText.fontMetrics
        val baseline = topY + height * 0.5f - (fm.ascent + fm.descent) * 0.5f
        val clipped = TextUtils.ellipsize(alert.text, boldText, (width - 12f).coerceAtLeast(40f), TextUtils.TruncateAt.END).toString()
        canvas.drawText(clipped, width * 0.5f, baseline, boldText)
    }
}
