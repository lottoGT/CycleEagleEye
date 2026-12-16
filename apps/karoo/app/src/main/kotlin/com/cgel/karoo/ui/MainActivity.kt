package com.cgel.karoo.ui

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.Rect
import android.os.Bundle
import android.text.Editable
import android.text.InputFilter
import android.text.InputType
import android.text.SpannableString
import android.text.Spanned
import android.text.TextUtils
import android.text.TextWatcher
import android.text.style.ForegroundColorSpan
import android.text.style.UnderlineSpan
import android.util.TypedValue
import android.view.Gravity
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.cgel.karoo.BuildConfig
import com.cgel.karoo.core.PairOutcome
import com.cgel.karoo.core.QuickChat
import com.cgel.karoo.core.ResumeOutcome
import com.cgel.karoo.core.RideSessionController
import com.cgel.karoo.core.RiderColors
import com.cgel.karoo.core.ServerUrl
import com.cgel.karoo.core.SessionState
import com.cgel.karoo.graph
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/**
 * 設定與配對畫面：
 * - 未配對：輸入伺服器網址與 6 位數配對碼
 * - 已配對：活動、自己的名字與顏色、上傳狀態、公開心率與功率開關、車友地圖、解除配對
 */
class MainActivity : Activity() {
    private val scope = MainScope()
    private var observeJob: Job? = null
    private var busy = false
    private var inSwitchEventScreen = false
    private var imeVisible = false
    private var suppressAutoSubmit = false
    private var lastAutoSubmittedCode: String? = null
    private var lastAutoSubmittedSwitchCode: String? = null
    private var lastRenderedPaired: Boolean? = null

    private lateinit var scrollView: ScrollView
    private lateinit var root: LinearLayout
    private lateinit var focusSink: View
    internal lateinit var backButton: ImageButton

    // 未配對
    internal lateinit var pairSection: LinearLayout
    private lateinit var serverUrlSection: LinearLayout
    internal lateinit var urlEditorSection: LinearLayout
    private lateinit var urlSummary: TextView
    internal lateinit var urlInput: EditText
    private lateinit var resetDefaultUrlButton: android.widget.Button
    private lateinit var urlResetMessage: TextView
    internal lateinit var codeInput: EditText
    internal lateinit var pairMessage: TextView
    internal lateinit var pairButton: android.widget.Button
    private var hasDefaultServerUrl = false

    // 已配對
    internal lateinit var pairedSection: LinearLayout
    private lateinit var pairNewButton: android.widget.Button
    private lateinit var eventTitle: android.widget.TextView
    private lateinit var eventTime: android.widget.TextView
    private lateinit var riderChip: android.widget.TextView
    private lateinit var status: android.widget.TextView
    private lateinit var resumeButton: android.widget.Button
    private lateinit var resumeMessage: TextView
    private lateinit var hrButton: android.widget.Button
    private lateinit var powerButton: android.widget.Button
    private lateinit var shareHint: android.widget.TextView
    private lateinit var poiButton: android.widget.Button
    private lateinit var mapButton: android.widget.Button
    internal lateinit var openSwitchEventButton: android.widget.Button
    internal lateinit var switchEventSection: LinearLayout
    internal lateinit var switchCodeInput: EditText
    internal lateinit var switchButton: android.widget.Button
    internal lateinit var switchMessage: TextView
    private lateinit var customQuickSection: LinearLayout
    private val customQuickInputs = mutableListOf<EditText>()
    private val customQuickCurrentLabels = mutableListOf<TextView>()
    private lateinit var customQuickSaveMessage: TextView
    private var defaultServerUrl: String = ""

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val pad = dp(16)
        root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            // 底部預留浮動返回鍵高度，捲到底時不會遮住任何按鈕或輸入框
            setPadding(pad, pad, pad, dp(FLOATING_BACK_CLEARANCE_DP))
            setBackgroundColor(Color.BLACK)
        }
        // 隱藏的焦點接收點（1×1 px）：收起鍵盤時先把焦點移到這裡，避免 clearFocus() 讓焦點彈到其他 EditText
        focusSink = View(this).apply {
            isFocusable = true
            isFocusableInTouchMode = true
        }
        root.addView(focusSink, LinearLayout.LayoutParams(1, 1))
        root.addView(label("CycleEagleEye", 24f, bold = true))

        defaultServerUrl = ServerUrl.normalize(BuildConfig.DEFAULT_SERVER_URL) ?: BuildConfig.DEFAULT_SERVER_URL.trim()
        hasDefaultServerUrl = defaultServerUrl.isNotEmpty()
        val resolvedUrl = ServerUrl.resolveInitialUrl(graph.store.lastServerUrl, defaultServerUrl)
        val initialUrl = resolvedUrl.url
        if (resolvedUrl.replacedInsecure || resolvedUrl.replacedLoopback) {
            graph.store.lastServerUrl = initialUrl
        }

        pairSection = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        serverUrlSection = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ).apply { topMargin = dp(12) }
        }
        urlEditorSection = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        urlEditorSection.addView(label("伺服器網址（主辦人提供）", 16f))
        urlInput = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            imeOptions = EditorInfo.IME_ACTION_DONE
            isSingleLine = true
            hint = "https://….ts.net"
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 20f)
            setTextColor(Color.WHITE)
            setHintTextColor(Color.GRAY)
            setText(initialUrl)
            minHeight = dp(56)
            setOnEditorActionListener { _, actionId, event ->
                if (isSubmitAction(actionId, event)) {
                    hideKeyboard()
                    true
                } else {
                    false
                }
            }
        }
        urlEditorSection.addView(urlInput)

        val codeLabel = label("配對碼（手機加入活動後顯示的 6 位數）", 16f)
        codeInput = codeEditText(
            onSubmit = { doPair() },
            onSixDigits = { code -> autoSubmitPairIfReady(code) },
            onBelowSixDigits = { lastAutoSubmittedCode = null },
        )
        pairButton = bigButton("配對") { doPair() }
        pairMessage = label("", 16f)
        val startupNotice = when {
            resolvedUrl.replacedLoopback -> "已改回預設伺服器網址"
            resolvedUrl.replacedInsecure -> if (hasDefaultServerUrl) {
                "舊的網址不安全，已改用預設網址"
            } else {
                "舊的網址不安全，請輸入 https 網址"
            }
            else -> ""
        }
        if (startupNotice.isNotEmpty()) {
            pairMessage.setTextColor(Color.rgb(250, 204, 21))
            pairMessage.text = startupNotice
        }

        urlSummary = label("", 14f).apply {
            setTextColor(Color.LTGRAY)
            minHeight = dp(44)
            gravity = Gravity.CENTER_VERTICAL
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            setOnClickListener { expandServerUrlEditor() }
        }
        resetDefaultUrlButton = bigButton("恢復預設網址") { resetToDefaultServerUrl() }
        urlResetMessage = label("", 14f)
        if (startupNotice.isNotEmpty() && hasDefaultServerUrl && graph.session.pairing != null) {
            urlResetMessage.setTextColor(Color.rgb(250, 204, 21))
            urlResetMessage.text = startupNotice
        }

        if (hasDefaultServerUrl) {
            // 有預設網址時，配對碼放最上面並預設取得焦點，網址欄位預設收起來
            pairSection.addView(codeLabel)
            pairSection.addView(codeInput)
            pairSection.addView(pairButton)
            pairSection.addView(pairMessage)
            updateUrlSummary(initialUrl)
            serverUrlSection.addView(urlSummary)
            urlEditorSection.visibility = View.GONE
            serverUrlSection.addView(urlEditorSection)
            serverUrlSection.addView(resetDefaultUrlButton)
            serverUrlSection.addView(urlResetMessage)
            if (graph.session.pairing == null) {
                codeInput.requestFocus()
            }
        } else {
            pairSection.addView(urlEditorSection)
            pairSection.addView(codeLabel)
            pairSection.addView(codeInput)
            pairSection.addView(pairButton)
            pairSection.addView(pairMessage)
            serverUrlSection.visibility = View.GONE
        }
        root.addView(pairSection)

        pairedSection = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        pairNewButton = bigButton("配對新活動") { startNewPairing() }
        eventTitle = label("", 22f, bold = true)
        eventTime = label("", 16f)
        riderChip = colorChip("", Color.GRAY)
        status = label("", 18f)
        resumeButton = bigButton("繼續上傳") { doResume() }
        resumeMessage = label("", 14f).apply { setTextColor(Color.rgb(250, 204, 21)) }
        hrButton = bigButton("") { togglePrivacy(heartRate = true) }
        powerButton = bigButton("") { togglePrivacy(heartRate = false) }
        shareHint = label("", 14f)
        poiButton = bigButton("") { togglePois() }
        mapButton = bigButton("車友地圖") { startActivity(Intent(this, RiderMapActivity::class.java)) }
        openSwitchEventButton = bigButton("換活動") { enterSwitchEventScreen() }

        switchEventSection = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            addView(label("換到新活動", 22f, bold = true).apply {
                (layoutParams as LinearLayout.LayoutParams).topMargin = dp(8)
            })
            addView(label("輸入新活動的 6 位數配對碼（目前的活動會解除配對）", 16f))
            switchCodeInput = codeEditText(
                onSubmit = { confirmSwitchEvent() },
                onSixDigits = { code -> autoSubmitSwitchIfReady(code) },
                onBelowSixDigits = { lastAutoSubmittedSwitchCode = null },
            )
            addView(switchCodeInput)
            switchButton = bigButton("確認換活動") { confirmSwitchEvent() }
            addView(switchButton)
            switchMessage = label("", 14f)
            addView(switchMessage)
        }

        val unpairButton = bigButton("解除配對") { confirmUnpair() }
        listOf(
            pairNewButton,
            eventTitle,
            eventTime,
            riderChip,
            status,
            resumeButton,
            resumeMessage,
            hrButton,
            powerButton,
            shareHint,
            poiButton,
            mapButton,
            openSwitchEventButton,
            unpairButton,
        ).forEach(pairedSection::addView)
        root.addView(pairedSection)
        root.addView(switchEventSection)
        root.addView(serverUrlSection)
        customQuickSection = buildCustomQuickSection()
        root.addView(customQuickSection)

        scrollView = ScrollView(this).apply {
            setBackgroundColor(Color.BLACK)
            addView(root)
        }
        val (wrapped, back) = wrapWithFloatingBackButton(scrollView) {
            handleBackNavigation()
        }
        backButton = back
        setContentView(wrapped)

        ViewCompat.setOnApplyWindowInsetsListener(window.decorView) { view, insets ->
            val nowImeVisible = insets.isVisible(WindowInsetsCompat.Type.ime())
            if (imeVisible && !nowImeVisible && focusedEditText() != null) {
                focusedEditText()?.clearFocus()
                focusSink.requestFocus()
            }
            imeVisible = nowImeVisible
            ViewCompat.onApplyWindowInsets(view, insets)
        }
        render(graph.session.state.value, graph.session.shareMetricsPending.value, graph.showPois.value)
    }

    private fun buildCustomQuickSection(): LinearLayout {
        val section = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ).apply { topMargin = dp(20) }
        }
        section.addView(label("自訂快速話（最多 ${QuickChat.CUSTOM_MAX_CHARS} 字）", 18f, bold = true))
        section.addView(label("Karoo 綁按鍵時會顯示「自訂快速話 1～3」；留白後按儲存即清除。", 14f).apply {
            setTextColor(Color.LTGRAY)
        })

        val saved = graph.customQuickChats.value
        for (slot in 1..QuickChat.CUSTOM_SLOT_COUNT) {
            section.addView(label("自訂快速話 $slot", 16f).apply {
                (layoutParams as LinearLayout.LayoutParams).topMargin = dp(12)
            })
            val input = EditText(this).apply {
                inputType = InputType.TYPE_CLASS_TEXT
                imeOptions = EditorInfo.IME_ACTION_DONE
                isSingleLine = true
                filters = arrayOf(InputFilter.LengthFilter(QuickChat.CUSTOM_MAX_CHARS))
                hint = "輸入自訂快速話 $slot"
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 18f)
                setTextColor(Color.WHITE)
                setHintTextColor(Color.GRAY)
                setText(saved.getOrElse(slot - 1) { "" })
                minHeight = dp(56)
                setOnEditorActionListener { _, actionId, _ ->
                    if (actionId == EditorInfo.IME_ACTION_DONE) {
                        saveCustomQuickChats()
                        true
                    } else {
                        false
                    }
                }
            }
            val currentLabel = label("", 14f)
            customQuickInputs += input
            customQuickCurrentLabels += currentLabel
            section.addView(input)
            section.addView(currentLabel)
        }

        section.addView(bigButton("儲存自訂快速話") { saveCustomQuickChats() })
        customQuickSaveMessage = label("", 14f).apply {
            setTextColor(Color.rgb(74, 222, 128))
        }
        section.addView(customQuickSaveMessage)
        renderCustomQuickLabels(saved)
        return section
    }

    private fun saveCustomQuickChats() {
        val saved = (1..QuickChat.CUSTOM_SLOT_COUNT).map { slot ->
            val input = customQuickInputs[slot - 1]
            val normalized = graph.setCustomQuickChat(slot, input.text.toString())
            if (input.text.toString() != normalized) {
                input.setText(normalized)
            }
            input.clearFocus()
            normalized
        }
        renderCustomQuickLabels(saved)
        customQuickSaveMessage.text = "已儲存自訂快速話"
        hideKeyboard()
    }

    private fun focusedEditText(): EditText? =
        (currentFocus as? EditText) ?: (root.findFocus() as? EditText)

    internal fun hideKeyboard() {
        val focused = focusedEditText() ?: currentFocus
        // 先把焦點移到 focusSink，再對仍在焦點上的輸入框 clearFocus，避免 Android 把焦點自動跳到上一個 EditText
        focusSink.requestFocus()
        if (focused != null && focused !== focusSink && focused.hasFocus()) {
            focused.clearFocus()
        }
        val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
        val token = focused?.windowToken ?: root.windowToken
        if (token != null) {
            imm?.hideSoftInputFromWindow(token, 0)
        }
        imeVisible = false
    }

    private fun isImeVisibleFromInsets(): Boolean {
        val insets = ViewCompat.getRootWindowInsets(window.decorView) ?: return false
        return insets.isVisible(WindowInsetsCompat.Type.ime())
    }

    internal fun isKeyboardVisibleForBack(): Boolean =
        isImeVisibleFromInsets() || imeVisible || focusedEditText() != null

    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
        if (ev.action == MotionEvent.ACTION_DOWN) {
            val focused = focusedEditText()
            if (focused != null && !isTouchInside(ev, focused) && !isTouchInside(ev, backButton)) {
                val tappedAnotherInput = allEditTexts().any { it !== focused && it.isShown && isTouchInside(ev, it) }
                if (!tappedAnotherInput) {
                    hideKeyboard()
                }
            }
        }
        return super.dispatchTouchEvent(ev)
    }

    private fun allEditTexts(): List<EditText> =
        listOf(urlInput, codeInput, switchCodeInput) + customQuickInputs

    private fun isTouchInside(ev: MotionEvent, view: View): Boolean {
        if (!view.isShown) return false
        val rect = Rect()
        if (!view.getGlobalVisibleRect(rect)) return false
        return rect.contains(ev.rawX.toInt(), ev.rawY.toInt())
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        handleBackNavigation()
    }

    /**
     * 觸控返回鍵與實體返回鍵共用：
     * 1. 有鍵盤（或輸入框焦點）時先收起鍵盤，不跳頁。
     * 2. 在「換活動」子畫面時回到已配對主畫面。
     * 3. 展開伺服器網址編輯區時先收合。
     * 4. 最上層時結束畫面（不影響背景 CgelExtension 遙測上傳）。
     */
    internal fun handleBackNavigation() {
        if (isKeyboardVisibleForBack()) {
            hideKeyboard()
            return
        }
        if (inSwitchEventScreen) {
            exitSwitchEventScreen()
            return
        }
        if (hasDefaultServerUrl && urlEditorSection.visibility == View.VISIBLE) {
            syncServerUrlDisplay(urlInput.text.toString().ifBlank { defaultServerUrl })
            return
        }
        finish()
    }

    private fun isSubmitAction(actionId: Int, event: KeyEvent?): Boolean =
        actionId == EditorInfo.IME_ACTION_DONE ||
            actionId == EditorInfo.IME_ACTION_GO ||
            actionId == EditorInfo.IME_ACTION_SEND ||
            (event?.keyCode == KeyEvent.KEYCODE_ENTER && event.action == KeyEvent.ACTION_UP)

    private fun setTextSilently(editText: EditText, value: String) {
        val prev = suppressAutoSubmit
        suppressAutoSubmit = true
        try {
            editText.setText(value)
        } finally {
            suppressAutoSubmit = prev
        }
    }

    private fun renderCustomQuickLabels(values: List<String>) {
        for (i in customQuickCurrentLabels.indices) {
            val text = values.getOrElse(i) { "" }
            val label = customQuickCurrentLabels[i]
            if (text.isEmpty()) {
                label.setTextColor(Color.GRAY)
                label.text = "目前內容：未設定"
            } else {
                label.setTextColor(Color.LTGRAY)
                label.text = "目前內容：$text"
            }
        }
    }

    private fun codeEditText(
        onSubmit: () -> Unit,
        onSixDigits: (String) -> Unit,
        onBelowSixDigits: () -> Unit,
    ): EditText = EditText(this).apply {
        inputType = InputType.TYPE_CLASS_NUMBER
        imeOptions = EditorInfo.IME_ACTION_DONE
        isSingleLine = true
        filters = arrayOf(InputFilter.LengthFilter(6))
        hint = "123456"
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 28f)
        setTextColor(Color.WHITE)
        setHintTextColor(Color.GRAY)
        letterSpacing = 0.3f
        minHeight = dp(64)
        setOnEditorActionListener { _, actionId, event ->
            if (isSubmitAction(actionId, event)) {
                hideKeyboard()
                onSubmit()
                true
            } else {
                false
            }
        }
        addTextChangedListener(
            object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
                override fun afterTextChanged(s: Editable?) {
                    if (suppressAutoSubmit) return
                    val value = s?.toString().orEmpty()
                    if (value.length < 6) {
                        onBelowSixDigits()
                    } else if (value.length == 6 && value.all { it.isDigit() } && hasFocus() && !busy) {
                        onSixDigits(value)
                    }
                }
            },
        )
    }

    private fun autoSubmitPairIfReady(code: String) {
        if (busy || code == lastAutoSubmittedCode) return
        if (ServerUrl.normalize(urlInput.text.toString()) == null) return
        lastAutoSubmittedCode = code
        doPair()
    }

    private fun autoSubmitSwitchIfReady(code: String) {
        if (busy || code == lastAutoSubmittedSwitchCode) return
        lastAutoSubmittedSwitchCode = code
        confirmSwitchEvent()
    }

    override fun onStart() {
        super.onStart()
        val g = graph
        observeJob = scope.launch {
            launch {
                combine(g.session.state, g.session.shareMetricsPending, g.showPois) { s, pending, show ->
                    Triple(s, pending, show)
                }.collect { (s, pending, show) -> render(s, pending, show) }
            }
            launch {
                g.customQuickChats.collect { renderCustomQuickLabels(it) }
            }
            // 「上次成功 N 秒前」每秒更新
            launch {
                while (isActive) {
                    delay(1_000)
                    status.text = describe(g.session.state.value)
                }
            }
        }
    }

    override fun onStop() {
        observeJob?.cancel()
        super.onStop()
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    private fun updateSectionVisibility(s: SessionState) {
        val paired = s is SessionState.Active
        val isEnded = s is SessionState.Ended
        if (!paired || isEnded) {
            inSwitchEventScreen = false
        }
        val showSwitch = paired && !isEnded && inSwitchEventScreen
        pairSection.visibility = if (!paired) View.VISIBLE else View.GONE
        pairedSection.visibility = if (paired && !showSwitch) View.VISIBLE else View.GONE
        switchEventSection.visibility = if (showSwitch) View.VISIBLE else View.GONE
        serverUrlSection.visibility = if (hasDefaultServerUrl && !showSwitch) View.VISIBLE else View.GONE
        customQuickSection.visibility = if (!showSwitch) View.VISIBLE else View.GONE
    }

    internal fun enterSwitchEventScreen() {
        if (busy) return
        val s = graph.session.state.value
        if (s !is SessionState.Active || s is SessionState.Ended) return
        inSwitchEventScreen = true
        switchMessage.text = ""
        lastAutoSubmittedSwitchCode = null
        hideKeyboard()
        updateSectionVisibility(s)
        scrollView.scrollTo(0, 0)
    }

    internal fun exitSwitchEventScreen() {
        inSwitchEventScreen = false
        switchMessage.text = ""
        lastAutoSubmittedSwitchCode = null
        hideKeyboard()
        updateSectionVisibility(graph.session.state.value)
        scrollView.scrollTo(0, 0)
    }

    private fun render(s: SessionState, sharePending: Boolean, showPois: Boolean) {
        val paired = s is SessionState.Active
        val transitioned = lastRenderedPaired != null && lastRenderedPaired != paired
        lastRenderedPaired = paired
        if (transitioned) {
            inSwitchEventScreen = false
            hideKeyboard()
        }
        updateSectionVisibility(s)
        status.text = describe(s)
        if (s !is SessionState.Active) return

        val p = s.pairing
        eventTitle.text = p.event.title
        eventTime.text = "${formatTime(p.event.startsAt)} – ${formatTime(p.event.endsAt)}"
        riderChip.text = p.rider.name
        val argb = RiderColors.parse(p.rider.color) ?: RiderColors.FALLBACK_ARGB
        (riderChip.compoundDrawablesRelative[0] as? android.graphics.drawable.GradientDrawable)?.setColor(argb)

        val isEnded = s is SessionState.Ended
        val isFinished = s is SessionState.Finished
        val stopped = isEnded || isFinished || s is SessionState.Rejected
        pairNewButton.visibility = if (isEnded) View.VISIBLE else View.GONE
        resumeButton.visibility = if (isFinished) View.VISIBLE else View.GONE
        resumeMessage.visibility = if (isFinished && resumeMessage.text.isNotEmpty()) View.VISIBLE else View.GONE
        openSwitchEventButton.visibility = if (isEnded) View.GONE else View.VISIBLE

        val hr = p.rider.heartRateShared
        val power = p.rider.powerShared
        hrButton.text = when {
            sharePending -> "公開心率：更新中…"
            hr -> "公開心率：開"
            else -> "公開心率：關"
        }
        powerButton.text = when {
            sharePending -> "公開功率：更新中…"
            power -> "公開功率：開"
            else -> "公開功率：關"
        }
        hrButton.isEnabled = !sharePending && !stopped
        powerButton.isEnabled = !sharePending && !stopped
        shareHint.text = "關閉的項目只有你自己看得到（位置與速度仍會公開）"
        poiButton.text = if (showPois) "沿線地點：開" else "沿線地點：關"
        mapButton.isEnabled = !stopped
        status.setTextColor(
            when (s) {
                is SessionState.Uploading -> if (s.offline) Color.rgb(250, 204, 21) else Color.rgb(74, 222, 128)
                is SessionState.Finished -> Color.rgb(52, 211, 153)
                is SessionState.Ended, is SessionState.Rejected -> Color.rgb(248, 113, 113)
                else -> Color.WHITE
            },
        )
    }

    private fun expandServerUrlEditor() {
        urlSummary.visibility = View.GONE
        urlEditorSection.visibility = View.VISIBLE
        urlResetMessage.text = ""
        urlInput.requestFocus()
        urlInput.setSelection(urlInput.text.length)
    }

    private fun resetToDefaultServerUrl() {
        if (!hasDefaultServerUrl || busy) return
        graph.store.lastServerUrl = defaultServerUrl
        syncServerUrlDisplay(defaultServerUrl)
        urlResetMessage.setTextColor(Color.rgb(74, 222, 128))
        urlResetMessage.text = "已恢復預設網址"
        if (graph.session.pairing == null) {
            pairMessage.text = ""
        }
        hideKeyboard()
    }

    private fun updateUrlSummary(url: String) {
        val display = shortServerHost(url)
        val action = "（變更）"
        val full = "伺服器：$display$action"
        val spannable = SpannableString(full).apply {
            val start = full.length - action.length
            setSpan(ForegroundColorSpan(Color.rgb(56, 189, 248)), start, full.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            setSpan(UnderlineSpan(), start, full.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        urlSummary.text = spannable
    }

    private fun shortServerHost(url: String): String {
        val stripped = url.trim().removePrefix("https://").removePrefix("http://").trimEnd('/')
        val host = stripped.substringBefore('/')
        return if (host.length > 16) host.take(15) + "…" else host
    }

    private fun doPair() {
        if (busy) return
        hideKeyboard()
        urlResetMessage.text = ""
        val url = urlInput.text.toString()
        val code = codeInput.text.toString()
        val normalized = ServerUrl.normalize(url)
        if (normalized == null) {
            if (hasDefaultServerUrl) expandServerUrlEditor()
            pairMessage.setTextColor(Color.WHITE)
            pairMessage.text = "網址格式不對，請輸入主辦人給的 https 網址"
            return
        }
        graph.store.lastServerUrl = normalized
        busy = true
        pairButton.isEnabled = false
        pairMessage.setTextColor(Color.WHITE)
        pairMessage.text = "配對中…"
        scope.launch {
            val result = graph.session.pair(normalized, code)
            busy = false
            pairButton.isEnabled = true
            applyPairOutcome(result, normalized, fromSwitch = false)
        }
    }

    private fun applyPairOutcome(result: PairOutcome, normalizedUrl: String, fromSwitch: Boolean) {
        pairMessage.setTextColor(Color.WHITE)
        pairMessage.text = when (result) {
            is PairOutcome.Success -> ""
            PairOutcome.InvalidUrl -> {
                if (hasDefaultServerUrl) expandServerUrlEditor()
                "網址格式不對"
            }
            PairOutcome.InvalidCode -> "配對碼是 6 位數字"
            PairOutcome.NotFound -> "找不到這組配對碼，請確認手機上顯示的號碼"
            is PairOutcome.Failed -> {
                if (result.message.isBlank()) "連不上 $normalizedUrl"
                else "連不上 $normalizedUrl：${result.message}"
            }
        }
        if (result is PairOutcome.Success) {
            inSwitchEventScreen = false
            lastAutoSubmittedCode = null
            lastAutoSubmittedSwitchCode = null
            setTextSilently(codeInput, "")
            setTextSilently(switchCodeInput, "")
            switchMessage.text = ""
            resumeMessage.text = ""
            syncServerUrlDisplay(normalizedUrl)
            hideKeyboard()
            updateSectionVisibility(graph.session.state.value)
            if (ServerUrl.isInsecure(normalizedUrl)) pairMessage.text = "注意：這個網址不是 https，連線未加密"
        } else if (fromSwitch) {
            syncServerUrlDisplay(normalizedUrl)
        }
    }

    private fun syncServerUrlDisplay(url: String) {
        if (urlInput.text.toString() != url) urlInput.setText(url)
        if (hasDefaultServerUrl) {
            updateUrlSummary(url)
            urlEditorSection.visibility = View.GONE
            urlSummary.visibility = View.VISIBLE
        }
    }

    private fun startNewPairing() {
        if (busy) return
        hideKeyboard()
        inSwitchEventScreen = false
        lastAutoSubmittedCode = null
        lastAutoSubmittedSwitchCode = null
        val resolved = ServerUrl.resolveInitialUrl(graph.store.lastServerUrl, defaultServerUrl)
        if (resolved.replacedInsecure || resolved.replacedLoopback) {
            graph.store.lastServerUrl = resolved.url
        }
        val keptUrl = resolved.url
        if (resolved.replacedLoopback) {
            pairMessage.setTextColor(Color.rgb(250, 204, 21))
            pairMessage.text = "已改回預設伺服器網址"
        } else {
            pairMessage.text = ""
        }
        urlResetMessage.text = ""
        setTextSilently(codeInput, "")
        setTextSilently(switchCodeInput, "")
        switchMessage.text = ""
        resumeMessage.text = ""
        syncServerUrlDisplay(keptUrl)
        scope.launch {
            graph.session.unpair()
        }
    }

    private fun confirmSwitchEvent() {
        if (busy) return
        hideKeyboard()
        val code = switchCodeInput.text.toString().filter { !it.isWhitespace() }
        if (!RideSessionController.PAIRING_CODE.matches(code)) {
            switchMessage.text = "配對碼是 6 位數字"
            return
        }
        val currentUrl = ServerUrl.normalize(urlInput.text.toString())
            ?: graph.session.pairing?.serverUrl
            ?: ServerUrl.normalize(defaultServerUrl)
        if (currentUrl == null) {
            switchMessage.text = "網址格式不對，請先設定伺服器網址"
            return
        }
        switchMessage.text = ""
        AlertDialog.Builder(this)
            .setTitle("換到新活動？")
            .setMessage("目前的活動會解除配對。")
            .setPositiveButton("換活動") { _, _ -> performSwitchEvent(currentUrl, code) }
            .setNegativeButton("取消", null)
            .show()
    }

    private fun performSwitchEvent(url: String, code: String) {
        if (busy) return
        hideKeyboard()
        busy = true
        switchButton.isEnabled = false
        switchMessage.text = "配對中…"
        scope.launch {
            val result = graph.session.switchEvent(url, code)
            busy = false
            switchButton.isEnabled = true
            switchMessage.text = ""
            if (result !is PairOutcome.Success) {
                setTextSilently(codeInput, code)
            }
            applyPairOutcome(result, url, fromSwitch = true)
        }
    }

    private fun doResume() {
        if (busy) return
        busy = true
        resumeButton.isEnabled = false
        resumeButton.text = "確認中…"
        resumeMessage.text = ""
        scope.launch {
            val outcome = graph.session.resume()
            busy = false
            resumeButton.isEnabled = true
            resumeButton.text = "繼續上傳"
            resumeMessage.text = when (outcome) {
                ResumeOutcome.Resumed, ResumeOutcome.Ended, ResumeOutcome.Rejected -> ""
                ResumeOutcome.StillFinished -> "請先在手機點「繼續騎」，再按一次「繼續上傳」"
                is ResumeOutcome.Failed -> {
                    val serverUrl = graph.session.pairing?.serverUrl
                    val target = if (serverUrl.isNullOrBlank()) "伺服器" else serverUrl
                    if (outcome.message.isBlank()) "連不上 $target" else "連不上 $target：${outcome.message}"
                }
            }
            resumeMessage.visibility = if (
                graph.session.state.value is SessionState.Finished && resumeMessage.text.isNotEmpty()
            ) View.VISIBLE else View.GONE
        }
    }

    private fun togglePois() {
        val g = graph
        // 設定的文字由 observeJob 的 combine 更新
        g.setShowPois(!g.showPois.value)
    }

    private fun togglePrivacy(heartRate: Boolean) {
        val rider = graph.session.pairing?.rider ?: return
        val hr = rider.heartRateShared
        val power = rider.powerShared
        val wantHr = if (heartRate) !hr else hr
        val wantPower = if (heartRate) power else !power
        scope.launch {
            val actual = graph.session.setPrivacy(wantHr, wantPower)
            if (actual == (hr to power)) shareHint.text = "切換失敗（可能沒有網路），維持原設定。請稍後再試。"
        }
    }

    private fun confirmUnpair() {
        AlertDialog.Builder(this)
            .setTitle("解除配對？")
            .setMessage("解除後這台 Karoo 會停止回傳，並刪除儲存的配對資料。")
            .setPositiveButton("解除") { _, _ ->
                hideKeyboard()
                inSwitchEventScreen = false
                pairMessage.text = ""
                urlResetMessage.text = ""
                setTextSilently(switchCodeInput, "")
                switchMessage.text = ""
                resumeMessage.text = ""
                scope.launch { graph.session.unpair() }
            }
            .setNegativeButton("取消", null)
            .show()
    }
}
