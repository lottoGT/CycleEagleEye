package com.cgel.karoo.extension

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import com.cgel.karoo.core.CombinedDashLayout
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
}
