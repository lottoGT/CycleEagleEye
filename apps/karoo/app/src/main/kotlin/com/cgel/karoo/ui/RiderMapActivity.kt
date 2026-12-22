package com.cgel.karoo.ui

import android.app.Activity
import android.graphics.Color
import android.os.Bundle
import android.util.TypedValue
import android.view.ViewGroup
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.TextView
import com.cgel.karoo.core.RiderMarkers
import com.cgel.karoo.core.SessionState
import com.cgel.karoo.core.formatFollowedRiderInfo
import com.cgel.karoo.graph
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/**
 * 車友地圖：所有車手以各自顏色顯示，離線者變暗。
 * 支援單指拖曳、雙指縮放、點選車友跟隨查看資料，以及底部「縮小、放大、我（鎖回自己）、全部」四顆大按鈕。
 */
class RiderMapActivity : Activity() {
    private val scope = MainScope()
    private var job: Job? = null
    private var releaseMap: (() -> Unit)? = null

    private lateinit var map: RiderMapView
    private lateinit var info: TextView
    internal lateinit var backButton: ImageButton

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        map = RiderMapView(this).apply {
            onModeChanged = { renderInfo() }
        }
        info = TextView(this).apply {
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            setBackgroundColor(Color.argb(160, 0, 0, 0))
            setPadding(dp(10), dp(6), dp(10), dp(6))
        }
        val buttons = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setBackgroundColor(Color.BLACK)
            addView(mapButton("－") { map.zoom(-1.0) })
            addView(mapButton("＋") { map.zoom(1.0) })
            addView(mapButton("我") { map.showSelf() })
            addView(mapButton("全部") { map.showAll() })
        }
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            val frame = FrameLayout(this@RiderMapActivity).apply {
                addView(map, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
                addView(info, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
            }
            addView(frame, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
            addView(buttons, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(72)))
        }
        // 浮動返回鍵置於底部四顆地圖按鈕上方（72 + 12 = 84 dp），不遮擋任何操作鍵
        val (wrapped, back) = wrapWithFloatingBackButton(root, bottomMarginDp = 84) {
            handleBackNavigation()
        }
        backButton = back
        setContentView(wrapped)
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        handleBackNavigation()
    }

    /** 觸控返回鍵與實體返回鍵共用：只關閉地圖畫面回主畫面，不影響背景遙測上傳。 */
    internal fun handleBackNavigation() {
        finish()
    }

    private fun mapButton(text: String, onClick: () -> Unit) = Button(this).apply {
        this.text = text
        isAllCaps = false
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 20f)
        maxLines = 1
        setPadding(0, 0, 0, 0)
        layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f)
        setOnClickListener { onClick() }
    }

    override fun onStart() {
        super.onStart()
        val g = graph
        releaseMap = g.acquireMap()
        job = scope.launch {
            launch {
                combine(g.poller.latest, g.routeLoader.route, g.session.state) { snap, route, state ->
                    Triple(snap, route, state)
                }.collect { (snap, route, state) ->
                    if (state is SessionState.Ended || state is SessionState.Finished || state is SessionState.Rejected || state is SessionState.Unpaired) {
                        map.update(emptyList(), emptyList())
                        info.text = describe(state)
                        return@collect
                    }
                    val selfId = (state as? SessionState.Active)?.pairing?.rider?.id
                    val markers = snap?.let { RiderMarkers.from(it.snapshot, selfId) }.orEmpty()
                    map.update(markers, route?.points.orEmpty())
                    renderInfo()
                }
            }
            // 「N 秒前」每秒更新
            launch {
                while (isActive) {
                    delay(1_000)
                    renderInfo()
                }
            }
        }
    }

    private fun renderInfo() {
        val g = graph
        val state = g.session.state.value
        if (state !is SessionState.Waiting && state !is SessionState.Uploading) return
        val snap = g.poller.latest.value
        val offline = g.poller.lastError.value != null || (state is SessionState.Uploading && state.offline)
        val nextText = if (snap == null) {
            if (offline) {
                "目前無法連線，請確認手機的 Hammerhead App 連線"
            } else {
                "載入中…"
            }
        } else {
            val followedId = (map.mode as? RiderMapView.Mode.FOLLOW_RIDER)?.riderId
            val followedText = followedId?.let { id ->
                val selfId = (state as? SessionState.Active)?.pairing?.rider?.id
                formatFollowedRiderInfo(snap.snapshot, id, selfId, stale = offline)
            }
            followedText ?: run {
                val online = snap.snapshot.states.count { it.online }
                val total = snap.snapshot.states.size
                val age = ((System.currentTimeMillis() - snap.fetchedAt) / 1000).coerceAtLeast(0)
                val routeFailed = !offline &&
                    (state as? SessionState.Active)?.pairing?.event?.routeId != null &&
                    g.routeLoader.route.value == null &&
                    g.routeLoader.lastError.value != null
                val suffix = when {
                    offline -> "・連線中斷"
                    routeFailed -> "・路線載入失敗"
                    else -> ""
                }
                "$online/$total 位在線・${age} 秒前更新$suffix"
            }
        }
        if (info.text != nextText) info.text = nextText
    }

    override fun onStop() {
        job?.cancel()
        releaseMap?.invoke()
        releaseMap = null
        super.onStop()
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }
}
