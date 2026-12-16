package com.cgel.karoo.ui

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorFilter
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import com.cgel.karoo.core.EndReason
import com.cgel.karoo.core.SessionState
import com.cgel.karoo.core.WaitReason
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/*
 * 樸素、大按鈕的程式化 UI。Karoo 3 螢幕小，騎乘中可能戴手套操作：
 * 按鈕至少 64dp 高、字 20sp 以上、彼此留空隙。
 */

fun Context.dp(v: Int): Int =
    TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics).toInt()

const val FLOATING_BACK_BUTTON_TAG = "cgel_floating_back_button"
const val FLOATING_BACK_WIDTH_DP = 60
const val FLOATING_BACK_HEIGHT_DP = 56
const val FLOATING_BACK_CLEARANCE_DP = 88

/**
 * 參考 Karoo 系統左下角的半圓形浮動返回鍵：
 * 貼齊螢幕左緣、右側半圓、淡色底與深色向左箭頭，點擊區域至少 56×56 dp。
 */
fun Context.floatingBackButton(onClick: () -> Unit): ImageButton = ImageButton(this).apply {
    val widthPx = dp(FLOATING_BACK_WIDTH_DP)
    val heightPx = dp(FLOATING_BACK_HEIGHT_DP)
    val radius = heightPx / 2f
    val shape = GradientDrawable().apply {
        shape = GradientDrawable.RECTANGLE
        cornerRadii = floatArrayOf(0f, 0f, radius, radius, radius, radius, 0f, 0f)
        setColor(Color.rgb(226, 232, 240))
        setStroke(dp(1).coerceAtLeast(1), Color.rgb(148, 163, 184))
    }
    background = RippleDrawable(
        ColorStateList.valueOf(Color.argb(72, 15, 23, 42)),
        shape,
        shape,
    )
    setImageDrawable(
        BackArrowDrawable(
            strokePx = dp(3).toFloat().coerceAtLeast(3f),
            color = Color.rgb(15, 23, 42),
        ),
    )
    scaleType = ImageView.ScaleType.CENTER_INSIDE
    setPadding(dp(12), dp(14), dp(18), dp(14))
    minimumWidth = widthPx
    minimumHeight = heightPx
    elevation = dp(6).toFloat()
    contentDescription = "返回"
    tag = FLOATING_BACK_BUTTON_TAG
    setOnClickListener { onClick() }
}

/**
 * 把畫面內容包在 FrameLayout 裡，並在左下角疊上 [floatingBackButton]。
 * 捲動內容應在底部留至少 [FLOATING_BACK_CLEARANCE_DP] dp 的空間，避免最下方按鈕被遮擋。
 */
fun Context.wrapWithFloatingBackButton(
    content: View,
    bottomMarginDp: Int = 16,
    onBack: () -> Unit,
): Pair<FrameLayout, ImageButton> {
    val backButton = floatingBackButton(onBack)
    val container = FrameLayout(this).apply {
        addView(
            content,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            ),
        )
        addView(
            backButton,
            FrameLayout.LayoutParams(
                dp(FLOATING_BACK_WIDTH_DP),
                dp(FLOATING_BACK_HEIGHT_DP),
                Gravity.BOTTOM or Gravity.START,
            ).apply {
                bottomMargin = dp(bottomMarginDp)
            },
        )
    }
    return container to backButton
}

private class BackArrowDrawable(
    strokePx: Float,
    color: Int,
) : Drawable() {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = strokePx
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
        this.color = color
    }
    private val path = Path()

    override fun draw(canvas: Canvas) {
        val b = bounds
        if (b.isEmpty) return
        val w = b.width().toFloat()
        val h = b.height().toFloat()
        val cy = b.top + h * 0.5f
        val leftX = b.left + w * 0.18f
        val rightX = b.left + w * 0.84f
        val headDx = (rightX - leftX) * 0.42f
        val headDy = h * 0.34f

        path.reset()
        // 水平箭桿
        path.moveTo(rightX, cy)
        path.lineTo(leftX, cy)
        // 向左箭頭
        path.moveTo(leftX + headDx, cy - headDy)
        path.lineTo(leftX, cy)
        path.lineTo(leftX + headDx, cy + headDy)
        canvas.drawPath(path, paint)
    }

    override fun setAlpha(alpha: Int) {
        paint.alpha = alpha
    }

    override fun setColorFilter(colorFilter: ColorFilter?) {
        paint.colorFilter = colorFilter
    }

    @Deprecated("Deprecated in Java")
    override fun getOpacity(): Int = PixelFormat.TRANSLUCENT
}

fun Context.bigButton(text: String, onClick: () -> Unit): Button = Button(this).apply {
    this.text = text
    isAllCaps = false
    setTextSize(TypedValue.COMPLEX_UNIT_SP, 20f)
    minHeight = dp(64)
    layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
        .apply { topMargin = dp(10) }
    setOnClickListener { onClick() }
}

fun Context.label(text: String = "", sizeSp: Float = 18f, bold: Boolean = false): TextView = TextView(this).apply {
    this.text = text
    setTextSize(TypedValue.COMPLEX_UNIT_SP, sizeSp)
    setTextColor(Color.WHITE)
    if (bold) setTypeface(typeface, Typeface.BOLD)
    layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
        .apply { topMargin = dp(6) }
}

/** 車手顏色的色塊 + 名字 */
fun Context.colorChip(name: String, argb: Int): TextView = label(name, 22f, bold = true).apply {
    val swatch = GradientDrawable().apply {
        shape = GradientDrawable.OVAL
        setColor(argb)
        setSize(dp(22), dp(22))
    }
    setCompoundDrawablesRelativeWithIntrinsicBounds(swatch, null, null, null)
    compoundDrawablePadding = dp(10)
    gravity = Gravity.CENTER_VERTICAL
}

private val timeFormat = SimpleDateFormat("M/d HH:mm", Locale.TAIWAN).apply {
    timeZone = TimeZone.getTimeZone("Asia/Taipei")
}

fun formatTime(epochMs: Long): String = synchronized(timeFormat) { timeFormat.format(Date(epochMs)) }

/** 狀態列文字 */
fun describe(state: SessionState, now: Long = System.currentTimeMillis()): String = when (state) {
    SessionState.Unpaired -> "尚未配對"
    is SessionState.Waiting -> when (state.reason) {
        WaitReason.NOT_RECORDING -> "待開始：開始記錄騎乘後才會回傳位置"
        WaitReason.BEFORE_WINDOW ->
            "待開始：活動開始前 30 分鐘（${formatTime(state.pairing.event.startsAt - 30 * 60_000)}）起回傳"
        WaitReason.NOT_LIVE -> "待開始：伺服器尚未開放，稍後自動重試"
    } + if (state.pending > 0) "（暫存 ${state.pending} 筆）" else ""
    is SessionState.Uploading -> buildString {
        if (state.offline) append("● 離線中，暫存 ${state.pending} 筆，恢復連線後補送")
        else append("● 回傳中")
        state.lastAcceptedAt?.let { append("・上次成功 ${((now - it) / 1000).coerceAtLeast(0)} 秒前") }
        if (state.dropped > 0) append("・斷線太久，已捨棄最舊的 ${state.dropped} 筆")
    }
    is SessionState.Rejected -> "配對已失效，已停止回傳。請重新配對。（${state.message}）"
    is SessionState.Finished -> "已完成約騎，已停止回傳位置與數據"
    is SessionState.Ended -> when (state.reason) {
        EndReason.SERVER -> "活動已結束，已停止回傳位置與數據"
        EndReason.TIME_UP -> "已到結束時間，已停止回傳位置與數據"
    }
}
