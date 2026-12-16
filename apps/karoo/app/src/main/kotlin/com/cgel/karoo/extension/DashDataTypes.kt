package com.cgel.karoo.extension

import android.content.Context
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Typeface
import android.text.TextPaint
import android.text.TextUtils
import android.util.Log
import android.widget.RemoteViews
import com.cgel.karoo.AppGraph
import com.cgel.karoo.BuildConfig
import com.cgel.karoo.R
import com.cgel.karoo.core.ChatLeftStripe
import com.cgel.karoo.core.ChatRowStyling
import com.cgel.karoo.core.ChatSenderBg
import com.cgel.karoo.core.CombinedDashLayout
import com.cgel.karoo.core.DashChatItem
import com.cgel.karoo.core.DashChatMessage
import com.cgel.karoo.core.DashFormat
import com.cgel.karoo.core.DashStatusBar
import com.cgel.karoo.core.PowerTraceBuffer
import com.cgel.karoo.core.PowerZone
import com.cgel.karoo.core.RelativeWind
import com.cgel.karoo.core.SessionState
import com.cgel.karoo.core.StatusAlert
import com.cgel.karoo.core.StatusTone
import com.cgel.karoo.core.WindKind
import io.hammerhead.karooext.extension.DataTypeImpl
import io.hammerhead.karooext.internal.ViewEmitter
import io.hammerhead.karooext.models.UpdateGraphicConfig
import io.hammerhead.karooext.models.ViewConfig
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

internal data class DashTheme(
    val isDark: Boolean,
    val bg: Int,
    val primary: Int,
    val secondary: Int,
    val subText: Int,
    val unitText: Int,
    val divider: Int,
    val gridBorder: Int,
    val dashedGrid: Int,
    val axisLabel: Int,
    val badgeBg: Int,
    val statusOk: Int,
    val statusWarn: Int,
    val statusError: Int,
    val chatRiderBg: Int,
    val chatHostBg: Int,
    val chatSpectatorBg: Int,
    val chatNewStripe: Int,
    val chatMechStripe: Int,
    val chatMechText: Int,
) {
    companion object {
        fun dark(): DashTheme = DashTheme(
            isDark = true,
            bg = Color.BLACK,
            primary = Color.WHITE,
            secondary = Color.rgb(170, 170, 170),
            subText = Color.rgb(170, 170, 170),
            unitText = Color.rgb(187, 187, 187),
            divider = Color.rgb(55, 65, 81),
            gridBorder = Color.rgb(85, 85, 85),
            dashedGrid = Color.rgb(136, 136, 136),
            axisLabel = Color.rgb(221, 221, 221),
            badgeBg = Color.rgb(31, 41, 55),
            statusOk = Color.rgb(74, 222, 128),
            statusWarn = Color.rgb(245, 158, 11),
            statusError = Color.rgb(220, 38, 38),
            chatRiderBg = Color.rgb(30, 58, 95),
            chatHostBg = Color.rgb(102, 48, 16),
            chatSpectatorBg = Color.rgb(17, 24, 39),
            chatNewStripe = Color.rgb(250, 204, 21),
            chatMechStripe = Color.rgb(248, 113, 113),
            chatMechText = Color.rgb(254, 202, 202),
        )

        fun light(): DashTheme = DashTheme(
            isDark = false,
            bg = Color.WHITE,
            primary = Color.rgb(17, 17, 17),
            secondary = Color.rgb(85, 85, 85),
            subText = Color.rgb(102, 102, 102),
            unitText = Color.rgb(68, 68, 68),
            divider = Color.rgb(209, 213, 219),
            gridBorder = Color.rgb(17, 17, 17),
            dashedGrid = Color.rgb(85, 85, 85),
            axisLabel = Color.rgb(51, 51, 51),
            badgeBg = Color.rgb(243, 244, 246),
            statusOk = Color.rgb(22, 163, 74),
            statusWarn = Color.rgb(245, 158, 11),
            statusError = Color.rgb(220, 38, 38),
            chatRiderBg = Color.rgb(219, 234, 254),
            chatHostBg = Color.rgb(254, 215, 170),
            chatSpectatorBg = Color.WHITE,
            chatNewStripe = Color.rgb(234, 179, 8),
            chatMechStripe = Color.rgb(220, 38, 38),
            chatMechText = Color.rgb(185, 28, 28),
        )

        fun of(context: Context): DashTheme {
            val night = (context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
                Configuration.UI_MODE_NIGHT_YES
            return if (night) dark() else light()
        }
    }
}

/** 依 ViewConfig 算出安全的 Bitmap 像素大小（維持比例並限制總像素 ≤ 180k，避免 RemoteViews IPC 過大）。 */
private fun bitmapSizeFor(config: ViewConfig): Pair<Int, Int> {
    val rawW = config.viewSize.first.coerceAtLeast(120)
    val rawH = config.viewSize.second.coerceAtLeast(64)
    val maxPixels = 180_000.0
    val pixels = rawW.toDouble() * rawH.toDouble()
    if (pixels <= maxPixels) return rawW to rawH
    val scale = sqrt(maxPixels / pixels)
    return (rawW * scale).roundToInt().coerceAtLeast(120) to (rawH * scale).roundToInt().coerceAtLeast(64)
}

private fun windColor(kind: WindKind): Int = when (kind) {
    WindKind.HEADWIND -> Color.rgb(211, 47, 47)
    WindKind.TAILWIND -> Color.rgb(22, 163, 74)
    WindKind.CROSSWIND -> Color.rgb(217, 119, 6)
}

private fun withAlpha(argb: Int, alphaFraction: Float): Int {
    val a = (alphaFraction.coerceIn(0f, 1f) * 255f).roundToInt()
    return Color.argb(a, Color.red(argb), Color.green(argb), Color.blue(argb))
}

/**
 * 畫圓框風向箭頭（對齊 mockup-ecg.html）：
 * [blowToScreenDeg] = 0° 向上（順風往前吹）、180° 向下（逆風迎面吹）。
 */
private fun drawWindArrowBadge(
    canvas: Canvas,
    cx: Float,
    cy: Float,
    radius: Float,
    blowToScreenDeg: Double,
    color: Int,
    ringPaint: Paint,
    fillPaint: Paint,
    path: Path,
) {
    // 外圈細圓環（透明度 0.35）
    ringPaint.color = withAlpha(color, 0.35f)
    ringPaint.strokeWidth = (radius * 0.11f).coerceAtLeast(1.2f)
    canvas.drawCircle(cx, cy, radius * 0.90f, ringPaint)

    // 箭頭形狀：0° 時尖頭朝上 (0, -0.75r)，旋轉 blowToScreenDeg 後 180° 朝下（正逆風）
    val u = radius / 20f
    path.reset()
    path.moveTo(0f, -15f * u)
    path.lineTo(-9f * u, -1f * u)
    path.lineTo(-3.5f * u, -1f * u)
    path.lineTo(-3.5f * u, 14f * u)
    path.lineTo(3.5f * u, 14f * u)
    path.lineTo(3.5f * u, -1f * u)
    path.lineTo(9f * u, -1f * u)
    path.close()

    fillPaint.color = color
    canvas.save()
    canvas.translate(cx, cy)
    canvas.rotate(blowToScreenDeg.toFloat())
    canvas.drawPath(path, fillPaint)
    canvas.restore()
}

/** 畫迷你向量碼錶圖示（避免不同 Android 字型缺 emoji）。 */
private fun drawStopwatchIcon(
    canvas: Canvas,
    cx: Float,
    cy: Float,
    radius: Float,
    strokePaint: Paint,
) {
    val sw = (radius * 0.22f).coerceAtLeast(1.4f)
    strokePaint.strokeWidth = sw
    // 錶身圓圈
    canvas.drawCircle(cx, cy + radius * 0.10f, radius * 0.78f, strokePaint)
    // 頂部按把
    canvas.drawLine(cx - radius * 0.32f, cy - radius * 0.88f, cx + radius * 0.32f, cy - radius * 0.88f, strokePaint)
    canvas.drawLine(cx, cy - radius * 0.88f, cx, cy - radius * 0.68f, strokePaint)
    // 指針（指向 12 點與 2 點）
    val bodyCy = cy + radius * 0.10f
    canvas.drawLine(cx, bodyCy, cx, bodyCy - radius * 0.44f, strokePaint)
    canvas.drawLine(cx, bodyCy, cx + radius * 0.34f, bodyCy + radius * 0.14f, strokePaint)
}

private fun stateFallbackLabel(state: SessionState): String? = when (state) {
    SessionState.Unpaired -> "未配對"
    is SessionState.Ended -> "活動已結束"
    is SessionState.Finished -> "已完成約騎"
    is SessionState.Rejected -> "需重新配對"
    else -> null
}

/** 產生預覽／截圖測試用的 90 秒假功率序列（與 mockup-ecg.html 同演算法）。 */
internal fun previewPowerSeries(sprint: Boolean = false): List<Double> {
    var seed = if (sprint) 7L else 3L
    fun rnd(): Double {
        seed = (seed * 16807L) % 2147483647L
        return seed.toDouble() / 2147483647.0
    }
    return List(PowerTraceBuffer.DEFAULT_SECONDS) { t ->
        val base = if (sprint) {
            when {
                t < 60 -> 205.0
                t < 72 -> 205.0 + (t - 60) * 16.0
                else -> 395.0 - (t - 72) * 2.0
            }
        } else {
            when {
                t < 25 -> 175.0
                t < 40 -> 175.0 + (t - 25) * 4.5
                else -> 242.0
            }
        }
        maxOf(40.0, (base + (rnd() - 0.5) * 45.0 + sin(t / 4.0) * 10.0).roundToInt().toDouble())
    }
}

// ───────────────────────── 1. 聊天（dash-chat） ─────────────────────────

/**
 * 聊天欄位：依欄位高度顯示最新 1–5 則訊息（最新在最上面），新訊息黃底 30 秒，機械故障紅底醒目。
 */
class DashChatDataType(
    extension: String,
    private val graph: AppGraph,
) : DataTypeImpl(extension, TYPE_ID) {

    override fun startView(context: Context, config: ViewConfig, emitter: ViewEmitter) {
        emitter.onNext(UpdateGraphicConfig(showHeader = false))
        val (w, h) = bitmapSizeFor(config)
        val theme = DashTheme.of(context)

        if (config.preview) {
            val now = System.currentTimeMillis()
            val sample = listOf(
                DashChatItem(
                    DashChatMessage("p1", now - 240_000, "host", "主辦人", "風櫃嘴下坡濕滑，請減速", null),
                    receivedAt = now - 240_000,
                    highlightUntil = 0L,
                ),
                DashChatItem(
                    DashChatMessage("p2", now - 120_000, "spectator", "小美", "衝啊 剩 2 公里登頂", null),
                    receivedAt = now - 120_000,
                    highlightUntil = 0L,
                ),
                DashChatItem(
                    DashChatMessage("p3", now - 5_000, "rider", "阿明", "前面 7-11 補給，等你們！", null),
                    receivedAt = now - 5_000,
                    highlightUntil = now + 25_000,
                ),
            )
            val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.RGB_565)
            try {
                ChatRenderer(w, h, theme).draw(
                    Canvas(bitmap),
                    sample,
                    now,
                    selfRiderName = "阿明",
                    fallback = null,
                )
                val rv = RemoteViews(context.packageName, R.layout.field_image)
                rv.setImageViewBitmap(R.id.field_image, bitmap)
                emitter.updateView(rv)
            } finally {
                bitmap.recycle()
            }
            return
        }

        val job = graph.scope.launch {
            val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.RGB_565)
            val canvas = Canvas(bitmap)
            val renderer = ChatRenderer(w, h, theme)
            try {
                while (isActive) {
                    val now = System.currentTimeMillis()
                    val state = graph.session.state.value
                    val fallback = stateFallbackLabel(state)
                    val items = if (fallback == null) graph.dashPoller.chatHistory.value else emptyList()
                    val selfName = graph.session.pairing?.rider?.name
                    renderer.draw(canvas, items, now, selfRiderName = selfName, fallback = fallback)
                    val rv = RemoteViews(context.packageName, R.layout.field_image)
                    rv.setImageViewBitmap(R.id.field_image, bitmap)
                    emitter.updateView(rv)
                    delay(1_000L)
                }
            } finally {
                bitmap.recycle()
            }
        }
        emitter.setCancellable { job.cancel() }
    }

    companion object {
        const val TYPE_ID = "dash-chat"
    }
}

private class ChatRenderer(
    private val w: Int,
    private val h: Int,
    private val theme: DashTheme,
) {
    private val rowBg = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val stripePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val dividerPaint = Paint().apply {
        color = theme.divider
        strokeWidth = 1f
    }
    private val namePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        color = theme.primary
        typeface = Typeface.DEFAULT
    }
    private val bodyPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        color = theme.primary
        typeface = Typeface.DEFAULT
    }
    private val timePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = theme.secondary
        typeface = Typeface.DEFAULT
        textAlign = Paint.Align.RIGHT
    }
    private val emptyPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = theme.secondary
        typeface = Typeface.DEFAULT
        textAlign = Paint.Align.CENTER
    }
    private val timeFormat = SimpleDateFormat("HH:mm", Locale.getDefault())

    fun draw(canvas: Canvas, items: List<DashChatItem>, nowMs: Long, selfRiderName: String?, fallback: String?) {
        canvas.drawColor(theme.bg)
        val stripeW = 8f
        val leftPad = stripeW + 6f
        val rightPad = 8f

        if (fallback != null || items.isEmpty()) {
            val msg = fallback ?: "尚無聊天訊息"
            emptyPaint.textSize = (min(w, h) * 0.20f).coerceIn(14f, 24f)
            canvas.drawText(msg, w * 0.5f, h * 0.5f + emptyPaint.textSize * 0.35f, emptyPaint)
            return
        }

        // 依高度決定顯示幾則（最多 5 則），最新在最上方
        val minRowH = if (h < 100) h.toFloat() else 42f
        val maxRows = (h / minRowH).toInt().coerceIn(1, 5)
        val visible = items.asReversed().take(maxRows)
        val rowH = h.toFloat() / visible.size

        val showTime = w >= 240 && rowH >= 36f
        val textSize = when {
            visible.size == 1 && h < 100 -> (h * 0.30f).coerceIn(15f, 24f)
            rowH >= 64f -> 20f
            rowH >= 48f -> 17f
            else -> 15f
        }
        namePaint.textSize = textSize
        bodyPaint.textSize = textSize
        timePaint.textSize = (textSize * 0.78f).coerceAtLeast(11f)
        val timeReserved = if (showTime) timePaint.measureText("00:00") + 10f else 0f

        visible.forEachIndexed { idx, item ->
            val top = idx * rowH
            val bottom = top + rowH
            val msg = item.message
            val style = ChatRowStyling.resolve(msg, selfRiderName, item.isHighlighted(nowMs))

            // 依發話者底色區分：車手淺藍、主辦人淺橘、觀眾白底
            rowBg.color = when (style.background) {
                ChatSenderBg.RIDER_BLUE -> theme.chatRiderBg
                ChatSenderBg.HOST_ORANGE -> theme.chatHostBg
                ChatSenderBg.SPECTATOR_WHITE -> theme.chatSpectatorBg
            }
            canvas.drawRect(0f, top, w.toFloat(), bottom, rowBg)

            // 左側粗線：機械故障紅線、新訊息黃線
            when (style.leftStripe) {
                ChatLeftStripe.MECHANICAL_RED -> {
                    stripePaint.color = theme.chatMechStripe
                    canvas.drawRect(0f, top, stripeW, bottom, stripePaint)
                }
                ChatLeftStripe.NEW_YELLOW -> {
                    stripePaint.color = theme.chatNewStripe
                    canvas.drawRect(0f, top, stripeW, bottom, stripePaint)
                }
                ChatLeftStripe.NONE -> Unit
            }

            if (idx > 0) {
                canvas.drawLine(0f, top, w.toFloat(), top, dividerPaint)
            }

            val sender = if (msg.kind == "spectator") "${msg.nickname}(觀)" else msg.nickname
            val textColor = if (style.mechanicalText) theme.chatMechText else theme.primary
            namePaint.color = textColor
            namePaint.typeface = if (style.boldName) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
            namePaint.isFakeBoldText = style.boldName
            bodyPaint.color = textColor

            val availW = (w - leftPad - rightPad - timeReserved).coerceAtLeast(40f)
            val canTwoLines = rowH >= textSize * 2.55f

            if (canTwoLines) {
                val line1Y = top + rowH * 0.40f
                val line2Y = top + rowH * 0.80f
                val nameStr = TextUtils.ellipsize(sender, namePaint, availW, TextUtils.TruncateAt.END).toString()
                val bodyStr = TextUtils.ellipsize(msg.text, bodyPaint, w - leftPad - rightPad, TextUtils.TruncateAt.END).toString()
                canvas.drawText(nameStr, leftPad, line1Y, namePaint)
                if (showTime) {
                    canvas.drawText(timeFormat.format(Date(msg.sentAt)), w - rightPad, line1Y, timePaint)
                }
                canvas.drawText(bodyStr, leftPad, line2Y, bodyPaint)
            } else {
                val baseline = top + rowH * 0.5f + textSize * 0.35f
                val namePrefix = "$sender "
                val nameW = namePaint.measureText(namePrefix).coerceAtMost(availW * 0.45f)
                val nameClipped = TextUtils.ellipsize(namePrefix, namePaint, nameW, TextUtils.TruncateAt.END).toString()
                val actualNameW = namePaint.measureText(nameClipped)
                canvas.drawText(nameClipped, leftPad, baseline, namePaint)

                val bodyAvail = (availW - actualNameW).coerceAtLeast(24f)
                val bodyClipped = TextUtils.ellipsize(msg.text, bodyPaint, bodyAvail, TextUtils.TruncateAt.END).toString()
                canvas.drawText(bodyClipped, leftPad + actualNameW, baseline, bodyPaint)

                if (showTime) {
                    canvas.drawText(timeFormat.format(Date(msg.sentAt)), w - rightPad, baseline, timePaint)
                }
            }
        }
    }
}

// ───────────────────────── 2. 整合儀表板（dash-combined） ─────────────────────────

/**
 * 整合儀表板欄位（「約騎儀表板」）：
 * 依格子高度與寬度自動切換版面（[CombinedDashLayout]）：
 * - [CombinedDashLayout.TALL]：全頁版 — 標頭（3 秒功率＋區間色塊與上下限）+ 90 秒心電圖式功率走勢圖 + 2×2 四格（速度與風向、踏頻、心率、坡度）+ 底部三欄（單圈 NP、總距離、單圈時間）
 * - [CombinedDashLayout.COMPACT_HALF]：半頁版 — 精簡標頭 + 走勢圖 + 速度／踏頻／心率排 + 風／坡度／總距離／單圈 NP（＋單圈時間）排
 * - [CombinedDashLayout.MAP_QUARTER]：地圖頁上方 1/4 — 功率與走勢並排，下面兩排指標使用橫排標籤
 * - [CombinedDashLayout.SINGLE_LINE]：極矮／窄格單行精簡文字（例：245W 32.4 1.2% 逆4.2）
 */
class CombinedDashDataType(
    extension: String,
    private val graph: AppGraph,
) : DataTypeImpl(extension, TYPE_ID) {

    override fun startView(context: Context, config: ViewConfig, emitter: ViewEmitter) {
        emitter.onNext(UpdateGraphicConfig(showHeader = false))
        val (w, h) = bitmapSizeFor(config)
        val layout = CombinedDashLayout.select(config.viewSize.first, config.viewSize.second)
        val theme = DashTheme.of(context)

        if (BuildConfig.DEBUG) {
            Log.i(
                AppGraph.TAG,
                "dash-combined startView grid=${config.gridSize} view=${config.viewSize} bmp=${w}x${h} preview=${config.preview} layout=$layout",
            )
        }

        if (config.preview) {
            val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.RGB_565)
            try {
                val now = System.currentTimeMillis()
                val trace = previewPowerSeries(sprint = false)
                val samplePairing = graph.session.pairing ?: com.cgel.karoo.core.Pairing(
                    serverUrl = "",
                    eventId = "preview",
                    riderToken = "",
                    rider = com.cgel.karoo.core.Rider("r1", "preview", "車手", "a1", "#2563eb", 70.0, 250.0, true, true, true, 0L),
                    event = com.cgel.karoo.core.RideEvent("preview", "約騎", startsAt = 0L, endsAt = Long.MAX_VALUE, status = com.cgel.karoo.core.EventStatus.LIVE),
                )
                val previewState = SessionState.Uploading(
                    pairing = samplePairing,
                    pending = 0,
                    offline = false,
                    lastAcceptedAt = now - 5_000L,
                    dropped = 0L,
                )
                CombinedDashRenderer(w, h, layout, theme).draw(
                    Canvas(bitmap),
                    CombinedDashModel(
                        nowMs = now,
                        sessionState = previewState,
                        hrBpm = 162,
                        cadenceRpm = 88,
                        distanceM = 42_700.0,
                        power3sW = trace.last(),
                        powerTrace = trace,
                        isPowerConnected = true,
                        ftpW = 250.0,
                        lapNpW = 231.0,
                        lapElapsedTimeMs = (12 * 60 + 48) * 1_000L,
                        speedMps = 28.4 / 3.6,
                        gradePct = 6.5,
                        wind = RelativeWind(WindKind.HEADWIND, 15.0, 195.0, 4.2, 6.0),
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
            val renderer = CombinedDashRenderer(w, h, layout, theme)
            try {
                while (isActive) {
                    val now = System.currentTimeMillis()
                    val state = graph.session.state.value
                    val live = graph.dashMetrics.snapshot(now)
                    val dash = graph.dashPoller.latest.value?.dash
                    // 區間一律採用車手在 Karoo 設定檔的 FTP；沒有設定就留 null，不填假 FTP
                    val ftp = live.karooFtpW?.takeIf { it > 0.0 }
                    val speedKph = live.speedMps?.let { it * 3.6 }
                    val wind = RelativeWind.compute(dash?.wind, live.headingDeg, speedKph)

                    renderer.draw(
                        canvas,
                        CombinedDashModel(
                            nowMs = now,
                            sessionState = state,
                            hrBpm = live.hrBpm,
                            cadenceRpm = live.cadenceRpm,
                            distanceM = live.distanceM,
                            power3sW = live.power3sW,
                            powerTrace = live.powerTrace,
                            isPowerConnected = live.isPowerConnected,
                            ftpW = ftp,
                            lapNpW = live.lapNpW,
                            lapElapsedTimeMs = live.lapElapsedTimeMs,
                            speedMps = live.speedMps,
                            gradePct = live.gradePct,
                            wind = wind,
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
        const val TYPE_ID = "dash-combined"
    }
}

internal data class CombinedDashModel(
    val nowMs: Long,
    val sessionState: SessionState,
    val hrBpm: Int?,
    val cadenceRpm: Int?,
    val distanceM: Double?,
    val power3sW: Double?,
    val powerTrace: List<Double?>,
    val isPowerConnected: Boolean,
    val ftpW: Double?,
    val lapNpW: Double?,
    val lapElapsedTimeMs: Long?,
    val speedMps: Double?,
    val gradePct: Double?,
    val wind: RelativeWind?,
)

internal class CombinedDashRenderer(
    private val w: Int,
    private val h: Int,
    private val layout: CombinedDashLayout,
    private val theme: DashTheme,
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
    private val ringPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
    }
    private val clockPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
    }
    private val boldText = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        color = theme.primary
        typeface = boldTypeface
    }
    private val regularText = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        color = theme.secondary
        typeface = regularTypeface
    }
    private val mapValue by lazy {
        TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            typeface = boldTypeface
            isFakeBoldText = true
        }
    }
    private val tracePath = Path()
    private val arrowPath = Path()
    private val rectF = RectF()
    private val textBounds = android.graphics.Rect()

    fun draw(canvas: Canvas, m: CombinedDashModel) {
        canvas.drawColor(theme.bg)
        when (layout) {
            CombinedDashLayout.SINGLE_LINE -> drawSingleLine(canvas, m)
            CombinedDashLayout.MAP_QUARTER -> drawMapQuarter(canvas, m)
            CombinedDashLayout.COMPACT_HALF -> drawHalfPage(canvas, m)
            CombinedDashLayout.TALL -> drawFullPage(canvas, m)
        }
    }

    // ───────────────────────── 單行精簡模式 ─────────────────────────

    private fun drawSingleLine(canvas: Canvas, m: CombinedDashModel) {
        val pad = 6f
        val line = DashFormat.combinedSingleLine(m.power3sW, m.speedMps, m.gradePct, m.wind)
        val availW = (w - pad * 2f).coerceAtLeast(40f)
        var size = (h * 0.44f).coerceIn(13f, 28f)
        boldText.textAlign = Paint.Align.CENTER
        boldText.color = theme.primary
        boldText.letterSpacing = 0f
        boldText.textSize = size
        while (boldText.measureText(line) > availW && size > 11f) {
            size -= 1f
            boldText.textSize = size
        }
        val clipped = TextUtils.ellipsize(line, boldText, availW, TextUtils.TruncateAt.END).toString()
        val fm = boldText.fontMetrics
        val baseline = h * 0.5f - (fm.ascent + fm.descent) * 0.5f
        canvas.drawText(clipped, w * 0.5f, baseline, boldText)
    }

    // 地圖頁上方 1/4。以 474 px 寬排版，高度變動時只調整列高，不縮小字級。
    private fun drawMapQuarter(canvas: Canvas, m: CombinedDashModel) {
        canvas.save()
        canvas.scale(w / 474f, 1f)
        val topH = (h * 63f / 191f).coerceAtLeast(60f).roundToInt().toFloat()
        val splitY = ((h + topH) / 2f).roundToInt().toFloat()
        borderPaint.strokeWidth = 2f
        canvas.drawLine(118f, 0f, 118f, topH, borderPaint)
        canvas.drawLine(0f, topH - 1f, 474f, topH - 1f, borderPaint)
        canvas.drawLine(237f, topH, 237f, splitY, borderPaint)
        canvas.drawLine(0f, splitY - 1f, 474f, splitY - 1f, borderPaint)
        canvas.drawLine(199f, splitY, 199f, h.toFloat(), borderPaint)
        canvas.drawLine(336f, splitY, 336f, h.toFloat(), borderPaint)

        val power = m.power3sW.takeIf { m.isPowerConnected }
        val zone = PowerZone.of(power, m.ftpW)
        val center = (topH - 2f) / 2f
        drawMapReading(canvas, 7f, center - if (zone == null) 0f else 10f,
            DashFormat.power3sText(power), 104f, unit = "W", size = 38f)
        if (zone != null) {
            val chip = "${zone.label} ${zone.rangeText(m.ftpW, compact = true)}"
            boldText.textSize = 17f
            boldText.color = if (zone.useLightChipText) Color.WHITE else Color.rgb(17, 17, 17)
            boldText.textScaleX = min(1f, 96f / boldText.measureText(chip))
            rectF.set(7f, center + 9f, 17f + boldText.measureText(chip), center + 29f)
            fillPaint.color = zone.colorArgb
            canvas.drawRoundRect(rectF, 4f, 4f, fillPaint)
            canvas.drawText(chip, 12f, rectF.centerY() + 6f, boldText)
            boldText.textScaleX = 1f
        }

        canvas.save()
        canvas.translate(119f, 0f)
        canvas.clipRect(0f, 0f, 355f, topH - 2f)
        drawPowerTraceChart(canvas, m, 0f, topH - 2f, 1f, 1f, 1f, compact = true, borderW = 0f, width = 355f)
        canvas.restore()
        DashStatusBar.alertBanner(m.sessionState, m.nowMs)?.let { alert ->
            fillPaint.color = theme.bg
            canvas.drawCircle(464f, 10f, 8f, fillPaint)
            fillPaint.color = if (alert.tone == StatusTone.ERROR) theme.statusError else theme.statusWarn
            canvas.drawCircle(464f, 10f, 6f, fillPaint)
        }

        val mid = (topH + splitY - 2f) / 2f
        drawMapReading(canvas, 7f, mid, DashFormat.speedKphOrDash(m.speedMps), 112f, label = "速度")
        val wind = m.wind
        if (wind == null) {
            drawMapReading(canvas, 229f, mid, "--", 80f, right = true)
        } else {
            val color = windColor(wind.kind)
            val speed = wind.speedMps?.let { String.format(Locale.ROOT, "%.1f", it) } ?: "--"
            val textW = drawMapReading(canvas, 229f, mid, speed, 80f, label = wind.kind.shortLabel,
                right = true, size = 30f, labelSize = 24f, color = color)
            drawWindArrowBadge(canvas, 214f - textW, mid, 13f, wind.blowToScreenDeg,
                color, ringPaint, fillPaint, arrowPath)
        }
        drawMapReading(canvas, 245f, mid, DashFormat.cadenceText(m.cadenceRpm), 105f, label = "踏頻")
        drawMapReading(canvas, 467f, mid, DashFormat.heartRateText(m.hrBpm), 105f, label = "心率", right = true)

        val bottom = (splitY + h) / 2f
        drawMapReading(canvas, 7f, bottom, DashFormat.distanceKm1Decimal(m.distanceM), 89f, unit = "km")
        drawMapReading(canvas, 191f, bottom, DashFormat.gradeValueOrDash(m.gradePct), 89f,
            label = "坡", unit = "%", right = true)
        boldText.color = theme.unitText
        boldText.textSize = 17f
        canvas.drawText("NP", 207f, bottom + 6f, boldText)
        val np = m.lapNpW?.takeIf { it.isFinite() && it >= 0.0 }?.roundToInt()?.toString() ?: "--"
        drawMapReading(canvas, 328f, bottom, np, 92f, right = true)
        clockPaint.color = theme.unitText
        drawStopwatchIcon(canvas, 353f, bottom, 9f, clockPaint)
        drawMapReading(canvas, 467f, bottom, DashFormat.lapTimeText(m.lapElapsedTimeMs), 101f,
            right = true, size = 30f)
        canvas.restore()
    }

    /** 標籤、數值與單位共用基線。長距離、負坡度及跨小時圈時只壓窄字寬。 */
    private fun drawMapReading(
        canvas: Canvas, x: Float, cy: Float, value: String, maxWidth: Float,
        label: String = "", unit: String = "", right: Boolean = false, size: Float = 32f,
        labelSize: Float = 17f, color: Int = theme.primary,
    ): Float {
        val labelW = if (label.isEmpty()) 0f else measureBold(label, labelSize) + 4f
        val unitW = if (unit.isEmpty()) 0f else measureBold(unit, 15f) + 1f
        mapValue.color = color
        mapValue.textSize = size
        mapValue.letterSpacing = if (value == "--") 0.08f else 0f
        val valueW = mapValue.measureText(value)
        mapValue.getTextBounds("88", 0, 2, textBounds)
        val total = labelW + valueW + unitW
        val fitted = min(maxWidth, total)
        canvas.save()
        canvas.translate(if (right) x - fitted else x, cy - textBounds.exactCenterY())
        canvas.scale(fitted / total, 1f)
        if (label.isNotEmpty()) {
            boldText.color = if (color == theme.primary) theme.unitText else color
            boldText.textSize = labelSize
            canvas.drawText(label, 0f, 0f, boldText)
        }
        canvas.drawText(value, labelW, 0f, mapValue)
        if (unit.isNotEmpty()) {
            boldText.color = color
            boldText.textSize = 15f
            canvas.drawText(unit, labelW + valueW + 1f, 0f, boldText)
        }
        canvas.restore()
        return fitted
    }

    // ───────────────────────── 全頁版（參考 480×800） ─────────────────────────

    private fun drawFullPage(canvas: Canvas, m: CombinedDashModel) {
        val sx = w / 480f
        val sy = h / 800f
        val s = min(sx, sy)
        val borderW = (3f * s).coerceAtLeast(1.5f)
        borderPaint.strokeWidth = borderW

        val alert = DashStatusBar.alertBanner(m.sessionState, m.nowMs)
        val alertH = if (alert != null) 34f * sy else 0f
        val availH = h - alertH

        val headerH = availH * (140f / 800f)
        val chartH = availH * (270f / 800f)
        val tilesH = availH * (260f / 800f)
        val chartTop = headerH
        val tilesTop = chartTop + chartH
        val bottomTop = tilesTop + tilesH
        val bottomH = availH - bottomTop

        drawHeader(
            canvas = canvas,
            m = m,
            topY = 0f,
            height = headerH,
            sx = sx,
            sy = sy,
            s = s,
            compact = false,
            borderW = borderW,
        )

        drawPowerTraceChart(
            canvas = canvas,
            m = m,
            topY = chartTop,
            height = chartH,
            sx = sx,
            sy = sy,
            s = s,
            compact = false,
            borderW = borderW,
        )

        drawFullTiles(
            canvas = canvas,
            m = m,
            topY = tilesTop,
            height = tilesH,
            sx = sx,
            sy = sy,
            s = s,
            borderW = borderW,
        )

        drawFullBottomBar(
            canvas = canvas,
            m = m,
            topY = bottomTop,
            height = bottomH,
            sx = sx,
            s = s,
        )

        if (alert != null) {
            drawAlertStrip(canvas, alert, topY = availH, height = alertH, s = s)
        }
    }

    // ───────────────────────── 半頁版（參考 480×400） ─────────────────────────

    private fun drawHalfPage(canvas: Canvas, m: CombinedDashModel) {
        val sx = w / 480f
        val sy = h / 400f
        val s = min(sx, sy)
        val borderW = (3f * s).coerceAtLeast(1.5f)
        borderPaint.strokeWidth = borderW

        val alert = DashStatusBar.alertBanner(m.sessionState, m.nowMs)
        val alertH = if (alert != null) 28f * sy else 0f
        val availH = h - alertH

        val headerH = availH * (86f / 400f)
        val chartH = availH * (128f / 400f)
        val row1H = availH * (86f / 400f)
        val chartTop = headerH
        val row1Top = chartTop + chartH
        val row2Top = row1Top + row1H
        val row2H = availH - row2Top

        drawHeader(
            canvas = canvas,
            m = m,
            topY = 0f,
            height = headerH,
            sx = sx,
            sy = sy,
            s = s,
            compact = true,
            borderW = borderW,
        )

        drawPowerTraceChart(
            canvas = canvas,
            m = m,
            topY = chartTop,
            height = chartH,
            sx = sx,
            sy = sy,
            s = s,
            compact = true,
            borderW = borderW,
        )

        drawHalfRow1(
            canvas = canvas,
            m = m,
            topY = row1Top,
            height = row1H,
            sx = sx,
            sy = sy,
            s = s,
            borderW = borderW,
        )

        drawHalfRow2(
            canvas = canvas,
            m = m,
            topY = row2Top,
            height = row2H,
            sx = sx,
            sy = sy,
            s = s,
            borderW = borderW,
        )

        if (alert != null) {
            drawAlertStrip(canvas, alert, topY = availH, height = alertH, s = s)
        }
    }

    // ───────────────────────── 標頭（全頁／半頁共用） ─────────────────────────

    private fun drawHeader(
        canvas: Canvas,
        m: CombinedDashModel,
        topY: Float,
        height: Float,
        sx: Float,
        sy: Float,
        s: Float,
        compact: Boolean,
        borderW: Float,
    ) {
        val padX = 18f * sx
        val validPower = if (m.isPowerConnected) m.power3sW else null
        val zone = PowerZone.of(validPower, m.ftpW)
        val rangeStr = zone?.rangeText(m.ftpW)

        // 左側：3 秒平均功率大字 + W
        val pwrStr = DashFormat.power3sText(validPower)
        val hasPower = validPower != null
        var pwSize = (if (compact) 72f else 112f) * s
        val unitSize = (if (compact) 24f else 28f) * s
        val maxLeftW = w * 0.55f - padX

        val unitGap = 4f * sx
        val unitW = measureBold("W", unitSize)
        boldText.textAlign = Paint.Align.LEFT
        boldText.letterSpacing = if (hasPower) -0.04f else 0.08f
        boldText.textSize = pwSize
        while (boldText.measureText(pwrStr) + unitGap + unitW > maxLeftW && pwSize > 34f * s) {
            pwSize -= 2f * s
            boldText.textSize = pwSize
        }

        // 以實際字形外框垂直置中（跨 Android Roboto 與測試字型皆準確）
        val sampleForBounds = if (hasPower) pwrStr else "88"
        boldText.getTextBounds(sampleForBounds, 0, sampleForBounds.length, textBounds)
        val baseline = topY + height * 0.5f - textBounds.exactCenterY()
        boldText.color = if (hasPower) theme.primary else theme.secondary
        canvas.drawText(pwrStr, padX, baseline, boldText)
        val pwW = boldText.measureText(pwrStr)

        boldText.letterSpacing = 0f
        boldText.textSize = unitSize
        boldText.color = if (hasPower) theme.primary else theme.secondary
        canvas.drawText("W", padX + pwW + unitGap, baseline, boldText)

        // 右側：區間色塊標籤 + 上下限瓦數（無 FTP 或無功率就不顯示，絕不用假 FTP）
        val rightX = w - padX
        val maxRightW = (w - padX * 2f - pwW - unitGap - unitW - 10f * sx).coerceAtLeast(100f * sx)

        if (zone != null && rangeStr != null) {
            val chipTextSize = (if (compact) 22f else 28f) * s
            val chipPadH = (if (compact) 11f else 14f) * sx
            val chipPadV = (if (compact) 4f else 6f) * sy
            val chipRadius = 8f * s

            boldText.textAlign = Paint.Align.CENTER
            boldText.letterSpacing = 0f
            boldText.textSize = chipTextSize
            val chipTextW = boldText.measureText(zone.chipLabel)
            val chipFm = boldText.fontMetrics
            val chipH = (chipFm.descent - chipFm.ascent) + chipPadV * 2f
            val chipW = chipTextW + chipPadH * 2f

            val chipTop = topY + (if (compact) 7f else 14f) * sy
            val chipBottom = chipTop + chipH
            rectF.set(rightX - chipW, chipTop, rightX, chipBottom)
            fillPaint.color = zone.colorArgb
            canvas.drawRoundRect(rectF, chipRadius, chipRadius, fillPaint)

            boldText.color = if (zone.useLightChipText) Color.WHITE else Color.rgb(17, 17, 17)
            val chipBaseline = chipTop + chipH * 0.5f - (chipFm.ascent + chipFm.descent) * 0.5f
            canvas.drawText(zone.chipLabel, rectF.centerX(), chipBaseline, boldText)

            // 區間上下限瓦數（例：225–263 W / 375 W 以上）
            var rangeSize = (if (compact) 24f else 32f) * s
            boldText.textAlign = Paint.Align.RIGHT
            boldText.color = theme.primary
            boldText.textSize = rangeSize
            while (boldText.measureText(rangeStr) > maxRightW && rangeSize > 18f * s) {
                rangeSize -= 1f * s
                boldText.textSize = rangeSize
            }
            val rangeFm = boldText.fontMetrics
            val rangeGap = (if (compact) 5f else 8f) * sy
            val rangeBaseline = chipBottom + rangeGap - rangeFm.ascent
            canvas.drawText(rangeStr, rightX, rangeBaseline, boldText)

            // 全頁版第三行小字：「3 秒平均功率」
            if (!compact) {
                regularText.textAlign = Paint.Align.RIGHT
                regularText.color = theme.subText
                regularText.textSize = 20f * s
                val subBaseline = topY + height - 13f * sy
                canvas.drawText("3 秒平均功率", rightX, subBaseline, regularText)
            }
        } else if (!compact) {
            // 沒有 FTP 或功率斷線：不顯示區間與上下限，全頁版仍保留「3 秒平均功率」說明
            regularText.textAlign = Paint.Align.RIGHT
            regularText.color = theme.subText
            regularText.textSize = 20f * s
            val fm = regularText.fontMetrics
            val subBaseline = topY + height * 0.5f - (fm.ascent + fm.descent) * 0.5f
            canvas.drawText("3 秒平均功率", rightX, subBaseline, regularText)
        }

        // 底線
        val lineY = topY + height - borderW * 0.5f
        canvas.drawLine(0f, lineY, w.toFloat(), lineY, borderPaint)
    }

    // ───────────────────────── 90 秒功率走勢圖 ─────────────────────────

    private fun drawPowerTraceChart(
        canvas: Canvas,
        m: CombinedDashModel,
        topY: Float,
        height: Float,
        sx: Float,
        sy: Float,
        s: Float,
        compact: Boolean,
        borderW: Float,
        width: Float = w.toFloat(),
    ) {
        val map = layout == CombinedDashLayout.MAP_QUARTER
        val chartBottom = topY + height
        val ftpW = m.ftpW?.takeIf { it.isFinite() && it > 0.0 }
        val hasZones = ftpW != null

        val axisW = when {
            map -> 0f
            !hasZones -> 8f * sx
            compact -> 14f * sx
            else -> 74f * sx
        }
        val plotW = (width - axisW).coerceAtLeast(60f)
        val plotTop = if (map) topY else topY + (if (compact) 6f else 8f) * sy
        val timeAxisH = if (map) 0f else (if (compact) 23f else 26f) * sy
        val plotBottom = (chartBottom - borderW - timeAxisH).coerceAtLeast(plotTop + 24f)
        val plotH = plotBottom - plotTop

        fun yOfFraction(frac: Double): Float =
            plotBottom - (plotH * frac.coerceIn(0.0, 1.0)).toFloat()

        val samples = m.powerTrace
        val hasAnySample = m.isPowerConnected && samples.any { it != null }

        // 功率計斷線（或完全沒有取樣）：整張圖顯示「無功率」
        if (!hasAnySample) {
            if (map) {
                boldText.color = theme.secondary
                val widthPx = measureBold("無功率", 24f)
                canvas.drawText("無功率", (plotW - widthPx) / 2f, plotTop + plotH / 2f + 8f, boldText)
                return
            }
            if (hasZones) {
                // 畫極淡的區間虛線參考（不突出任何區間）
                dashedPaint.strokeWidth = (1.5f * s).coerceAtLeast(1f)
                dashedPaint.pathEffect = DashPathEffect(floatArrayOf(6f * s, 5f * s), 0f)
                val bounds = PowerZone.boundaryWatts(ftpW)
                for (z in 1..6) {
                    val yy = yOfFraction(z / 7.0)
                    canvas.drawLine(0f, yy, plotW, yy, dashedPaint)
                    if (!compact && bounds != null) {
                        boldText.textAlign = Paint.Align.RIGHT
                        boldText.letterSpacing = 0f
                        boldText.color = theme.axisLabel
                        boldText.textSize = 20f * s
                        val fm = boldText.fontMetrics
                        canvas.drawText(bounds[z - 1].toString(), w - 6f * sx, yy - (fm.ascent + fm.descent) * 0.5f, boldText)
                    }
                }
                dashedPaint.pathEffect = null
            }

            boldText.textAlign = Paint.Align.CENTER
            boldText.letterSpacing = 0f
            boldText.color = theme.secondary
            boldText.textSize = (if (compact) 30f else 40f) * s
            val msg = "無功率"
            val msgW = boldText.measureText(msg)
            val fm = boldText.fontMetrics
            val midY = (plotTop + plotBottom) * 0.5f
            val padPillH = 18f * sx
            val padPillV = 8f * sy
            rectF.set(
                plotW * 0.5f - msgW * 0.5f - padPillH,
                midY - (fm.descent - fm.ascent) * 0.5f - padPillV,
                plotW * 0.5f + msgW * 0.5f + padPillH,
                midY + (fm.descent - fm.ascent) * 0.5f + padPillV,
            )
            fillPaint.color = theme.bg
            canvas.drawRoundRect(rectF, 10f * s, 10f * s, fillPaint)
            val cy = midY - (fm.ascent + fm.descent) * 0.5f
            canvas.drawText(msg, plotW * 0.5f, cy, boldText)

            drawChartTimeAxis(canvas, plotW, chartBottom - borderW, sx, sy, s)
            val lineY = chartBottom - borderW * 0.5f
            canvas.drawLine(0f, lineY, w.toFloat(), lineY, borderPaint)
            return
        }

        // 目前所屬區間（優先對齊標頭的 3 秒功率，其次最後一筆非空值）
        val lastNonNull = samples.lastOrNull { it != null }
        val curZone = PowerZone.of(m.power3sW ?: lastNonNull, ftpW)

        // 若無 FTP：改用線性自動刻度（不捏造 FTP 與區間）
        val linearMaxW = if (!hasZones) {
            val maxSample = samples.filterNotNull().maxOrNull() ?: 0.0
            maxOf(100.0, maxSample * 1.15)
        } else {
            0.0
        }

        fun yOfWatts(watts: Double): Float {
            val frac = if (hasZones) {
                PowerZone.piecewiseFraction(watts, ftpW) ?: 0.0
            } else {
                (watts / linearMaxW).coerceIn(0.0, 1.0)
            }
            return yOfFraction(frac)
        }

        // 1. 區間背景色帶（很淡；目前區間稍深）
        if (hasZones && !map) {
            for (z in PowerZone.entries) {
                val y0 = yOfFraction((z.ordinal + 1) / 7.0)
                val y1 = yOfFraction(z.ordinal / 7.0)
                val alpha = if (z == curZone) {
                    if (theme.isDark) 0.32f else 0.22f
                } else {
                    if (theme.isDark) 0.12f else 0.07f
                }
                fillPaint.color = withAlpha(z.colorArgb, alpha)
                canvas.drawRect(0f, y0, plotW, y1, fillPaint)
            }
        }

        // 2. 每秒一根直條（缺值秒數留空白，絕不補 0）
        val count = samples.size.coerceAtLeast(1)
        val bw = plotW / count.toFloat()
        for (i in samples.indices) {
            val v = samples[i] ?: continue
            val barTop = yOfWatts(v)
            val zoneColor = PowerZone.of(v, ftpW)?.colorArgb ?: theme.primary
            fillPaint.color = zoneColor
            val left = i * bw
            val right = min(plotW, left + bw + 0.4f)
            canvas.drawRect(left, barTop, right, plotBottom, fillPaint)
        }

        // 3. 功率折線（跨缺值段斷開，絕不內插）
        tracePath.reset()
        var inRun = false
        var runLen = 0
        for (i in samples.indices) {
            val v = samples[i]
            if (v == null) {
                inRun = false
                runLen = 0
                continue
            }
            val x = (i + 0.5f) * bw
            val y = yOfWatts(v)
            if (!inRun) {
                tracePath.moveTo(x, y)
                inRun = true
                runLen = 1
            } else {
                tracePath.lineTo(x, y)
                runLen++
            }
        }
        linePaint.color = theme.primary
        linePaint.strokeWidth = if (map) 1.5f else (2.5f * s).coerceAtLeast(1.5f)
        canvas.drawPath(tracePath, linePaint)

        fun drawZoneLines(zone: PowerZone, lineWidth: Float) {
            val idx = zone.ordinal
            strokePaint.color = theme.primary
            strokePaint.strokeWidth = lineWidth
            if (idx > 0) {
                val yLo = yOfFraction(idx / 7.0)
                canvas.drawLine(0f, yLo, plotW, yLo, strokePaint)
            }
            if (idx < 6) {
                val yHi = yOfFraction((idx + 1) / 7.0)
                canvas.drawLine(0f, yHi, plotW, yHi, strokePaint)
            }
        }

        // 地圖欄位只保留當前區間上下限，不畫數字、刻度或時間軸。
        if (map) {
            if (curZone != null) drawZoneLines(curZone, 1.5f)
            return
        }

        // 4. 區間界線虛線 + 全頁右側瓦數標籤
        if (hasZones) {
            dashedPaint.strokeWidth = (1.5f * s).coerceAtLeast(1f)
            dashedPaint.pathEffect = DashPathEffect(floatArrayOf(6f * s, 5f * s), 0f)
            val bounds = PowerZone.boundaryWatts(ftpW)
            for (z in 1..6) {
                val yy = yOfFraction(z / 7.0)
                canvas.drawLine(0f, yy, plotW, yy, dashedPaint)
                if (!compact && bounds != null) {
                    boldText.textAlign = Paint.Align.RIGHT
                    boldText.letterSpacing = 0f
                    boldText.color = theme.axisLabel
                    boldText.textSize = 20f * s
                    val fm = boldText.fontMetrics
                    canvas.drawText(bounds[z - 1].toString(), w - 6f * sx, yy - (fm.ascent + fm.descent) * 0.5f, boldText)
                }
            }
            dashedPaint.pathEffect = null

            // 5. 目前區間上下限粗實線 + 右側區間色條
            if (curZone != null) {
                val idx = curZone.ordinal
                drawZoneLines(curZone, (3f * s).coerceAtLeast(1.8f))
                val barTop = yOfFraction((idx + 1) / 7.0)
                val barBottom = yOfFraction(idx / 7.0)
                val barLeft = plotW + 2f * sx
                val barW = 8f * sx
                fillPaint.color = curZone.colorArgb
                canvas.drawRect(barLeft, barTop, barLeft + barW, barBottom, fillPaint)
                strokePaint.color = theme.primary
                strokePaint.strokeWidth = (1.5f * s).coerceAtLeast(1f)
                canvas.drawRect(barLeft, barTop, barLeft + barW, barBottom, strokePaint)
            }
        }

        // 6. 最右端「現在」圓點（僅當最新一秒有值）
        val latest = samples.lastOrNull()
        if (latest != null) {
            val dotR = (if (compact) 5.5f else 7f) * s
            val dotCx = (plotW - bw * 0.5f).coerceAtMost(plotW - dotR - 1.5f * sx)
            val dotCy = yOfWatts(latest).coerceIn(plotTop + dotR, plotBottom - dotR)
            val dotColor = PowerZone.of(latest, ftpW)?.colorArgb ?: theme.primary
            fillPaint.color = dotColor
            canvas.drawCircle(dotCx, dotCy, dotR, fillPaint)
            strokePaint.color = theme.primary
            strokePaint.strokeWidth = (3f * s).coerceAtLeast(1.5f)
            canvas.drawCircle(dotCx, dotCy, dotR, strokePaint)
        }

        // 7. 時間軸小字：「−90 秒」「現在」
        drawChartTimeAxis(canvas, plotW, chartBottom - borderW, sx, sy, s)

        // 底線
        val lineY = chartBottom - borderW * 0.5f
        canvas.drawLine(0f, lineY, w.toFloat(), lineY, borderPaint)
    }

    private fun drawChartTimeAxis(
        canvas: Canvas,
        plotW: Float,
        bottomY: Float,
        sx: Float,
        sy: Float,
        s: Float,
    ) {
        regularText.color = theme.subText
        regularText.textSize = 18f * s
        val baseline = bottomY - 4f * sy
        regularText.textAlign = Paint.Align.LEFT
        canvas.drawText("\u221290 秒", 4f * sx, baseline, regularText)
        regularText.textAlign = Paint.Align.RIGHT
        canvas.drawText("現在", plotW, baseline, regularText)
    }

    // ───────────────────────── 全頁版 2×2 四格 ─────────────────────────

    private fun drawFullTiles(
        canvas: Canvas,
        m: CombinedDashModel,
        topY: Float,
        height: Float,
        sx: Float,
        sy: Float,
        s: Float,
        borderW: Float,
    ) {
        val halfW = w * 0.5f
        val rowH = height * 0.5f
        val midY = topY + rowH
        val bottomY = topY + height

        // 格線
        canvas.drawLine(halfW, topY, halfW, bottomY, borderPaint)
        canvas.drawLine(0f, midY, w.toFloat(), midY, borderPaint)
        canvas.drawLine(0f, bottomY - borderW * 0.5f, w.toFloat(), bottomY - borderW * 0.5f, borderPaint)

        val spdVal = DashFormat.speedKphOrDash(m.speedMps)
        val cadVal = DashFormat.cadenceText(m.cadenceRpm)
        val hrVal = DashFormat.heartRateText(m.hrBpm)
        val gradeVal = DashFormat.gradeValueOrDash(m.gradePct)

        drawFullTile(canvas, 0f, topY, halfW, rowH, "速度", spdVal, "km/h", sx, sy, s, wind = m.wind)
        drawFullTile(canvas, halfW, topY, halfW, rowH, "踏頻", cadVal, "rpm", sx, sy, s)
        drawFullTile(canvas, 0f, midY, halfW, rowH, "心率", hrVal, "bpm", sx, sy, s)
        drawFullTile(canvas, halfW, midY, halfW, rowH, "坡度", gradeVal, "%", sx, sy, s)
    }

    private fun drawFullTile(
        canvas: Canvas,
        x0: Float,
        y0: Float,
        cellW: Float,
        cellH: Float,
        label: String,
        value: String,
        unit: String,
        sx: Float,
        sy: Float,
        s: Float,
        wind: RelativeWind? = null,
    ) {
        val padX = 16f * sx
        val padTop = 10f * sy

        // 標籤
        regularText.textAlign = Paint.Align.LEFT
        regularText.color = theme.secondary
        regularText.textSize = 22f * s
        val lblFm = regularText.fontMetrics
        val lblBaseline = y0 + padTop - lblFm.ascent
        canvas.drawText(label, x0 + padX, lblBaseline, regularText)

        // 速度格右上角：風向箭頭與風速（例：逆 4.2）
        if (wind != null) {
            val col = windColor(wind.kind)
            val windLabel = DashFormat.windCompactText(wind)
            val rightEdge = x0 + cellW - 12f * sx
            val arrowR = 14f * s
            val gap = 4f * sx
            var windSize = 22f * s
            boldText.textAlign = Paint.Align.RIGHT
            boldText.letterSpacing = 0f
            boldText.color = col
            boldText.textSize = windSize
            val maxWindTextW = (cellW * 0.55f - arrowR * 2f - gap).coerceAtLeast(36f * sx)
            while (boldText.measureText(windLabel) > maxWindTextW && windSize > 16f * s) {
                windSize -= 1f * s
                boldText.textSize = windSize
            }
            val wTextW = boldText.measureText(windLabel)
            val wFm = boldText.fontMetrics
            val centerY = y0 + padTop + (-lblFm.ascent) * 0.55f
            val wBaseline = centerY - (wFm.ascent + wFm.descent) * 0.5f
            canvas.drawText(windLabel, rightEdge, wBaseline, boldText)

            drawWindArrowBadge(
                canvas = canvas,
                cx = rightEdge - wTextW - gap - arrowR,
                cy = centerY,
                radius = arrowR,
                blowToScreenDeg = wind.blowToScreenDeg,
                color = col,
                ringPaint = ringPaint,
                fillPaint = fillPaint,
                path = arrowPath,
            )
        }

        // 數值與單位
        val showUnit = value != "--" && unit.isNotEmpty()
        val unitSize = 24f * s
        val unitGap = 4f * sx
        val unitW = if (showUnit) measureBold(unit, unitSize) + unitGap else 0f
        val availW = (cellW - padX * 2f - unitW).coerceAtLeast(40f * sx)

        var valSize = 74f * s
        boldText.textAlign = Paint.Align.LEFT
        boldText.letterSpacing = -0.02f
        boldText.color = theme.primary
        boldText.textSize = valSize
        while (boldText.measureText(value) > availW && valSize > 34f * s) {
            valSize -= 2f * s
            boldText.textSize = valSize
        }
        val valBaseline = y0 + cellH - 16f * sy
        canvas.drawText(value, x0 + padX, valBaseline, boldText)

        if (showUnit) {
            val valW = boldText.measureText(value)
            boldText.letterSpacing = 0f
            boldText.textSize = unitSize
            boldText.color = theme.unitText
            canvas.drawText(unit, x0 + padX + valW + unitGap, valBaseline, boldText)
        }
    }

    // ───────────────────────── 全頁版底部三欄 ─────────────────────────

    private fun drawFullBottomBar(
        canvas: Canvas,
        m: CombinedDashModel,
        topY: Float,
        height: Float,
        sx: Float,
        s: Float,
    ) {
        val padX = 16f * sx
        val gutter = 8f * sx
        val distX = w * 0.32f
        val timeX = w * 0.64f
        val labelY = topY + height * 0.30f
        val valueY = topY + height * 0.77f
        val valueSize = 44f * s

        regularText.color = theme.secondary
        regularText.textSize = 21f * s
        regularText.textAlign = Paint.Align.LEFT
        canvas.drawText("單圈 NP", padX, labelY, regularText)
        canvas.drawText("總距離", distX, labelY, regularText)
        regularText.textAlign = Paint.Align.RIGHT
        canvas.drawText("單圈時間", w - padX, labelY, regularText)

        fun drawValue(value: String, unit: String, x: Float, width: Float, align: Paint.Align = Paint.Align.LEFT) {
            drawFittedValueWithUnit(
                canvas = canvas,
                value = value,
                unit = if (value == "--") "" else unit,
                xAnchor = x,
                baseline = valueY,
                align = align,
                initialValSize = valueSize,
                minValSize = 34f,
                unitSize = 21f * s,
                maxW = width,
                unitGap = 3f * sx,
            )
        }

        val np = m.lapNpW?.takeIf { it.isFinite() && it >= 0.0 }?.roundToInt()?.toString() ?: "--"
        drawValue(np, "W", padX, distX - padX - gutter)
        drawValue(DashFormat.distanceKm1Decimal(m.distanceM), "km", distX, timeX - distX - gutter)
        drawValue(DashFormat.lapTimeText(m.lapElapsedTimeMs), "", w - padX, w - padX - timeX, Paint.Align.RIGHT)
    }

    // ───────────────────────── 半頁版第一排（速度・踏頻・心率） ─────────────────────────

    private fun drawHalfRow1(
        canvas: Canvas,
        m: CombinedDashModel,
        topY: Float,
        height: Float,
        sx: Float,
        sy: Float,
        s: Float,
        borderW: Float,
    ) {
        val c1 = w / 3f
        val c2 = w * 2f / 3f
        val bottomY = topY + height

        canvas.drawLine(c1, topY, c1, bottomY, borderPaint)
        canvas.drawLine(c2, topY, c2, bottomY, borderPaint)
        canvas.drawLine(0f, bottomY - borderW * 0.5f, w.toFloat(), bottomY - borderW * 0.5f, borderPaint)

        val padX = 12f * sx
        val labelSize = 18f * s
        val valSize = 40f * s
        val lblY = topY + height * 0.30f
        val valY = topY + height * 0.84f

        val cells = arrayOf(
            Triple(0f to c1, "速度", DashFormat.speedKphOrDash(m.speedMps)),
            Triple(c1 to c2, "踏頻", DashFormat.cadenceText(m.cadenceRpm)),
            Triple(c2 to w.toFloat(), "心率", DashFormat.heartRateText(m.hrBpm)),
        )
        for ((range, label, value) in cells) {
            val (x0, x1) = range
            regularText.textAlign = Paint.Align.LEFT
            regularText.color = theme.secondary
            regularText.textSize = labelSize
            canvas.drawText(label, x0 + padX, lblY, regularText)

            drawFittedValueWithUnit(
                canvas = canvas,
                value = value,
                unit = "",
                xAnchor = x0 + padX,
                baseline = valY,
                align = Paint.Align.LEFT,
                initialValSize = valSize,
                unitSize = 18f * s,
                maxW = (x1 - x0) - padX * 2f,
                unitGap = 0f,
            )
        }
    }

    // ───────────────────────── 半頁版第二排（風・坡度・總距離・單圈 NP＋時間） ─────────────────────────

    private fun drawHalfRow2(
        canvas: Canvas,
        m: CombinedDashModel,
        topY: Float,
        height: Float,
        sx: Float,
        sy: Float,
        s: Float,
        borderW: Float,
    ) {
        val bottomY = topY + height
        // 比例欄寬：風 25.0% / 坡度 20.0% / 總距離 29.0% / 單圈 NP 26.0%（對齊設計稿彈性欄寬）
        val x1 = w * 0.250f
        val x2 = w * 0.450f
        val x3 = w * 0.740f

        canvas.drawLine(x1, topY, x1, bottomY, borderPaint)
        canvas.drawLine(x2, topY, x2, bottomY, borderPaint)
        canvas.drawLine(x3, topY, x3, bottomY, borderPaint)

        val padX = 8f * sx
        val labelSize = 18f * s
        val unitSize = 18f * s
        val lblY = topY + height * 0.24f
        val valY = topY + height * 0.74f

        // 第 1 格：風
        regularText.textAlign = Paint.Align.LEFT
        regularText.color = theme.secondary
        regularText.textSize = labelSize
        canvas.drawText("風", padX, lblY, regularText)

        val wind = m.wind
        if (wind != null) {
            val col = windColor(wind.kind)
            val windStr = wind.speedMps?.let { "${wind.kind.shortLabel}${String.format(Locale.ROOT, "%.1f", it)}" }
                ?: wind.kind.shortLabel
            val arrowR = 14f * s
            val gap = 4f * sx
            val availTextW = (x1 - padX * 2f - arrowR * 2f - gap).coerceAtLeast(36f * sx)
            var wSize = 26f * s
            boldText.textAlign = Paint.Align.LEFT
            boldText.letterSpacing = -0.02f
            boldText.color = col
            boldText.textSize = wSize
            while (boldText.measureText(windStr) > availTextW && wSize > 16f * s) {
                wSize -= 1f * s
                boldText.textSize = wSize
            }
            val centerY = topY + height * 0.62f
            drawWindArrowBadge(
                canvas = canvas,
                cx = padX + arrowR,
                cy = centerY,
                radius = arrowR,
                blowToScreenDeg = wind.blowToScreenDeg,
                color = col,
                ringPaint = ringPaint,
                fillPaint = fillPaint,
                path = arrowPath,
            )
            val wFm = boldText.fontMetrics
            val wBaseline = centerY - (wFm.ascent + wFm.descent) * 0.5f
            canvas.drawText(windStr, padX + arrowR * 2f + gap, wBaseline, boldText)
        } else {
            drawFittedValueWithUnit(
                canvas = canvas,
                value = "--",
                unit = "",
                xAnchor = padX,
                baseline = valY,
                align = Paint.Align.LEFT,
                initialValSize = 36f * s,
                unitSize = unitSize,
                maxW = x1 - padX * 2f,
                unitGap = 0f,
            )
        }

        // 第 2 格：坡度
        regularText.textAlign = Paint.Align.LEFT
        regularText.color = theme.secondary
        regularText.textSize = labelSize
        canvas.drawText("坡度", x1 + padX, lblY, regularText)

        val gradeVal = DashFormat.gradeValueOrDash(m.gradePct)
        drawFittedValueWithUnit(
            canvas = canvas,
            value = gradeVal,
            unit = if (gradeVal != "--") "%" else "",
            xAnchor = x1 + padX,
            baseline = valY,
            align = Paint.Align.LEFT,
            initialValSize = 36f * s,
            unitSize = unitSize,
            maxW = (x2 - x1) - padX * 2f,
            unitGap = 2f * sx,
        )

        // 第 3 格：總距離
        regularText.textAlign = Paint.Align.LEFT
        regularText.color = theme.secondary
        regularText.textSize = labelSize
        canvas.drawText("總距離", x2 + padX, lblY, regularText)

        val distVal = DashFormat.distanceKm1Decimal(m.distanceM)
        drawFittedValueWithUnit(
            canvas = canvas,
            value = distVal,
            unit = if (distVal != "--") "km" else "",
            xAnchor = x2 + padX,
            baseline = valY,
            align = Paint.Align.LEFT,
            initialValSize = 36f * s,
            unitSize = unitSize,
            maxW = (x3 - x2) - padX * 2f,
            unitGap = 2f * sx,
        )

        // 第 4 格：單圈 NP ＋ 單圈時間
        val col4LblY = topY + height * 0.22f
        val col4ValY = topY + height * 0.60f
        val col4LapY = topY + height * 0.89f

        regularText.textAlign = Paint.Align.LEFT
        regularText.color = theme.secondary
        regularText.textSize = labelSize
        canvas.drawText("單圈 NP", x3 + padX, col4LblY, regularText)

        val npVal = m.lapNpW?.takeIf { it.isFinite() && it >= 0.0 }?.roundToInt()?.toString() ?: "--"
        drawFittedValueWithUnit(
            canvas = canvas,
            value = npVal,
            unit = if (npVal != "--") "W" else "",
            xAnchor = x3 + padX,
            baseline = col4ValY,
            align = Paint.Align.LEFT,
            initialValSize = 34f * s,
            unitSize = unitSize,
            maxW = (w - x3) - padX * 2f,
            unitGap = 2f * sx,
        )

        val lapStr = DashFormat.lapTimeText(m.lapElapsedTimeMs)
        val iconR = 7f * s
        val iconGap = 4f * sx
        var ltSize = 21f * s
        boldText.textAlign = Paint.Align.LEFT
        boldText.letterSpacing = 0f
        boldText.color = theme.unitText
        boldText.textSize = ltSize
        val maxLtW = ((w - x3) - padX * 2f - iconR * 2f - iconGap).coerceAtLeast(36f * sx)
        while (boldText.measureText(lapStr) > maxLtW && ltSize > 16f * s) {
            ltSize -= 1f * s
            boldText.textSize = ltSize
        }
        val ltFm = boldText.fontMetrics
        val iconCy = col4LapY + (ltFm.ascent + ltFm.descent) * 0.5f
        clockPaint.color = theme.unitText
        drawStopwatchIcon(canvas, x3 + padX + iconR, iconCy, iconR, clockPaint)
        canvas.drawText(lapStr, x3 + padX + iconR * 2f + iconGap, col4LapY, boldText)
    }

    // ───────────────────────── 底部訊號中斷警示條 ─────────────────────────

    private fun drawAlertStrip(
        canvas: Canvas,
        alert: StatusAlert,
        topY: Float,
        height: Float,
        s: Float,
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
        canvas.drawRect(0f, topY, w.toFloat(), topY + height, fillPaint)

        boldText.textAlign = Paint.Align.CENTER
        boldText.letterSpacing = 0f
        boldText.color = fgColor
        boldText.textSize = (18f * s).coerceAtLeast(12f)
        val fm = boldText.fontMetrics
        val baseline = topY + height * 0.5f - (fm.ascent + fm.descent) * 0.5f
        val clipped = TextUtils.ellipsize(alert.text, boldText, (w - 16f).coerceAtLeast(40f), TextUtils.TruncateAt.END).toString()
        canvas.drawText(clipped, w * 0.5f, baseline, boldText)
    }

    // ───────────────────────── 文字排版共用 ─────────────────────────

    private fun measureBold(text: String, size: Float): Float {
        boldText.letterSpacing = 0f
        boldText.textSize = size
        return boldText.measureText(text)
    }

    private fun drawFittedValueWithUnit(
        canvas: Canvas,
        value: String,
        unit: String,
        xAnchor: Float,
        baseline: Float,
        align: Paint.Align,
        initialValSize: Float,
        minValSize: Float = min(16f, initialValSize),
        unitSize: Float,
        maxW: Float,
        unitGap: Float,
    ) {
        val showUnit = unit.isNotEmpty()
        val unitW = if (showUnit) measureBold(unit, unitSize) else 0f
        val gap = if (showUnit) unitGap else 0f
        val availValW = (maxW - unitW - gap).coerceAtLeast(24f)

        boldText.letterSpacing = -0.02f
        boldText.textSize = initialValSize.coerceAtLeast(minValSize)
        while (boldText.measureText(value) > availValW && boldText.textSize > minValSize) {
            boldText.textSize = (boldText.textSize - 1f).coerceAtLeast(minValSize)
        }
        // 到字級下限仍放不下時只收窄數字，保留完整圈時與單位。
        val valW = boldText.measureText(value)
        boldText.textScaleX = min(1f, availValW / valW)
        boldText.textAlign = align
        boldText.color = theme.primary
        val right = align == Paint.Align.RIGHT
        canvas.drawText(value, if (right) xAnchor - unitW - gap else xAnchor, baseline, boldText)
        boldText.textScaleX = 1f
        if (showUnit) {
            boldText.letterSpacing = 0f
            boldText.textSize = unitSize
            boldText.color = theme.unitText
            canvas.drawText(unit, if (right) xAnchor else xAnchor + min(valW, availValW) + gap, baseline, boldText)
        }
    }
}
