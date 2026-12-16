package com.cgel.karoo.ui

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Typeface
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import androidx.test.core.app.ApplicationProvider
import com.cgel.karoo.core.Pairing
import com.cgel.karoo.core.SessionState
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/**
 * 以 Robolectric Native Graphics（Skia）在 JVM 上渲染 Karoo 3 規格畫面（480×800 px，280 dpi）。
 * 預設輸出到 build/karoo-screenshots；傳入 -Dcgel.screenshotOutDir=<dir> 可指定輸出目錄。
 * 所有截圖僅使用假網址（https://example.ts.net）與假配對碼（482913）。
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = TestCgelApp::class, sdk = [34], qualifiers = "w274dp-h457dp-280dpi")
class KarooScreenshotTest {

    private val widthPx = 480
    private val heightPx = 800

    private fun outputDir(): File {
        val custom = System.getProperty("cgel.screenshotOutDir")?.trim().orEmpty()
        val dir = if (custom.isNotEmpty()) File(custom) else File("build/karoo-screenshots")
        dir.mkdirs()
        return dir
    }

    /** Robolectric 內建字型不含繁中字形，若本機有系統繁中字型就套用，確保截圖中文清晰不缺字。 */
    private fun loadCjkTypeface(): Typeface? {
        val candidates = listOf(
            "/System/Library/Fonts/STHeiti Medium.ttc",
            "/System/Library/Fonts/STHeiti Light.ttc",
            "/System/Library/Fonts/PingFang.ttc",
            "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
        )
        for (path in candidates) {
            val f = File(path)
            if (f.exists()) {
                val tf = runCatching { Typeface.createFromFile(f) }.getOrNull()
                if (tf != null) return tf
            }
        }
        return null
    }

    private fun applyTypefaceRecursively(view: View, regular: Typeface?, bold: Typeface?) {
        if (regular == null) return
        if (view is TextView) {
            val isBold = view.typeface?.isBold == true
            view.typeface = if (isBold && bold != null) bold else regular
        }
        if (view is ViewGroup) {
            for (i in 0 until view.childCount) {
                applyTypefaceRecursively(view.getChildAt(i), regular, bold)
            }
        }
    }

    private fun renderViewToPng(view: View, file: File): Bitmap {
        val regular = loadCjkTypeface()
        val bold = regular?.let { Typeface.create(it, Typeface.BOLD) }
        applyTypefaceRecursively(view, regular, bold)

        val wSpec = View.MeasureSpec.makeMeasureSpec(widthPx, View.MeasureSpec.EXACTLY)
        val hSpec = View.MeasureSpec.makeMeasureSpec(heightPx, View.MeasureSpec.EXACTLY)
        view.measure(wSpec, hSpec)
        view.layout(0, 0, widthPx, heightPx)

        val bmp = Bitmap.createBitmap(widthPx, heightPx, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        view.draw(canvas)
        file.outputStream().use { out ->
            assertTrue(bmp.compress(Bitmap.CompressFormat.PNG, 100, out))
        }
        return bmp
    }

    @Test
    fun renderKarooScreensAt480x800() {
        runBlocking {
        val app = ApplicationProvider.getApplicationContext<TestCgelApp>()
        val transport = UiTestFixtures.successPairTransport()
        val outDir = outputDir()

        // 1. 未配對（配對碼輸入 + 左下角浮動返回鍵）
        val unpairedGraph = app.installFakeGraph(transport)
        unpairedGraph.store.save(null)
        unpairedGraph.store.lastServerUrl = UiTestFixtures.FAKE_SERVER_URL

        val unpairedCtrl = Robolectric.buildActivity(MainActivity::class.java).setup()
        val unpairedAct = unpairedCtrl.get()
        unpairedAct.urlInput.setText(UiTestFixtures.FAKE_SERVER_URL)
        unpairedAct.codeInput.setText(UiTestFixtures.FAKE_PAIRING_CODE)
        unpairedAct.hideKeyboard()
        Shadows.shadowOf(Looper.getMainLooper()).idle()

        val unpairedRoot = unpairedAct.findViewById<ViewGroup>(android.R.id.content).getChildAt(0)
        val unpairedBmp = renderViewToPng(unpairedRoot, File(outDir, "karoo-unpaired.png"))
        assertEquals(widthPx, unpairedBmp.width)
        assertEquals(heightPx, unpairedBmp.height)
        unpairedCtrl.pause().stop().destroy()

        // 2. 已配對（上傳中狀態 + 左下角浮動返回鍵）
        val resp = UiTestFixtures.samplePairResponse(
            eventTitle = "陽金 3P 晨騎",
            riderName = "阿明",
            riderColor = "#38BDF8",
        )
        val pairing = Pairing(
            serverUrl = UiTestFixtures.FAKE_SERVER_URL,
            eventId = resp.eventId,
            riderToken = resp.riderToken,
            rider = resp.rider,
            event = resp.event,
        )
        unpairedGraph.store.save(pairing)
        val pairedGraph = app.installFakeGraph(transport)
        pairedGraph.session.setRecording(true)
        pairedGraph.session.sampler.onLocation(25.033, 121.565, 90.0, System.currentTimeMillis())
        pairedGraph.session.tick()
        assertTrue(pairedGraph.session.state.value is SessionState.Uploading)

        val pairedCtrl = Robolectric.buildActivity(MainActivity::class.java).setup()
        val pairedAct = pairedCtrl.get()
        Shadows.shadowOf(Looper.getMainLooper()).idle()

        val pairedRoot = pairedAct.findViewById<ViewGroup>(android.R.id.content).getChildAt(0)
        val pairedBmp = renderViewToPng(pairedRoot, File(outDir, "karoo-paired.png"))
        assertEquals(widthPx, pairedBmp.width)
        assertEquals(heightPx, pairedBmp.height)

        // 3. 換活動子畫面（展示返回鍵在子畫面上的樣子）
        pairedAct.openSwitchEventButton.performClick()
        pairedAct.switchCodeInput.setText("654321")
        pairedAct.hideKeyboard()
        Shadows.shadowOf(Looper.getMainLooper()).idle()

        val switchBmp = renderViewToPng(pairedRoot, File(outDir, "karoo-switch-back.png"))
        assertEquals(widthPx, switchBmp.width)
        assertEquals(heightPx, switchBmp.height)
        pairedCtrl.pause().stop().destroy()

        // 4. 車友地圖（展示地圖頁左下角浮動返回鍵不擋底部四按鈕）
        val mapCtrl = Robolectric.buildActivity(RiderMapActivity::class.java).setup()
        val mapAct = mapCtrl.get()
        Shadows.shadowOf(Looper.getMainLooper()).idle()

        val mapRoot = mapAct.findViewById<ViewGroup>(android.R.id.content).getChildAt(0)
        val mapBmp = renderViewToPng(mapRoot, File(outDir, "karoo-map-back.png"))
        assertEquals(widthPx, mapBmp.width)
        assertEquals(heightPx, mapBmp.height)
        mapCtrl.pause().stop().destroy()
        }
    }
}
