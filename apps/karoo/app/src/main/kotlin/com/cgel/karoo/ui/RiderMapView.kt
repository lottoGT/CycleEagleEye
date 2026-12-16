package com.cgel.karoo.ui

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.view.View
import android.view.ViewConfiguration
import com.cgel.karoo.core.MarkerGeometry
import com.cgel.karoo.core.RiderMarker
import com.cgel.karoo.core.Viewport
import com.cgel.karoo.core.hitTestRider
import com.cgel.karoo.core.markerLabel
import kotlin.math.log2

/**
 * 自己畫的車友地圖：沒有底圖圖磚（不必另外下載地圖、也不需要地圖金鑰），
 * 只有路線、車友光點、名字、比例尺與指北。投影與縮放邏輯在 core 的 [Viewport]（有單元測試）。
 */
class RiderMapView(context: Context) : View(context) {
    sealed class Mode {
        data object FIT_ALL : Mode()
        data object FOLLOW_SELF : Mode()
        data object FREE : Mode()
        data class FOLLOW_RIDER(val riderId: String) : Mode()
    }

    var mode: Mode = Mode.FIT_ALL
        private set
    var onModeChanged: ((Mode) -> Unit)? = null

    private var viewport: Viewport? = null
    private var markers: List<RiderMarker> = emptyList()
    private var markerLabels: Array<String> = emptyArray()
    private var route: List<Pair<Double, Double>> = emptyList()
    private var routeMercX = DoubleArray(0)
    private var routeMercY = DoubleArray(0)

    private val density = resources.displayMetrics.density
    private val dotRadius = (MarkerGeometry.DOT_RADIUS_DP * density).toFloat()
    private val touchSlopSq = ViewConfiguration.get(context).scaledTouchSlop.let { (it * it).toFloat() }
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
    private val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 3 * density
    }
    private val followRingHalo = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 7 * density
        color = Color.argb(96, 250, 204, 21)
    }
    private val followRing = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 3.5f * density
        color = Color.rgb(250, 204, 21)
    }
    private val routePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 4 * density
        color = Color.rgb(71, 85, 105)
        strokeJoin = Paint.Join.ROUND
        strokeCap = Paint.Cap.ROUND
    }
    private val text = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.WHITE
        textSize = (MarkerGeometry.LABEL_TEXT_SIZE_DP * density).toFloat()
        setShadowLayer(3 * density, 0f, 0f, Color.BLACK)
    }
    private val muted = Paint(text).apply { color = Color.rgb(148, 163, 184) }
    private val routePath = Path()
    private val arrow = Path()

    private val scaleDetector = ScaleGestureDetector(
        context,
        object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
            override fun onScale(detector: ScaleGestureDetector): Boolean {
                val v = viewport ?: return false
                val factor = detector.scaleFactor.toDouble()
                if (!factor.isFinite() || factor <= 0.0) return false
                val delta = log2(factor)
                if (delta == 0.0) return true
                val keepCenter = mode == Mode.FOLLOW_SELF || mode is Mode.FOLLOW_RIDER
                val next = if (keepCenter) {
                    v.zoomBy(delta)
                } else {
                    if (mode == Mode.FIT_ALL) setMode(Mode.FREE)
                    v.zoomAround(delta, detector.focusX.toDouble(), detector.focusY.toDouble(), width, height)
                }
                if (next != v) {
                    viewport = next
                    invalidate()
                }
                return true
            }
        },
    ).apply {
        // 關閉單指雙擊拖曳縮放，避免騎乘中誤觸，只接受真正的雙指捏合
        isQuickScaleEnabled = false
        isStylusScaleEnabled = false
    }

    init {
        setBackgroundColor(Color.rgb(15, 23, 42))
    }

    private fun setMode(next: Mode) {
        if (mode == next) return
        mode = next
        onModeChanged?.invoke(next)
    }

    fun update(markers: List<RiderMarker>, route: List<Pair<Double, Double>>) {
        this.markers = markers
        this.markerLabels = Array(markers.size) { i -> markerLabel(markers[i]) }
        if (route !== this.route) {
            this.route = route
            routeMercX = DoubleArray(route.size) { i -> Viewport.mercX(route[i].second) }
            routeMercY = DoubleArray(route.size) { i -> Viewport.mercY(route[i].first) }
        }
        when (val m = mode) {
            Mode.FIT_ALL -> fitAll()
            Mode.FOLLOW_SELF -> centerOnSelf(keepZoom = true)
            is Mode.FOLLOW_RIDER -> centerOnRiderOrFallback(m.riderId)
            Mode.FREE -> if (viewport == null) fitAll()
        }
        invalidate()
    }

    fun showAll() {
        setMode(Mode.FIT_ALL)
        fitAll()
        invalidate()
    }

    fun showSelf() {
        setMode(Mode.FOLLOW_SELF)
        centerOnSelf(keepZoom = false)
        invalidate()
    }

    fun followRider(riderId: String) {
        val target = markers.firstOrNull { it.riderId == riderId } ?: return
        if (!target.online) return
        setMode(Mode.FOLLOW_RIDER(riderId))
        val z = viewport?.zoom ?: Viewport.DEFAULT_ZOOM
        viewport = Viewport.centeredOn(target.lat, target.lng, z)
        invalidate()
    }

    fun zoom(delta: Double) {
        val v = viewport ?: return
        val next = v.zoomBy(delta)
        // 「看全部」時手動縮放改自由模式；跟隨自己或車友時保持跟隨
        if (mode == Mode.FIT_ALL) setMode(Mode.FREE)
        if (next != v) {
            viewport = next
            invalidate()
        }
    }

    private fun fitAll() {
        if (width == 0 || height == 0) return
        // 沒有車友位置時先顯示整條路線
        val all = markers.map { it.lat to it.lng }.ifEmpty { route }
        viewport = Viewport.fit(all, width, height, paddingPx = (40 * density).toInt()) ?: viewport
    }

    private fun centerOnSelf(keepZoom: Boolean) {
        val me = markers.firstOrNull { it.isSelf } ?: return fitAll()
        val z = if (keepZoom) viewport?.zoom ?: Viewport.DEFAULT_ZOOM else Viewport.DEFAULT_ZOOM
        viewport = Viewport.centeredOn(me.lat, me.lng, z)
    }

    private fun centerOnRiderOrFallback(riderId: String) {
        val target = markers.firstOrNull { it.riderId == riderId }
        if (target == null || !target.online) {
            setMode(Mode.FIT_ALL)
            fitAll()
            return
        }
        val z = viewport?.zoom ?: Viewport.DEFAULT_ZOOM
        viewport = Viewport.centeredOn(target.lat, target.lng, z)
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        when (val m = mode) {
            Mode.FIT_ALL -> fitAll()
            Mode.FOLLOW_SELF -> centerOnSelf(keepZoom = viewport != null)
            is Mode.FOLLOW_RIDER -> centerOnRiderOrFallback(m.riderId)
            Mode.FREE -> if (viewport == null) fitAll()
        }
    }

    // ───────── 拖曳平移、雙指縮放與點選車友 ─────────

    private var downX = 0f
    private var downY = 0f
    private var lastX = 0f
    private var lastY = 0f
    private var activePointerId = MotionEvent.INVALID_POINTER_ID
    private var isDragging = false
    private var hadMultiTouch = false

    override fun onTouchEvent(event: MotionEvent): Boolean {
        scaleDetector.onTouchEvent(event)
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                downX = event.x
                downY = event.y
                lastX = event.x
                lastY = event.y
                activePointerId = event.getPointerId(0)
                isDragging = false
                hadMultiTouch = false
            }
            MotionEvent.ACTION_POINTER_DOWN -> {
                hadMultiTouch = true
                isDragging = false
                activePointerId = MotionEvent.INVALID_POINTER_ID
            }
            MotionEvent.ACTION_MOVE -> {
                if (scaleDetector.isInProgress || event.pointerCount > 1 || hadMultiTouch) {
                    return true
                }
                val idx = event.findPointerIndex(activePointerId)
                if (idx < 0) return true
                val x = event.getX(idx)
                val y = event.getY(idx)
                if (!isDragging) {
                    val ddx = x - downX
                    val ddy = y - downY
                    if (ddx * ddx + ddy * ddy < touchSlopSq) return true
                    isDragging = true
                    lastX = x
                    lastY = y
                    return true
                }
                val v = viewport ?: return true
                val dx = x - lastX
                val dy = y - lastY
                if (dx == 0f && dy == 0f) return true
                viewport = v.panByPixels(dx.toDouble(), dy.toDouble())
                setMode(Mode.FREE)
                lastX = x
                lastY = y
                invalidate()
            }
            MotionEvent.ACTION_UP -> {
                if (!isDragging && !hadMultiTouch) {
                    handleTap(event.x.toDouble(), event.y.toDouble())
                    performClick()
                }
                activePointerId = MotionEvent.INVALID_POINTER_ID
                isDragging = false
                hadMultiTouch = false
            }
            MotionEvent.ACTION_CANCEL -> {
                activePointerId = MotionEvent.INVALID_POINTER_ID
                isDragging = false
                hadMultiTouch = false
            }
        }
        return true
    }

    private fun handleTap(tapX: Double, tapY: Double) {
        val v = viewport ?: return
        val hitId = hitTestRider(
            tapX = tapX,
            tapY = tapY,
            viewport = v,
            widthPx = width,
            heightPx = height,
            markers = markers,
            density = density.toDouble(),
            measureLabelWidthPx = { label -> text.measureText(label).toDouble() },
        )
        // 點空白處不改變模式，避免騎乘中誤觸跳畫面
        if (hitId != null) followRider(hitId)
    }

    override fun performClick(): Boolean = super.performClick()

    // ───────── 繪製（零配置） ─────────

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val v = viewport
        if (v == null) {
            canvas.drawText("等待車友位置…", 16 * density, 40 * density, muted)
            return
        }
        val scale = 256.0 * Math.pow(2.0, v.zoom)
        val cx = Viewport.mercX(v.centerLng) * scale
        val cy = Viewport.mercY(v.centerLat) * scale
        val halfW = width * 0.5
        val halfH = height * 0.5

        drawRoute(canvas, scale, cx, cy, halfW, halfH)
        val followedId = (mode as? Mode.FOLLOW_RIDER)?.riderId
        var followedIndex = -1
        for (i in markers.indices) {
            if (markers[i].riderId == followedId) {
                followedIndex = i
            } else {
                drawMarker(canvas, markers[i], markerLabels[i], followed = false, scale, cx, cy, halfW, halfH)
            }
        }
        if (followedIndex >= 0) {
            drawMarker(canvas, markers[followedIndex], markerLabels[followedIndex], followed = true, scale, cx, cy, halfW, halfH)
        }
        drawScale(canvas, v)
        canvas.drawText("N ↑", width - 48 * density, 28 * density, muted)
    }

    private fun drawRoute(canvas: Canvas, scale: Double, cx: Double, cy: Double, halfW: Double, halfH: Double) {
        val n = routeMercX.size
        if (n < 2) return
        routePath.rewind()
        for (i in 0 until n) {
            val x = (routeMercX[i] * scale - cx + halfW).toFloat()
            val y = (routeMercY[i] * scale - cy + halfH).toFloat()
            if (i == 0) routePath.moveTo(x, y) else routePath.lineTo(x, y)
        }
        canvas.drawPath(routePath, routePaint)
    }

    private fun drawMarker(
        canvas: Canvas,
        m: RiderMarker,
        label: String,
        followed: Boolean,
        scale: Double,
        cx: Double,
        cy: Double,
        halfW: Double,
        halfH: Double,
    ) {
        val x = (Viewport.mercX(m.lng) * scale - cx + halfW).toFloat()
        val y = (Viewport.mercY(m.lat) * scale - cy + halfH).toFloat()
        val r = if (m.isSelf) dotRadius * MarkerGeometry.SELF_DOT_SCALE.toFloat() else dotRadius
        if (followed) {
            val ringRadius = r + 6 * density
            canvas.drawCircle(x, y, ringRadius, followRingHalo)
            canvas.drawCircle(x, y, ringRadius, followRing)
        }
        fill.color = m.colorArgb
        canvas.drawCircle(x, y, r, fill)
        stroke.color = when {
            m.isSelf -> Color.WHITE
            m.online -> Color.rgb(226, 232, 240)
            else -> Color.rgb(100, 116, 139)
        }
        canvas.drawCircle(x, y, r, stroke)
        m.headingDeg?.let { h ->
            canvas.save()
            canvas.rotate(h.toFloat(), x, y)
            arrow.rewind()
            arrow.moveTo(x, y - r - 9 * density)
            arrow.lineTo(x - 6 * density, y - r - 1 * density)
            arrow.lineTo(x + 6 * density, y - r - 1 * density)
            arrow.close()
            fill.color = stroke.color
            canvas.drawPath(arrow, fill)
            canvas.restore()
        }
        canvas.drawText(
            label,
            x + r + (MarkerGeometry.LABEL_GAP_DP * density).toFloat(),
            y + (MarkerGeometry.LABEL_BASELINE_OFFSET_DP * density).toFloat(),
            if (m.online) text else muted,
        )
    }

    private fun drawScale(canvas: Canvas, v: Viewport) {
        val mpp = v.metersPerPixel()
        val target = mpp * width / 4
        var idx = 0
        for (i in SCALE_STEPS.indices) {
            if (SCALE_STEPS[i] <= target) idx = i else break
        }
        val px = (SCALE_STEPS[idx] / mpp).toFloat()
        // 比例尺放右下角，避開左下角的浮動返回鍵
        val x0 = (width - 16 * density - px).coerceAtLeast((FLOATING_BACK_WIDTH_DP + 16) * density)
        val y0 = height - 16 * density
        stroke.color = Color.WHITE
        canvas.drawLine(x0, y0, x0 + px, y0, stroke)
        canvas.drawText(SCALE_LABELS[idx], x0, y0 - 8 * density, text)
    }

    companion object {
        private val SCALE_STEPS = doubleArrayOf(
            10.0, 20.0, 50.0, 100.0, 200.0, 500.0,
            1000.0, 2000.0, 5000.0, 10_000.0, 20_000.0, 50_000.0,
        )
        private val SCALE_LABELS = arrayOf(
            "10 m", "20 m", "50 m", "100 m", "200 m", "500 m",
            "1 km", "2 km", "5 km", "10 km", "20 km", "50 km",
        )
    }
}
