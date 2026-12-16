package com.cgel.karoo.ui

import android.content.Context
import android.os.Looper
import android.os.SystemClock
import android.text.InputType
import android.view.MotionEvent
import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.ImageButton
import androidx.test.core.app.ApplicationProvider
import com.cgel.karoo.core.Pairing
import com.cgel.karoo.core.SessionState
import kotlinx.coroutines.isActive
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = TestCgelApp::class, sdk = [34], qualifiers = "w274dp-h457dp-280dpi")
class BackButtonAndKeyboardTest {

    private lateinit var app: TestCgelApp
    private lateinit var transport: RecordingFakeTransport

    @Before
    fun setUp() {
        app = ApplicationProvider.getApplicationContext()
        transport = UiTestFixtures.successPairTransport()
        val g = app.installFakeGraph(transport)
        g.store.save(null)
        g.store.lastServerUrl = UiTestFixtures.FAKE_SERVER_URL
    }

    private fun seedPairedState(): Pairing {
        val resp = UiTestFixtures.samplePairResponse()
        val pairing = Pairing(
            serverUrl = UiTestFixtures.FAKE_SERVER_URL,
            eventId = resp.eventId,
            riderToken = resp.riderToken,
            rider = resp.rider,
            event = resp.event,
        )
        app.graph.store.save(pairing)
        app.installFakeGraph(transport)
        return pairing
    }

    private fun drainMainLooper() {
        Shadows.shadowOf(Looper.getMainLooper()).idle()
    }

    private fun imm(activity: MainActivity): InputMethodManager =
        activity.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager

    private fun shadowImm(activity: MainActivity) =
        Shadows.shadowOf(imm(activity))

    @Test
    fun floatingBackButtonHasAtLeast56dpTouchAreaOnMainAndMapActivities() {
        val mainCtrl = Robolectric.buildActivity(MainActivity::class.java).setup()
        val main = mainCtrl.get()
        val mainBack = main.window.decorView.findViewWithTag<ImageButton>(FLOATING_BACK_BUTTON_TAG)
        assertNotNull(mainBack)
        assertEquals(View.VISIBLE, mainBack.visibility)
        assertEquals("返回", mainBack.contentDescription)
        assertTrue(mainBack.minimumWidth >= main.dp(56))
        assertTrue(mainBack.minimumHeight >= main.dp(56))

        val mapCtrl = Robolectric.buildActivity(RiderMapActivity::class.java).setup()
        val map = mapCtrl.get()
        val mapBack = map.window.decorView.findViewWithTag<ImageButton>(FLOATING_BACK_BUTTON_TAG)
        assertNotNull(mapBack)
        assertEquals(View.VISIBLE, mapBack.visibility)
        assertEquals("返回", mapBack.contentDescription)
        assertTrue(mapBack.minimumWidth >= map.dp(56))
        assertTrue(mapBack.minimumHeight >= map.dp(56))
    }

    @Test
    fun mainActivityTopLevelBackButtonAndHardwareBackBothFinishActivity() {
        val ctrl1 = Robolectric.buildActivity(MainActivity::class.java).setup()
        val act1 = ctrl1.get()
        act1.hideKeyboard()
        assertFalse(act1.isFinishing)
        act1.backButton.performClick()
        assertTrue(act1.isFinishing)

        val ctrl2 = Robolectric.buildActivity(MainActivity::class.java).setup()
        val act2 = ctrl2.get()
        act2.hideKeyboard()
        @Suppress("DEPRECATION")
        act2.onBackPressed()
        assertTrue(act2.isFinishing)
    }

    @Test
    fun switchEventSubScreenBackReturnsToPairedScreenBeforeFinishing() {
        seedPairedState()
        val ctrl = Robolectric.buildActivity(MainActivity::class.java).setup()
        val act = ctrl.get()
        drainMainLooper()

        assertEquals(View.VISIBLE, act.pairedSection.visibility)
        assertEquals(View.GONE, act.switchEventSection.visibility)

        act.openSwitchEventButton.performClick()
        assertEquals(View.GONE, act.pairedSection.visibility)
        assertEquals(View.VISIBLE, act.switchEventSection.visibility)

        // 第一次點浮動返回鍵：回已配對主畫面，不結束 App
        act.backButton.performClick()
        assertFalse(act.isFinishing)
        assertEquals(View.VISIBLE, act.pairedSection.visibility)
        assertEquals(View.GONE, act.switchEventSection.visibility)

        // 再進一次並用實體返回鍵驗證行為完全一致
        act.openSwitchEventButton.performClick()
        assertEquals(View.VISIBLE, act.switchEventSection.visibility)
        @Suppress("DEPRECATION")
        act.onBackPressed()
        assertFalse(act.isFinishing)
        assertEquals(View.VISIBLE, act.pairedSection.visibility)

        // 已在最上層再點返回鍵：結束 App
        act.backButton.performClick()
        assertTrue(act.isFinishing)
    }

    @Test
    fun mapActivityBackButtonAndHardwareBackReturnToMain() {
        seedPairedState()
        val ctrl1 = Robolectric.buildActivity(RiderMapActivity::class.java).setup()
        val map1 = ctrl1.get()
        assertFalse(map1.isFinishing)
        map1.backButton.performClick()
        assertTrue(map1.isFinishing)

        val ctrl2 = Robolectric.buildActivity(RiderMapActivity::class.java).setup()
        val map2 = ctrl2.get()
        @Suppress("DEPRECATION")
        map2.onBackPressed()
        assertTrue(map2.isFinishing)
    }

    @Test
    fun exitingMainAndMapActivitiesDoesNotStopBackgroundTelemetryUpload() = runBlocking {
        seedPairedState()
        val graph = app.graph
        graph.session.setRecording(true)
        graph.session.sampler.onLocation(25.033, 121.565, 90.0, System.currentTimeMillis())
        graph.session.tick()
        assertTrue("應處於上傳中狀態", graph.session.state.value is SessionState.Uploading)

        val mainCtrl = Robolectric.buildActivity(MainActivity::class.java).setup()
        val mapCtrl = Robolectric.buildActivity(RiderMapActivity::class.java).setup()
        drainMainLooper()

        mapCtrl.get().backButton.performClick()
        mapCtrl.pause().stop().destroy()

        mainCtrl.get().backButton.performClick()
        mainCtrl.pause().stop().destroy()

        assertTrue("結束 UI 後背景 AppGraph scope 必須保持存活", graph.scope.isActive)
        assertTrue("結束 UI 後背景遙測上傳不可停止", graph.session.state.value is SessionState.Uploading)
        assertNotNull("結束 UI 後配對資料必須保留", graph.session.pairing)
    }

    @Test
    fun pairingCodeInputsConfigureImeActionDoneAndNumberInputType() {
        val ctrl = Robolectric.buildActivity(MainActivity::class.java).setup()
        val act = ctrl.get()

        assertEquals(InputType.TYPE_CLASS_NUMBER, act.codeInput.inputType)
        assertEquals(EditorInfo.IME_ACTION_DONE, act.codeInput.imeOptions)
        assertEquals(InputType.TYPE_CLASS_NUMBER, act.switchCodeInput.inputType)
        assertEquals(EditorInfo.IME_ACTION_DONE, act.switchCodeInput.imeOptions)
    }

    @Test
    fun imeDoneSubmitsPairingClearsFocusAndHidesKeyboard() {
        val ctrl = Robolectric.buildActivity(MainActivity::class.java).setup()
        val act = ctrl.get()
        val immService = imm(act)
        val shadow = shadowImm(act)

        // 先填入 6 位數（此時未聚焦不觸發自動送出），再聚焦並按鍵盤完成鍵
        act.codeInput.setText(UiTestFixtures.FAKE_PAIRING_CODE)
        act.codeInput.requestFocus()
        immService.showSoftInput(act.codeInput, 0)
        assertTrue(act.codeInput.hasFocus())
        assertTrue(shadow.isSoftInputVisible)

        act.codeInput.onEditorAction(EditorInfo.IME_ACTION_DONE)
        val deadline = System.currentTimeMillis() + 3_000L
        while (transport.requests.none { it.url.endsWith("/api/pair") } && System.currentTimeMillis() < deadline) {
            Thread.sleep(20)
            drainMainLooper()
        }
        drainMainLooper()

        assertFalse("按鍵盤完成送出後應清除輸入框焦點", act.codeInput.hasFocus())
        assertFalse("按鍵盤完成送出後應收起鍵盤", shadow.isSoftInputVisible)
        assertTrue("應送出配對請求", transport.requests.any { it.url.endsWith("/api/pair") })
    }

    @Test
    fun typingSixDigitsAutoSubmitsOnceAndHidesKeyboard() {
        val ctrl = Robolectric.buildActivity(MainActivity::class.java).setup()
        val act = ctrl.get()
        val immService = imm(act)
        val shadow = shadowImm(act)

        act.codeInput.requestFocus()
        immService.showSoftInput(act.codeInput, 0)
        act.codeInput.setText(UiTestFixtures.FAKE_PAIRING_CODE)
        // 等協程完成配對並切到已配對畫面
        val deadline = System.currentTimeMillis() + 3_000L
        while (app.graph.session.state.value !is SessionState.Active && System.currentTimeMillis() < deadline) {
            Thread.sleep(20)
            drainMainLooper()
        }
        drainMainLooper()

        val pairCalls = transport.requests.count { it.url.endsWith("/api/pair") }
        assertEquals("輸入滿 6 位數應自動送出且只送出一次", 1, pairCalls)
        assertFalse("配對完成後輸入框不應有焦點", act.codeInput.hasFocus())
        assertFalse("配對完成後鍵盤必須收起", shadow.isSoftInputVisible)
        assertEquals(View.VISIBLE, act.pairedSection.visibility)
    }

    @Test
    fun backButtonFirstHidesKeyboardBeforeFinishing() {
        val ctrl = Robolectric.buildActivity(MainActivity::class.java).setup()
        val act = ctrl.get()
        val immService = imm(act)
        val shadow = shadowImm(act)

        act.codeInput.requestFocus()
        immService.showSoftInput(act.codeInput, 0)
        assertTrue(act.codeInput.hasFocus())
        assertTrue(shadow.isSoftInputVisible)

        // 有鍵盤時按觸控返回鍵：只收鍵盤、清焦點，不離開畫面
        act.backButton.performClick()
        assertFalse("第一次按返回應只收鍵盤，不可直接結束畫面", act.isFinishing)
        assertFalse("應清除輸入框焦點", act.codeInput.hasFocus())
        assertFalse("應收起鍵盤", shadow.isSoftInputVisible)

        // 再按一次返回鍵：此時鍵盤已收起，結束畫面
        act.backButton.performClick()
        assertTrue("鍵盤已收起後再按返回應結束畫面", act.isFinishing)
    }

    @Test
    fun tappingOutsideEditTextHidesKeyboardAndClearsFocus() {
        val ctrl = Robolectric.buildActivity(MainActivity::class.java).setup()
        val act = ctrl.get()
        val immService = imm(act)
        val shadow = shadowImm(act)

        act.codeInput.requestFocus()
        immService.showSoftInput(act.codeInput, 0)
        assertTrue(act.codeInput.hasFocus())
        assertTrue(shadow.isSoftInputVisible)

        val now = SystemClock.uptimeMillis()
        val down = MotionEvent.obtain(now, now, MotionEvent.ACTION_DOWN, 420f, 760f, 0)
        act.dispatchTouchEvent(down)
        down.recycle()

        assertFalse("點輸入框以外空白處應清除焦點", act.codeInput.hasFocus())
        assertFalse("點輸入框以外空白處應收起鍵盤", shadow.isSoftInputVisible)
    }
}
