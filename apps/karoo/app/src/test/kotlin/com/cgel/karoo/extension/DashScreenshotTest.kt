package com.cgel.karoo.extension

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import com.cgel.karoo.core.ChatLayout
import com.cgel.karoo.core.ChatStatus
import com.cgel.karoo.core.ChatViewState
import com.cgel.karoo.core.CombinedDashLayout
import com.cgel.karoo.core.DashChatItem
import com.cgel.karoo.core.DashChatMessage
import com.cgel.karoo.core.EndReason
import com.cgel.karoo.core.EventStatus
import com.cgel.karoo.core.Pairing
import com.cgel.karoo.core.PowerTraceBuffer
import com.cgel.karoo.core.PowerZone
import com.cgel.karoo.core.RelativeWind
import com.cgel.karoo.core.RideEvent
import com.cgel.karoo.core.Rider
import com.cgel.karoo.core.SessionState
import com.cgel.karoo.core.WindKind
import com.cgel.karoo.ui.TestCgelApp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/**
 * 以 Robolectric Native Graphics（Skia）在 JVM 上渲染 Karoo 3 儀表板主要畫面：
 * 1. 全頁白（dash-full-light.png，480×800）
 * 2. 全頁黑（dash-full-dark.png，480×800）
 * 3. 半頁（dash-half-light.png，478×405）
 * 4. 功率斷線（dash-no-power.png，480×800）
 * 5. 地圖頁上方 1/4（dash-map-*.png，474×191，白底、黑底、無功率、無 FTP、活動已結束）
 * 6. 跨小時單圈時間（dash-full-hour.png，480×800）
 *
 * 預設輸出到 build/dash-screenshots；傳入 -Dcgel.screenshotOutDir=<dir> 可指定輸出目錄（例如 $TMPDIR）。
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = TestCgelApp::class, sdk = [34], qualifiers = "w274dp-h457dp-280dpi")
class DashScreenshotTest {
    private val now = 1_700_000_000_000L
    private val healthy = sampleUploadingState(now)
    private val hourLapMs = (3600 + 5 * 60 + 32) * 1_000L

    private fun outputDir(): File {
        val custom = System.getProperty("cgel.screenshotOutDir")?.trim().orEmpty()
        val dir = if (custom.isNotEmpty()) File(custom) else File("build/dash-screenshots")
        dir.mkdirs()
        return dir
    }

    private fun loadCjkTypefaces(): Pair<Typeface, Typeface> {
        val regularCandidates = listOf(
            "/System/Library/Fonts/STHeiti Light.ttc",
            "/System/Library/Fonts/STHeiti Medium.ttc",
            "/System/Library/Fonts/PingFang.ttc",
            "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
        )
        val boldCandidates = listOf(
            "/System/Library/Fonts/STHeiti Medium.ttc",
            "/System/Library/Fonts/PingFang.ttc",
            "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
        )
        val regular = regularCandidates.firstNotNullOfOrNull { p ->
            File(p).takeIf(File::exists)?.let { runCatching { Typeface.createFromFile(it) }.getOrNull() }
        } ?: Typeface.DEFAULT
        val boldBase = boldCandidates.firstNotNullOfOrNull { p ->
            File(p).takeIf(File::exists)?.let { runCatching { Typeface.createFromFile(it) }.getOrNull() }
        } ?: regular
        val bold = Typeface.create(boldBase, Typeface.BOLD)
        return regular to bold
    }

    private fun sampleUploadingState(nowMs: Long, offline: Boolean = false): SessionState.Uploading {
        val pairing = Pairing(
            serverUrl = "https://example.ts.net",
            eventId = "ev-preview",
            riderToken = "tok-preview",
            rider = Rider("r1", "ev-preview", "阿明", "a1", "#2563eb", 70.0, 250.0, true, true, true, 0L),
            event = RideEvent("ev-preview", "陽金約騎", startsAt = 0L, endsAt = Long.MAX_VALUE, status = EventStatus.LIVE),
        )
        return SessionState.Uploading(
            pairing = pairing,
            pending = if (offline) 3 else 0,
            offline = offline,
            lastAcceptedAt = nowMs - 5_000L,
            dropped = 0L,
        )
    }

    private fun renderToPng(
        w: Int,
        h: Int,
        layout: CombinedDashLayout,
        theme: DashTheme,
        model: CombinedDashModel,
        file: File,
    ): Bitmap {
        val (regular, bold) = loadCjkTypefaces()
        val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        CombinedDashRenderer(w, h, layout, theme, regularTypeface = regular, boldTypeface = bold).draw(canvas, model)
        file.outputStream().use { out ->
            assertTrue("PNG 輸出失敗：${file.absolutePath}", bmp.compress(Bitmap.CompressFormat.PNG, 100, out))
        }
        return bmp
    }

    private fun sampleModel(): CombinedDashModel {
        val climbTrace = previewPowerSeries(sprint = false)
        return CombinedDashModel(
            nowMs = now,
            sessionState = healthy,
            hrBpm = 162,
            cadenceRpm = 88,
            distanceM = 42_700.0,
            power3sW = climbTrace.last(),
            powerTrace = climbTrace,
            isPowerConnected = true,
            ftpW = 250.0,
            lapNpW = 231.0,
            lapElapsedTimeMs = (12 * 60 + 48) * 1_000L,
            speedMps = 28.4 / 3.6,
            gradePct = 6.5,
            wind = RelativeWind(WindKind.HEADWIND, 15.0, 195.0, 4.2, 6.0),
        )
    }

    @Test
    fun renderDashboardScreensToPng() {
        val outDir = outputDir()
        val fullLightModel = sampleModel()
        val climbTrace = fullLightModel.powerTrace
        val sprintTrace = previewPowerSeries(sprint = true)

        // 1. 全頁白（480×800）
        val fullLightFile = File(outDir, "dash-full-light.png")
        val fullLightBmp = renderToPng(480, 800, CombinedDashLayout.TALL, DashTheme.light(), fullLightModel, fullLightFile)
        assertEquals(480, fullLightBmp.width)
        assertEquals(800, fullLightBmp.height)
        assertEquals(Color.WHITE, fullLightBmp.getPixel(4, 4))

        // 圈時跨小時，只有右下欄的數值應改變。
        val hourModel = fullLightModel.copy(lapElapsedTimeMs = hourLapMs)
        val hourFile = File(outDir, "dash-full-hour.png")
        val hourBmp = renderToPng(480, 800, CombinedDashLayout.TALL, DashTheme.light(), hourModel, hourFile)
        fun leftColumns(bmp: Bitmap) = Bitmap.createBitmap(bmp, 0, 670, 307, 130)
        fun timeColumn(bmp: Bitmap) = Bitmap.createBitmap(bmp, 307, 670, 173, 130)
        assertTrue(leftColumns(fullLightBmp).sameAs(leftColumns(hourBmp)))
        assertFalse(timeColumn(fullLightBmp).sameAs(timeColumn(hourBmp)))

        // 2. 全頁黑（480×800，剛衝刺完）
        val fullDarkModel = fullLightModel.copy(
            power3sW = sprintTrace.last(),
            powerTrace = sprintTrace,
        )
        val fullDarkFile = File(outDir, "dash-full-dark.png")
        val fullDarkBmp = renderToPng(480, 800, CombinedDashLayout.TALL, DashTheme.dark(), fullDarkModel, fullDarkFile)
        assertEquals(480, fullDarkBmp.width)
        assertEquals(800, fullDarkBmp.height)
        assertEquals(Color.BLACK, fullDarkBmp.getPixel(4, 4))

        // 3. 半頁（478×405，白底）
        val halfFile = File(outDir, "dash-half-light.png")
        val halfBmp = renderToPng(478, 405, CombinedDashLayout.COMPACT_HALF, DashTheme.light(), fullLightModel, halfFile)
        assertEquals(478, halfBmp.width)
        assertEquals(405, halfBmp.height)
        assertEquals(Color.WHITE, halfBmp.getPixel(4, 4))

        // 4. 功率斷線（480×800，白底，無功率計）
        val noPowerModel = fullLightModel.copy(
            power3sW = null,
            powerTrace = List(PowerTraceBuffer.DEFAULT_SECONDS) { null },
            isPowerConnected = false,
            lapNpW = null,
        )
        val noPowerFile = File(outDir, "dash-no-power.png")
        val noPowerBmp = renderToPng(480, 800, CombinedDashLayout.TALL, DashTheme.light(), noPowerModel, noPowerFile)
        assertEquals(480, noPowerBmp.width)
        assertEquals(800, noPowerBmp.height)
        assertNotEquals(
            "全頁白與功率斷線圖表區域應明顯不同",
            fullLightBmp.getPixel(200, 350),
            noPowerBmp.getPixel(200, 350),
        )

        fun mapShot(name: String, model: CombinedDashModel, theme: DashTheme = DashTheme.light()): Bitmap {
            val layout = CombinedDashLayout.select(474, 191)
            val bmp = renderToPng(474, 191, layout, theme, model, File(outDir, "dash-map-$name.png"))
            assertEquals(474, bmp.width)
            assertEquals(191, bmp.height)
            assertEquals(theme.bg, bmp.getPixel(4, 4))
            assertEquals(theme.gridBorder, bmp.getPixel(237, 95))
            assertEquals(theme.gridBorder, bmp.getPixel(199, 160))
            assertEquals(theme.gridBorder, bmp.getPixel(336, 160))
            return bmp
        }

        val light = mapShot("light", fullLightModel)
        val dark = mapShot("dark", fullDarkModel, DashTheme.dark())
        val disconnected = mapShot("no-power", noPowerModel.copy(powerTrace = climbTrace))
        val noFtp = mapShot("no-ftp", fullLightModel.copy(ftpW = null))
        val ended = mapShot("ended", fullLightModel.copy(sessionState = SessionState.Ended(healthy.pairing, EndReason.SERVER)))

        // 檢查最後一秒的直條；斷線即使有歷史資料也不可繼續畫，無 FTP 則單色。
        assertEquals(PowerZone.Z4.colorArgb, light.getPixel(472, 57))
        assertEquals(PowerZone.Z6.colorArgb, dark.getPixel(472, 57))
        assertEquals(Color.WHITE, disconnected.getPixel(472, 57))
        assertEquals(DashTheme.light().primary, noFtp.getPixel(472, 57))
        assertEquals(Color.WHITE, noFtp.getPixel(12, 55))
        assertEquals(DashTheme.light().statusWarn, ended.getPixel(464, 10))
        assertEquals(Color.WHITE, light.getPixel(464, 10))
        // 警示僅覆蓋右上角，其他區域不得移位。
        assertTrue(Bitmap.createBitmap(light, 0, 20, 474, 171).sameAs(Bitmap.createBitmap(ended, 0, 20, 474, 171)))
    }

    @Test
    fun fullPageLapTimeFitsBesideDistanceEvenAtRemoteViewsSize() {
        data class Reading(val left: Float, val right: Float, val size: Float)

        val model = sampleModel().copy(distanceM = 123_400.0, lapElapsedTimeMs = hourLapMs)
        val (regular, bold) = loadCjkTypefaces()
        // 480×800 經 bitmapSizeFor 的 18 萬像素限制後約為 329×548。
        for ((w, h) in listOf(480 to 800, 329 to 548)) {
            val bottom = mutableMapOf<String, Reading>()
            val canvas = object : Canvas(Bitmap.createBitmap(w, h, Bitmap.Config.RGB_565)) {
                override fun drawText(text: String, x: Float, y: Float, paint: Paint) {
                    if (y > h * 0.84f) {
                        val width = paint.measureText(text)
                        val left = if (paint.textAlign == Paint.Align.RIGHT) x - width else x
                        bottom[text] = Reading(left, left + width, paint.textSize)
                    }
                    super.drawText(text, x, y, paint)
                }
            }
            CombinedDashRenderer(w, h, CombinedDashLayout.TALL, DashTheme.dark(), regular, bold).draw(canvas, model)
            val time = bottom.getValue("1:05:32")
            assertTrue(bottom.getValue("單圈時間").left > w * 0.64f)
            assertTrue(bottom.getValue("W").right < bottom.getValue("123.4").left)
            assertTrue(bottom.getValue("km").right < time.left && time.right <= w)
            for (value in listOf("231", "123.4", "1:05:32")) {
                assertTrue("$value 應至少 34 px", bottom.getValue(value).size >= 34f)
            }
        }
    }

    @Test
    fun rendersEdgeCasesWithoutCrash() {
        val offline = sampleUploadingState(now, offline = true)
        val (regular, bold) = loadCjkTypefaces()

        // 含缺值洞（不補 0 不內插）＋無 FTP（不顯示區間）＋離線警示條
        val gappedTrace: List<Double?> = List(90) { i ->
            when {
                i in 20..35 -> null
                i in 70..75 -> null
                else -> 180.0 + (i % 20) * 5.0
            }
        }
        val edgeModel = CombinedDashModel(
            nowMs = now,
            sessionState = offline,
            hrBpm = null,
            cadenceRpm = null,
            distanceM = null,
            power3sW = 210.0,
            powerTrace = gappedTrace,
            isPowerConnected = true,
            ftpW = null,
            lapNpW = null,
            lapElapsedTimeMs = null,
            speedMps = null,
            gradePct = null,
            wind = null,
        )

        for ((w, h, layout) in listOf(
            Triple(480, 800, CombinedDashLayout.TALL),
            Triple(478, 405, CombinedDashLayout.COMPACT_HALF),
            Triple(474, 150, CombinedDashLayout.MAP_QUARTER),
            Triple(474, 191, CombinedDashLayout.MAP_QUARTER),
            Triple(474, 260, CombinedDashLayout.MAP_QUARTER),
            Triple(478, 85, CombinedDashLayout.SINGLE_LINE),
        )) {
            val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
            CombinedDashRenderer(w, h, layout, DashTheme.light(), regular, bold).draw(Canvas(bmp), edgeModel)
            CombinedDashRenderer(w, h, layout, DashTheme.dark(), regular, bold).draw(Canvas(bmp), edgeModel)
            if (layout == CombinedDashLayout.MAP_QUARTER) {
                assertEquals(DashTheme.dark().statusWarn, bmp.getPixel(464, 10))
                assertEquals(Color.BLACK, bmp.getPixel(225, 48)) // 缺值區段留空
            }
            bmp.recycle()
        }
    }

    private fun sampleChatItems(): List<DashChatItem> = listOf(
        DashChatItem(
            DashChatMessage("c1", now - 360_000L, "rider", "小華", "我先在路口等大家慢慢來", null),
            receivedAt = now - 360_000L,
            highlightUntil = 0L,
        ),
        DashChatItem(
            DashChatMessage(
                "c2",
                now - 240_000L,
                "host",
                "主辦人",
                "風櫃嘴下坡濕滑請大家務必減速慢行，過彎不要壓白線，山下便利商店集合補水再繼續往萬里前進！",
                null,
            ),
            receivedAt = now - 240_000L,
            highlightUntil = 0L,
        ),
        DashChatItem(
            DashChatMessage("c3", now - 120_000L, "spectator", "小美", "衝啊 剩 2 公里登頂", null),
            receivedAt = now - 120_000L,
            highlightUntil = 0L,
        ),
        DashChatItem(
            DashChatMessage("c4", now - 45_000L, "rider", "大雄", "後輪破胎停路邊換內胎", DashChatMessage.MECHANICAL_QUICK_ID),
            receivedAt = now - 45_000L,
            highlightUntil = 0L,
        ),
        DashChatItem(
            DashChatMessage("c5", now - 5_000L, "rider", "阿明", "前面 7-11 補給，等你們！", null),
            receivedAt = now - 5_000L,
            highlightUntil = now + 25_000L,
        ),
    )

    private fun renderChatToPng(
        w: Int,
        h: Int,
        theme: DashTheme,
        items: List<DashChatItem>,
        file: File,
        viewW: Int = w,
        viewH: Int = h,
    ): Bitmap {
        val (regular, bold) = loadCjkTypefaces()
        val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        ChatRenderer(
            w = w,
            h = h,
            theme = theme,
            viewW = viewW,
            viewH = viewH,
            regularTypeface = regular,
            boldTypeface = bold,
        ).draw(Canvas(bmp), items, now, selfRiderName = "阿明", fallback = null)
        file.outputStream().use { out ->
            assertTrue("PNG 輸出失敗：${file.absolutePath}", bmp.compress(Bitmap.CompressFormat.PNG, 100, out))
        }
        return bmp
    }

    @Test
    fun renderChatScreensToPngAndVerifyLargeFontWithoutClipping() {
        val outDir = outputDir()
        val items = sampleChatItems()
        val (regular, bold) = loadCjkTypefaces()

        // 1. 整頁（480×800）淺色與深色
        val fullLight = renderChatToPng(480, 800, DashTheme.light(), items, File(outDir, "chat-full-light.png"))
        val fullDark = renderChatToPng(480, 800, DashTheme.dark(), items, File(outDir, "chat-full-dark.png"))
        assertEquals(DashTheme.light().chatNewStripe, fullLight.getPixel(4, 20))
        assertEquals(DashTheme.light().chatRiderBg, fullLight.getPixel(470, 20))
        assertEquals(DashTheme.dark().chatNewStripe, fullDark.getPixel(4, 20))
        assertEquals(DashTheme.dark().chatRiderBg, fullDark.getPixel(470, 20))

        // 2. 半頁（478×405）淺色與深色（空間不夠減少則數、不縮字）
        val halfLight = renderChatToPng(478, 405, DashTheme.light(), items, File(outDir, "chat-half-light.png"))
        val halfDark = renderChatToPng(478, 405, DashTheme.dark(), items, File(outDir, "chat-half-dark.png"))
        assertEquals(DashTheme.light().chatNewStripe, halfLight.getPixel(4, 20))
        assertEquals(DashTheme.dark().chatNewStripe, halfDark.getPixel(4, 20))

        // 半頁最新一則超過 3 行：最新一則完整顯示到 3 行並加「…」，舊訊息減少則數不縮字
        val halfLongItems = listOf(
            items[2],
            items[3],
            DashChatItem(
                DashChatMessage(
                    "c-long",
                    now - 3_000L,
                    "host",
                    "主辦人",
                    "風櫃嘴下坡濕滑請大家務必減速慢行，過彎不要壓白線，山下便利商店集合補水再繼續往萬里前進！",
                    null,
                ),
                receivedAt = now - 3_000L,
                highlightUntil = now + 27_000L,
            ),
        )
        renderChatToPng(478, 405, DashTheme.light(), halfLongItems, File(outDir, "chat-half-long-light.png"))

        // 3. 儀表板（1/4 高度）＋聊天（3/4 高度）合成圖，對照實機畫面檢視字級比例
        val dashModel = sampleModel()
        val photoMatchItems = listOf(
            DashChatItem(
                DashChatMessage("p1", now - 240_000L, "host", "主辦人", "風櫃嘴下坡濕滑，請減速", null),
                receivedAt = now - 240_000L,
                highlightUntil = 0L,
            ),
            DashChatItem(
                DashChatMessage("p2", now - 120_000L, "spectator", "小美", "衝啊 剩 2 公里登頂", null),
                receivedAt = now - 120_000L,
                highlightUntil = 0L,
            ),
            DashChatItem(
                DashChatMessage("p3", now - 5_000L, "rider", "阿明", "前面 7-11 補給，等你們！", null),
                receivedAt = now - 5_000L,
                highlightUntil = now + 25_000L,
            ),
        )
        for ((suffix, theme) in listOf("light" to DashTheme.light(), "dark" to DashTheme.dark())) {
            val totalW = 480
            val dashH = 191
            val chatH = 539
            val composite = Bitmap.createBitmap(totalW, dashH + chatH, Bitmap.Config.ARGB_8888)
            val canvas = Canvas(composite)
            CombinedDashRenderer(
                totalW,
                dashH,
                CombinedDashLayout.MAP_QUARTER,
                theme,
                regularTypeface = regular,
                boldTypeface = bold,
            ).draw(canvas, dashModel)
            canvas.save()
            canvas.translate(0f, dashH.toFloat())
            ChatRenderer(
                totalW,
                chatH,
                theme,
                regularTypeface = regular,
                boldTypeface = bold,
            ).draw(canvas, photoMatchItems, now, selfRiderName = "阿明", fallback = null)
            canvas.restore()
            val outFile = File(outDir, "chat-dash-combo-$suffix.png")
            outFile.outputStream().use { out ->
                assertTrue(composite.compress(Bitmap.CompressFormat.PNG, 100, out))
            }
            composite.recycle()
        }

        // 4. 驗證繪製出的文字不超出邊界，且內文字級遠大於舊版 20px、符合 ChatLayout 計算
        for ((w, h) in listOf(480 to 800, 480 to 539, 478 to 405, 474 to 191)) {
            val expectedTypo = ChatLayout.typographyFor(w, h)
            val drawnSizes = mutableListOf<Float>()
            val canvas = object : Canvas(Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)) {
                override fun drawText(text: String, x: Float, y: Float, paint: Paint) {
                    val width = paint.measureText(text)
                    val left = if (paint.textAlign == Paint.Align.RIGHT) x - width else x
                    assertTrue("${w}x${h} 文字左邊界超出：$text ($left)", left >= 0f)
                    assertTrue("${w}x${h} 文字右邊界超出：$text (${left + width} > $w)", left + width <= w + 1f)
                    val fm = paint.fontMetrics
                    assertTrue("${w}x${h} 文字頂端裁切：$text (${y + fm.ascent})", y + fm.ascent >= -1f)
                    assertTrue("${w}x${h} 文字底端裁切：$text (${y + fm.descent} > $h)", y + fm.descent <= h + 1f)
                    drawnSizes.add(paint.textSize)
                    super.drawText(text, x, y, paint)
                }
            }
            ChatRenderer(w, h, DashTheme.light(), regularTypeface = regular, boldTypeface = bold)
                .draw(canvas, items, now, selfRiderName = "阿明", fallback = null)
            assertTrue("${w}x${h} 應有繪製內文字級 ${expectedTypo.bodyTextSizePx}", expectedTypo.bodyTextSizePx in drawnSizes)
            assertTrue("${w}x${h} 內文字級應 >= 32px", drawnSizes.max() >= 32f)
        }

        // 5. 邊界尺寸：RemoteViews 縮圖（329×548 對應 480×800）、極矮單排、窄欄、空訊息、未配對
        val edgeCases = listOf(
            Triple(329, 548, 480 to 800),
            Triple(474, 191, 474 to 191),
            Triple(478, 85, 478 to 85),
            Triple(236, 400, 236 to 400),
        )
        for ((bmpW, bmpH, view) in edgeCases) {
            val bmp = Bitmap.createBitmap(bmpW, bmpH, Bitmap.Config.RGB_565)
            val renderer = ChatRenderer(bmpW, bmpH, DashTheme.dark(), view.first, view.second, regular, bold)
            renderer.draw(Canvas(bmp), items, now, selfRiderName = "阿明", fallback = null)
            renderer.draw(Canvas(bmp), emptyList(), now, selfRiderName = "阿明", fallback = null)
            renderer.draw(Canvas(bmp), items, now, selfRiderName = "阿明", fallback = "未配對")
            bmp.recycle()
        }
    }

    @Test
    fun renderSplitDashAndOfflineStatesToPng() {
        val outDir = outputDir()
        val (regular, bold) = loadCjkTypefaces()
        val dashModel = sampleModel()
        val offlineModel = dashModel.copy(
            sessionState = sampleUploadingState(now, offline = true),
            dashOffline = true,
        )
        val splitChatItems = listOf(
            DashChatItem(
                DashChatMessage("s0", now - 300_000L, "rider", "小華", "我先在路口等大家", null),
                receivedAt = now - 300_000L,
                highlightUntil = 0L,
            ),
            DashChatItem(
                DashChatMessage("s1", now - 240_000L, "host", "主辦人", "風櫃嘴下坡濕滑，請減速", null),
                receivedAt = now - 240_000L,
                highlightUntil = 0L,
            ),
            DashChatItem(
                DashChatMessage("s2", now - 120_000L, "spectator", "小美", "衝啊 剩 2 公里登頂", null),
                receivedAt = now - 120_000L,
                highlightUntil = 0L,
            ),
            DashChatItem(
                DashChatMessage("s3", now - 5_000L, "rider", "阿明", "前面 7-11 補給，等你們！", null),
                receivedAt = now - 5_000L,
                highlightUntil = now + 25_000L,
            ),
        )

        fun saveSplit(
            name: String,
            theme: DashTheme,
            model: CombinedDashModel,
            chatState: ChatViewState,
            w: Int = 480,
            h: Int = 800,
            viewW: Int = w,
            viewH: Int = h,
        ): Bitmap {
            val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
            SplitDashRenderer(
                w = w,
                h = h,
                theme = theme,
                viewW = viewW,
                viewH = viewH,
                regularTypeface = regular,
                boldTypeface = bold,
            ).draw(Canvas(bmp), model, chatState, selfRiderName = "阿明")
            val file = File(outDir, name)
            file.outputStream().use { out ->
                assertTrue("PNG 輸出失敗：${file.absolutePath}", bmp.compress(Bitmap.CompressFormat.PNG, 100, out))
            }
            return bmp
        }

        fun saveChatState(
            name: String,
            theme: DashTheme,
            chatState: ChatViewState,
            w: Int = 480,
            h: Int = 800,
        ): Bitmap {
            val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
            ChatRenderer(
                w = w,
                h = h,
                theme = theme,
                regularTypeface = regular,
                boldTypeface = bold,
            ).draw(Canvas(bmp), chatState, now, selfRiderName = "阿明")
            val file = File(outDir, name)
            file.outputStream().use { out ->
                assertTrue("PNG 輸出失敗：${file.absolutePath}", bmp.compress(Bitmap.CompressFormat.PNG, 100, out))
            }
            return bmp
        }

        // 1. 480×800 整頁「儀表板＋聊天」淺色與深色（含 3 則以上聊天）
        val onlineMessages = ChatViewState.Messages(splitChatItems, offlineBanner = null)
        val splitLight = saveSplit("split-full-light.png", DashTheme.light(), dashModel, onlineMessages)
        val splitDark = saveSplit("split-full-dark.png", DashTheme.dark(), dashModel, onlineMessages)
        // 上半為儀表板底色、中間 y=399 為分隔線、下半頂端有最新訊息黃條與車手藍底
        assertEquals(Color.WHITE, splitLight.getPixel(4, 4))
        assertEquals(DashTheme.light().gridBorder, splitLight.getPixel(240, 399))
        assertEquals(DashTheme.light().chatNewStripe, splitLight.getPixel(4, 420))
        assertEquals(DashTheme.light().chatRiderBg, splitLight.getPixel(470, 420))

        assertEquals(Color.BLACK, splitDark.getPixel(4, 4))
        assertEquals(DashTheme.dark().gridBorder, splitDark.getPixel(240, 399))
        assertEquals(DashTheme.dark().chatNewStripe, splitDark.getPixel(4, 420))
        assertEquals(DashTheme.dark().chatRiderBg, splitDark.getPixel(470, 420))

        // 驗證下半部確實畫出 3 則以上聊天（s3、s2、s1 皆存在）
        val drawnTexts = mutableListOf<String>()
        val probeCanvas = object : Canvas(Bitmap.createBitmap(480, 800, Bitmap.Config.ARGB_8888)) {
            override fun drawText(text: String, x: Float, y: Float, paint: Paint) {
                drawnTexts += text
                super.drawText(text, x, y, paint)
            }
        }
        SplitDashRenderer(480, 800, DashTheme.light(), regularTypeface = regular, boldTypeface = bold)
            .draw(probeCanvas, dashModel, onlineMessages, selfRiderName = "阿明")
        assertTrue("應顯示第 1 則（阿明）", drawnTexts.any { it.contains("7-11") })
        assertTrue("應顯示第 2 則（小美）", drawnTexts.any { it.contains("衝啊") })
        assertTrue("應顯示第 3 則（主辦人）", drawnTexts.any { it.contains("風櫃嘴") })

        // 2. 離線狀態：無舊訊息（顯示 Hammerhead App 連線提示，不可出現「尚無聊天訊息」）
        val offlineEmpty = ChatViewState.OfflineEmpty(ChatStatus.OFFLINE_EMPTY_MESSAGE)
        val splitOfflineEmpty = saveSplit("split-offline-empty-light.png", DashTheme.light(), offlineModel, offlineEmpty)
        assertEquals(DashTheme.light().statusWarn, splitOfflineEmpty.getPixel(16, 415))
        saveChatState("chat-offline-empty-light.png", DashTheme.light(), offlineEmpty)
        saveChatState("chat-offline-empty-dark.png", DashTheme.dark(), offlineEmpty)

        // 3. 離線狀態：保留舊訊息＋頂部「離線中．上次更新 HH:MM」
        val offlineStale = ChatViewState.Messages(
            items = splitChatItems,
            offlineBanner = "離線中．上次更新 08:35",
        )
        val splitOfflineStale = saveSplit("split-offline-stale-light.png", DashTheme.light(), offlineModel, offlineStale)
        assertEquals(DashTheme.light().statusWarn, splitOfflineStale.getPixel(16, 415))
        saveChatState("chat-offline-stale-light.png", DashTheme.light(), offlineStale)
        saveChatState("chat-offline-stale-dark.png", DashTheme.dark(), offlineStale)

        // 4. 非整頁與 RemoteViews 縮放邊界不當機：478×642、478×405、474×191（退回只顯示聊天）、329×548
        for ((bmpW, bmpH, view) in listOf(
            Triple(478, 642, 478 to 642),
            Triple(478, 405, 478 to 405),
            Triple(474, 191, 474 to 191),
            Triple(329, 548, 480 to 800),
        )) {
            val bmp = Bitmap.createBitmap(bmpW, bmpH, Bitmap.Config.RGB_565)
            val renderer = SplitDashRenderer(bmpW, bmpH, DashTheme.dark(), view.first, view.second, regular, bold)
            renderer.draw(Canvas(bmp), dashModel, onlineMessages, selfRiderName = "阿明")
            renderer.draw(Canvas(bmp), offlineModel, offlineEmpty, selfRiderName = "阿明")
            renderer.draw(Canvas(bmp), offlineModel, offlineStale, selfRiderName = "阿明")
            bmp.recycle()
        }
    }

    @Test
    fun renderZoomDashboardScreensToPng() {
        val outDir = outputDir()
        val (regular, bold) = loadCjkTypefaces()
        val ftp = 250.0 // Z2: 137.5..187.5W, Z3: 187.5..225W, Z4: 225..262.5W

        fun baseZoomModel(
            trace: List<Double?>,
            power3sW: Double? = trace.lastOrNull { it != null },
            isPowerConnected: Boolean = true,
            ftpW: Double? = ftp,
            lapNpW: Double? = 186.0,
            gradePct: Double? = 2.8,
            hrBpm: Int? = 156,
            sessionState: SessionState = healthy,
        ): ZoomDashModel = ZoomDashModel(
            nowMs = now,
            sessionState = sessionState,
            power3sW = power3sW,
            powerTrace = trace,
            isPowerConnected = isPowerConnected,
            ftpW = ftpW,
            speedMps = 31.4 / 3.6,
            distanceM = 42_700.0,
            gradePct = gradePct,
            lapNpW = lapNpW,
            wind = RelativeWind(WindKind.HEADWIND, 15.0, 195.0, 4.2, 6.0),
            hrBpm = hrBpm,
            karooMaxHr = 190,
            karooHrZones = emptyList(),
            cadenceRpm = 88,
        )

        fun saveZoom(
            name: String,
            model: ZoomDashModel,
            theme: DashTheme = DashTheme.light(),
            w: Int = 474,
            h: Int = 191,
            viewW: Int = w,
            viewH: Int = h,
        ): Bitmap {
            val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
            ZoomDashRenderer(w, h, theme, viewW = viewW, viewH = viewH, regularTypeface = regular, boldTypeface = bold)
                .draw(Canvas(bmp), model)
            val file = File(outDir, name)
            file.outputStream().use { out ->
                assertTrue("PNG 輸出失敗：${file.absolutePath}", bmp.compress(Bitmap.CompressFormat.PNG, 100, out))
            }
            return bmp
        }

        // (a) 全 Z2（90 秒內都在 144..182 W 起伏，只顯示 Z2 單一區間並鋪滿整張圖）
        val allZ2Trace: List<Double?> = List(PowerTraceBuffer.DEFAULT_SECONDS) { t ->
            163.0 + kotlin.math.sin(t / 5.5) * 16.0 + kotlin.math.cos(t / 13.0) * 4.0
        }
        val allZ2Model = baseZoomModel(allZ2Trace, power3sW = 172.0, lapNpW = 165.0)

        // (b) Z2 中間一段 Z4（中段爬坡衝到 242..255 W，縱軸展開為 Z2、Z3、Z4 等高三帶）
        val z2ToZ4Trace: List<Double?> = List(PowerTraceBuffer.DEFAULT_SECONDS) { t ->
            when {
                t < 28 -> 160.0 + kotlin.math.sin(t / 4.0) * 12.0
                t < 35 -> 168.0 + (t - 28) * 11.5
                t < 52 -> 246.0 + kotlin.math.sin((t - 35) / 3.2) * 8.0
                t < 59 -> 240.0 - (t - 52) * 11.0
                else -> 166.0 + kotlin.math.sin((t - 59) / 5.0) * 10.0
            }
        }
        val z2ToZ4Model = baseZoomModel(z2ToZ4Trace, power3sW = 174.0, lapNpW = 204.0, gradePct = 5.4, hrBpm = 168)

        // (c) Z4 移出 90 秒窗口後：實際經由 PowerTraceBuffer 推進，Z4 離開左邊界後縮放回單一 Z2
        val buf = PowerTraceBuffer(PowerTraceBuffer.DEFAULT_SECONDS)
        for (sec in 1L..20L) {
            buf.add(246.0, sec * 1_000L + 500L) // 早前的 Z4
        }
        for (sec in 21L..115L) {
            val wVal = 162.0 + kotlin.math.sin(sec / 4.5) * 14.0 // 回到 Z2 超過 90 秒
            buf.add(wVal, sec * 1_000L + 500L)
        }
        val afterZ4Trace = buf.snapshot(115_800L)
        val afterZ4Model = baseZoomModel(afterZ4Trace, power3sW = 168.0, lapNpW = 178.0, gradePct = 1.2, hrBpm = 151)

        // (d1) 沒功率計
        val noPowerModel = baseZoomModel(
            trace = List(PowerTraceBuffer.DEFAULT_SECONDS) { null },
            power3sW = null,
            isPowerConnected = false,
            lapNpW = null,
        )

        // (d2) 沒 FTP（有功率但不分區、單色線性）
        val noFtpModel = baseZoomModel(z2ToZ4Trace, power3sW = 174.0, ftpW = null, lapNpW = 204.0)

        // 活動已結束（底部警示細條，比照實機照片）
        val endedModel = z2ToZ4Model.copy(
            sessionState = SessionState.Ended(healthy.pairing, EndReason.SERVER),
        )

        // 地圖頁上方標準尺寸（474×191，比照現況照片）
        val bmpA = saveZoom("zoom-a-all-z2.png", allZ2Model)
        val bmpB = saveZoom("zoom-b-z2-to-z4.png", z2ToZ4Model)
        val bmpBDark = saveZoom("zoom-b-z2-to-z4-dark.png", z2ToZ4Model, DashTheme.dark())
        val bmpC = saveZoom("zoom-c-after-z4.png", afterZ4Model)
        val bmpNoPower = saveZoom("zoom-d-no-power.png", noPowerModel)
        val bmpNoFtp = saveZoom("zoom-d-no-ftp.png", noFtpModel)
        val bmpEnded = saveZoom("zoom-ended-alert.png", endedModel)

        // 半個畫面高（478×360，對應指南建議尺寸）
        saveZoom("zoom-half-a-all-z2.png", allZ2Model, w = 478, h = 360)
        saveZoom("zoom-half-b-z2-to-z4.png", z2ToZ4Model, w = 478, h = 360)

        // V5：同一頁放兩個獨立欄位，各佔一半（縮放功率＋約騎聊天）。
        val split = Bitmap.createBitmap(480, 800, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(split)
        val theme = DashTheme.light()
        canvas.save()
        canvas.clipRect(0, 0, 480, 400)
        ZoomDashRenderer(480, 400, theme, regularTypeface = regular, boldTypeface = bold)
            .draw(canvas, z2ToZ4Model)
        canvas.restore()
        canvas.translate(0f, 400f)
        val chat = listOf(
            DashChatMessage("v1", now - 120_000L, "host", "主辦人", "前方路口請慢行", null),
            DashChatMessage("v2", now - 60_000L, "support", "補給車", "橋下等大家補水", null),
            DashChatMessage("v3", now - 5_000L, "rider", "小光", "收到，橋下見！", null),
        ).map { DashChatItem(it, it.sentAt, 0L) }
        ChatRenderer(480, 400, theme, regularTypeface = regular, boldTypeface = bold)
            .draw(canvas, chat, now, selfRiderName = "小光", fallback = null)
        assertEquals(theme.chatRiderBg, split.getPixel(470, 420))
        File(outDir, "karoo-chat.png").outputStream().use {
            assertTrue(split.compress(Bitmap.CompressFormat.PNG, 100, it))
        }
        split.recycle()

        // 基本像素與文字驗證：
        // (a) 與 (c) 只畫出 Z2 標籤，(b) 畫出 Z2/Z3/Z4，(d2) 沒 FTP 不畫任何 Z 標籤
        fun collectTexts(model: ZoomDashModel, w: Int = 474, h: Int = 191): List<String> {
            val texts = mutableListOf<String>()
            val canvas = object : Canvas(Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)) {
                override fun drawText(text: String, x: Float, y: Float, paint: Paint) {
                    texts += text
                    super.drawText(text, x, y, paint)
                }
            }
            ZoomDashRenderer(w, h, DashTheme.light(), regularTypeface = regular, boldTypeface = bold).draw(canvas, model)
            return texts
        }

        val textsA = collectTexts(allZ2Model)
        assertTrue("全 Z2 應顯示 Z2 標籤", "Z2" in textsA)
        assertFalse("全 Z2 不應顯示 Z3/Z4 標籤", "Z3" in textsA || "Z4" in textsA)

        val textsB = collectTexts(z2ToZ4Model)
        assertTrue("Z2-Z4 應顯示 Z2、Z3、Z4 標籤", listOf("Z2", "Z3", "Z4").all { it in textsB })
        assertFalse("Z2-Z4 不應顯示 Z1/Z5 標籤", "Z1" in textsB || "Z5" in textsB)

        val textsC = collectTexts(afterZ4Model)
        assertTrue("Z4 移出後應縮放回只顯示 Z2", "Z2" in textsC)
        assertFalse("Z4 移出後不應再顯示 Z3/Z4", "Z3" in textsC || "Z4" in textsC)

        val textsNoPower = collectTexts(noPowerModel)
        assertTrue("無功率計應顯示無功率", "無功率" in textsNoPower)
        assertTrue("無功率計應顯示 --", "--" in textsNoPower)
        assertFalse("無功率計不應顯示區間標籤", textsNoPower.any { it.startsWith("Z") })

        val textsNoFtp = collectTexts(noFtpModel)
        assertFalse("無 FTP 不可顯示任何區間標籤", textsNoFtp.any { it.startsWith("Z") })

        // 活動已結束底部細條為橘色警示底（取左側空白處避免踩到置中文字）
        assertEquals(DashTheme.light().statusWarn, bmpEnded.getPixel(12, 184))
        assertEquals(Color.BLACK, bmpBDark.getPixel(4, 184))
        assertNotEquals("有功率與無功率圖表區應不同", bmpA.getPixel(220, 60), bmpNoPower.getPixel(220, 60))
        // 無 FTP 圖表右端非白也非 Z2 藍（應為單色主色）
        assertNotEquals(PowerZone.Z2.colorArgb, bmpNoFtp.getPixel(220, 90))

        // 邊界尺寸與全空感測不當機：含 null 缺值、全無感測、RemoteViews 縮圖、單行退回
        val gappedModel = baseZoomModel(
            trace = List(90) { i -> if (i in 25..40) null else 165.0 },
            power3sW = 165.0,
            lapNpW = null,
        ).copy(speedMps = null, distanceM = null, gradePct = null, wind = null, hrBpm = null, cadenceRpm = null)
        for ((bmpW, bmpH, view) in listOf(
            Triple(474, 191, 474 to 191),
            Triple(478, 360, 478 to 360),
            Triple(329, 548, 480 to 800),
            Triple(478, 85, 478 to 85),
            Triple(236, 125, 236 to 125),
        )) {
            val bmp = Bitmap.createBitmap(bmpW, bmpH, Bitmap.Config.RGB_565)
            ZoomDashRenderer(bmpW, bmpH, DashTheme.dark(), view.first, view.second, regular, bold)
                .draw(Canvas(bmp), gappedModel)
            bmp.recycle()
        }

        listOf(bmpA, bmpB, bmpBDark, bmpC, bmpNoPower, bmpNoFtp, bmpEnded).forEach { it.recycle() }
    }
}
