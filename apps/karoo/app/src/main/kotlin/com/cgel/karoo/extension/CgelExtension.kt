package com.cgel.karoo.extension

import android.content.Intent
import android.util.Log
import com.cgel.karoo.AppGraph
import com.cgel.karoo.BuildConfig
import com.cgel.karoo.R
import com.cgel.karoo.core.Poi
import com.cgel.karoo.core.Polyline
import com.cgel.karoo.core.QuickChat
import com.cgel.karoo.core.RiderMarker
import com.cgel.karoo.core.RiderMarkers
import com.cgel.karoo.core.markerInitial
import com.cgel.karoo.core.poiIconKey
import com.cgel.karoo.core.poiSymbolId
import com.cgel.karoo.graph
import com.cgel.karoo.ui.RiderMapActivity
import io.hammerhead.karooext.extension.DataTypeImpl
import io.hammerhead.karooext.extension.KarooExtension
import io.hammerhead.karooext.internal.Emitter
import io.hammerhead.karooext.models.HidePolyline
import io.hammerhead.karooext.models.HideSymbols
import io.hammerhead.karooext.models.MapEffect
import io.hammerhead.karooext.models.ShowPolyline
import io.hammerhead.karooext.models.ShowSymbols
import io.hammerhead.karooext.models.Symbol
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch
import java.util.concurrent.ConcurrentHashMap

/**
 * Karoo 擴充進入點。上傳與狀態都在 [AppGraph]，這裡只負責：
 * - 讓 Karoo 系統綁定時把程序帶起來（Application.onCreate 會啟動上傳迴圈）
 * - 地圖圖層：活動路線，以及其他車友（顏色 + 名字首字）
 * - 資料欄位：約騎儀表板（dash-combined）、約騎聊天（dash-chat）
 * - 控制器按鍵動作：打開車友地圖畫面與快速發話
 */
class CgelExtension : KarooExtension("cgel", BuildConfig.VERSION_NAME) {

    override val types: List<DataTypeImpl> by lazy {
        listOf(
            CombinedDashDataType(extension, graph),
            DashChatDataType(extension, graph),
        )
    }

    override fun startMap(emitter: Emitter<MapEffect>) {
        val g = graph
        val release = g.acquireMap()
        Log.i(AppGraph.TAG, "map layer started")
        val ridersJob = g.scope.launch {
            var shown = emptySet<String>()
            g.poller.latest.collect { fetched ->
                val selfId = g.session.pairing?.rider?.id
                // 自己的位置 Karoo 本來就畫了，不重複
                val markers = fetched?.let { RiderMarkers.from(it.snapshot, selfId) }
                    ?.filterNot { it.isSelf }
                    .orEmpty()
                val symbols = markers.map(::toSymbol)
                val ids = symbols.mapTo(HashSet()) { it.id }
                val gone = shown - ids
                if (gone.isNotEmpty()) emitter.onNext(HideSymbols(gone.toList()))
                if (symbols.isNotEmpty()) emitter.onNext(ShowSymbols(symbols))
                shown = ids
            }
        }
        val supportJob = g.scope.launch {
            g.poller.latest.collectSupportSymbols { emitter.onNext(it) }
        }
        val routeJob = g.scope.launch {
            var drawn = false
            g.routeLoader.route.collect { shape ->
                val pts = shape?.points.orEmpty()
                if (pts.size >= 2) {
                    emitter.onNext(ShowPolyline(ROUTE_ID, Polyline.encode(pts), getColor(R.color.route_line), ROUTE_WIDTH))
                    drawn = true
                } else if (drawn) {
                    emitter.onNext(HidePolyline(ROUTE_ID))
                    drawn = false
                }
            }
        }
        // 沿線地點：與 ridersJob 分開，只在清單或開關改變時送一次，騎乘中不重複發
        val poisJob = g.scope.launch {
            var shownPois = emptySet<String>()
            combine(g.poiLoader.pois, g.showPois) { pois, on -> pois to on }
                .collect { (pois, on) ->
                    val symbols = if (on) pois.orEmpty().map(::toPoiSymbol) else emptyList()
                    val ids = symbols.mapTo(HashSet()) { it.id }
                    val gone = shownPois - ids
                    if (gone.isNotEmpty()) emitter.onNext(HideSymbols(gone.toList()))
                    if (symbols.isNotEmpty()) emitter.onNext(ShowSymbols(symbols))
                    shownPois = ids
                }
        }
        emitter.setCancellable {
            Log.i(AppGraph.TAG, "map layer stopped")
            ridersJob.cancel()
            supportJob.cancel()
            routeJob.cancel()
            poisJob.cancel()
            release()
        }
    }

    override fun onBonusAction(actionId: String) {
        if (actionId == ACTION_OPEN_MAP) {
            // 從背景服務開畫面可能被 Android 的背景啟動限制擋下；擋下時沒有副作用
            runCatching {
                startActivity(
                    Intent(this, RiderMapActivity::class.java)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
                )
            }.onFailure { Log.w(AppGraph.TAG, "cannot open map from bonus action", it) }
            return
        }
        val customSlot = QuickChat.customSlotFromBonusActionId(actionId)
        if (customSlot != null) {
            graph.triggerCustomQuickChat(customSlot)
            return
        }
        val quickId = QuickChat.fromBonusActionId(actionId)
        if (quickId != null) {
            graph.triggerQuickChat(quickId)
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // 僅 debug 版允許透過 adb 觸發 BonusAction 或切換預覽心率做實機驗證
        if (BuildConfig.DEBUG) {
            when (intent?.action) {
                DEBUG_ACTION_BONUS -> {
                    val actionId = intent.getStringExtra(EXTRA_ACTION_ID)
                    if (!actionId.isNullOrBlank()) {
                        Log.i(AppGraph.TAG, "debug trigger bonus action: $actionId")
                        onBonusAction(actionId)
                    }
                }
                DEBUG_ACTION_PREVIEW_HR -> {
                    val bpm = intent.getIntExtra(EXTRA_HR_BPM, -1)
                    graph.debugPreviewHrBpm = bpm.takeIf { it in 20..250 }
                    Log.i(AppGraph.TAG, "debug preview hrBpm=${graph.debugPreviewHrBpm}")
                }
            }
        }
        return START_NOT_STICKY
    }

    /**
     * 沿線地點用自訂 drawable（ic_poi_<key>，顏色照網頁 CATEGORY_STYLE）。
     * Symbol.Icon 不帶名稱與里程欄位（1.1.9 只有 id/lat/lng/iconRes/orientation），
     * 所以這裡不送名稱；要名稱請看網頁版。
     */
    private fun toPoiSymbol(p: Poi): Symbol.Icon {
        return Symbol.Icon(
            id = poiSymbolId(p),
            lat = p.lat,
            lng = p.lng,
            iconRes = poiIconRes(poiIconKey(p.category)),
            orientation = 0f,
        )
    }

    private fun poiIconRes(key: String): Int = when (key) {
        "convenience" -> R.drawable.ic_poi_convenience
        "fuel" -> R.drawable.ic_poi_fuel
        "water" -> R.drawable.ic_poi_water
        "toilet" -> R.drawable.ic_poi_toilet
        "bike_shop" -> R.drawable.ic_poi_bike_shop
        "police" -> R.drawable.ic_poi_police
        "train_station" -> R.drawable.ic_poi_train_station
        "favorite" -> R.drawable.ic_poi_favorite
        else -> R.drawable.ic_poi_other
    }

    private val iconIds = ConcurrentHashMap<String, Int>()

    /** 建置時產生的 ic_rider_<色>_<字>[_off]；找不到（理論上不會）就退回純色圓點 */
    private fun letterIcon(paletteIndex: Int, initial: Char, online: Boolean): Int {
        val name = "ic_rider_${paletteIndex}_$initial${if (online) "" else "_off"}"
        return iconIds.getOrPut(name) {
            @Suppress("DiscouragedApi")
            resources.getIdentifier(name, "drawable", packageName)
        }
    }

    private fun toSymbol(m: RiderMarker): Symbol.Icon {
        val initial = markerInitial(m.name)
        val letterRes = initial?.let { letterIcon(m.paletteIndex, it, m.online) } ?: 0
        return if (letterRes != 0) {
            // 有字的圖示不旋轉（字轉了看不懂），所以不顯示方向
            Symbol.Icon(id = "rider-${m.riderId}", lat = m.lat, lng = m.lng, iconRes = letterRes, orientation = 0f)
        } else {
            Symbol.Icon(
                id = "rider-${m.riderId}",
                lat = m.lat,
                lng = m.lng,
                iconRes = (if (m.online) ONLINE_ICONS else OFFLINE_ICONS)[m.paletteIndex],
                orientation = (m.headingDeg ?: 0.0).toFloat(),
            )
        }
    }

    companion object {
        const val ACTION_OPEN_MAP = "open-rider-map"
        const val DEBUG_ACTION_BONUS = "com.cgel.karoo.DEBUG_BONUS_ACTION"
        const val EXTRA_ACTION_ID = "actionId"
        const val DEBUG_ACTION_PREVIEW_HR = "com.cgel.karoo.DEBUG_PREVIEW_HR"
        const val EXTRA_HR_BPM = "hrBpm"
        private const val ROUTE_ID = "event-route"
        private const val ROUTE_WIDTH = 6

        /** 不帶字的圓點（含方向小三角），名字不是英數字開頭時用 */
        private val ONLINE_ICONS = intArrayOf(
            R.drawable.ic_rider_0, R.drawable.ic_rider_1, R.drawable.ic_rider_2, R.drawable.ic_rider_3,
            R.drawable.ic_rider_4, R.drawable.ic_rider_5, R.drawable.ic_rider_6, R.drawable.ic_rider_7,
            R.drawable.ic_rider_8, R.drawable.ic_rider_9, R.drawable.ic_rider_10, R.drawable.ic_rider_11,
            R.drawable.ic_rider_12, R.drawable.ic_rider_13, R.drawable.ic_rider_14, R.drawable.ic_rider_15,
            R.drawable.ic_rider_16, R.drawable.ic_rider_17, R.drawable.ic_rider_18, R.drawable.ic_rider_19,
        )
        private val OFFLINE_ICONS = intArrayOf(
            R.drawable.ic_rider_0_off, R.drawable.ic_rider_1_off, R.drawable.ic_rider_2_off,
            R.drawable.ic_rider_3_off, R.drawable.ic_rider_4_off, R.drawable.ic_rider_5_off,
            R.drawable.ic_rider_6_off, R.drawable.ic_rider_7_off, R.drawable.ic_rider_8_off,
            R.drawable.ic_rider_9_off, R.drawable.ic_rider_10_off, R.drawable.ic_rider_11_off,
            R.drawable.ic_rider_12_off, R.drawable.ic_rider_13_off, R.drawable.ic_rider_14_off,
            R.drawable.ic_rider_15_off, R.drawable.ic_rider_16_off, R.drawable.ic_rider_17_off,
            R.drawable.ic_rider_18_off, R.drawable.ic_rider_19_off,
        )
    }
}
