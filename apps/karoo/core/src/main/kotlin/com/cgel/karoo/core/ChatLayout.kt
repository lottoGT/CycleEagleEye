package com.cgel.karoo.core

import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * 聊天欄位的字級與間距配置（單位：邏輯螢幕像素）。
 * 僅由欄位寬高決定，絕不因訊息數量或字數過多而縮字。
 */
data class ChatTypography(
    val bodyTextSizePx: Float,
    val senderTextSizePx: Float,
    val timeTextSizePx: Float,
    val bodyLineHeightPx: Float,
    val headerLineHeightPx: Float,
    val rowPadTopPx: Float,
    val rowPadBottomPx: Float,
    val headerBodyGapPx: Float,
    val stripeWidthPx: Float,
    val leftPadPx: Float,
    val rightPadPx: Float,
    val dividerHeightPx: Float,
    val showTime: Boolean,
) {
    /** 單則訊息扣除內文高度後的固定高度（上下留白 + 發話者列 + 標頭與內文間距）。 */
    val rowChromeHeightPx: Float
        get() = rowPadTopPx + headerLineHeightPx + headerBodyGapPx + rowPadBottomPx

    /** 單則訊息指定行數所需的總高度。 */
    fun rowHeightPx(bodyLineCount: Int): Float =
        rowChromeHeightPx + bodyLineCount.coerceAtLeast(1) * bodyLineHeightPx
}

/** 排版完成的一則聊天列。 */
data class ChatPlannedRow(
    val item: DashChatItem,
    val bodyLines: List<String>,
    val topPx: Float,
    val heightPx: Float,
)

/** 聊天欄位整體排版結果（最新訊息在 index 0、由上往下排，超出高度的舊訊息直接捨棄）。 */
data class ChatLayoutPlan(
    val typography: ChatTypography,
    val rows: List<ChatPlannedRow>,
    val totalHeightPx: Float,
)

/**
 * 聊天欄位純計算排版：
 * - 依可用高度（整頁、3/4、半頁、1/4 等）算出最大可讀字級，但有最小字級保護。
 * - 空間不足時減少顯示則數（由下往上擠掉舊訊息），不縮小字級。
 * - 最新一則一定顯示，內文最多換 3 行，超過才截斷並加「…」。
 */
object ChatLayout {
    const val MAX_VISIBLE_ROWS = ContractConstants.DASH_CHAT_LIMIT
    const val MAX_BODY_LINES = 3

    const val MIN_BODY_TEXT_SIZE_PX = 26f
    const val QUARTER_BODY_TEXT_SIZE_PX = 32f
    const val MAX_BODY_TEXT_SIZE_PX = 44f
    const val MIN_SENDER_TEXT_SIZE_PX = 20f
    const val MIN_TIME_TEXT_SIZE_PX = 16f

    private const val COMPACT_HEIGHT_PX = 90f
    private const val QUARTER_HEIGHT_PX = 190f
    private const val FULL_HEIGHT_PX = 640f

    fun typographyFor(widthPx: Int, heightPx: Int): ChatTypography {
        val safeW = widthPx.coerceAtLeast(120)
        val safeH = heightPx.coerceAtLeast(64)

        val stripeW = if (safeW < 260) 8f else 10f
        val leftPad = stripeW + if (safeW < 260) 6f else 10f
        val rightPad = if (safeW < 260) 8f else 10f
        val bodyAvailW = (safeW - leftPad - rightPad).coerceAtLeast(60f)

        val rawByHeight = when {
            safeH >= FULL_HEIGHT_PX -> MAX_BODY_TEXT_SIZE_PX
            safeH >= QUARTER_HEIGHT_PX -> {
                val t = (safeH - QUARTER_HEIGHT_PX) / (FULL_HEIGHT_PX - QUARTER_HEIGHT_PX)
                QUARTER_BODY_TEXT_SIZE_PX + t * (MAX_BODY_TEXT_SIZE_PX - QUARTER_BODY_TEXT_SIZE_PX)
            }
            else -> {
                val t = ((safeH - COMPACT_HEIGHT_PX) / (QUARTER_HEIGHT_PX - COMPACT_HEIGHT_PX)).coerceIn(0f, 1f)
                MIN_BODY_TEXT_SIZE_PX + t * (QUARTER_BODY_TEXT_SIZE_PX - MIN_BODY_TEXT_SIZE_PX)
            }
        }.roundToInt().toFloat()

        // 窄欄（例如半寬 236px）避免一行不到 7 個字，但絕不低於最小字級
        val maxByWidth = floor(bodyAvailW / 7f)
        val bodySize = min(rawByHeight, maxByWidth).coerceIn(MIN_BODY_TEXT_SIZE_PX, MAX_BODY_TEXT_SIZE_PX)
        val senderSize = (bodySize * 0.75f).roundToInt().toFloat().coerceAtLeast(MIN_SENDER_TEXT_SIZE_PX)
        val timeSize = (bodySize * 0.58f).roundToInt().toFloat().coerceAtLeast(MIN_TIME_TEXT_SIZE_PX)

        val bodyLineH = ceil(bodySize * 1.22f)
        val headerLineH = ceil(senderSize * 1.18f)
        val padTop = (bodySize * 0.24f).roundToInt().toFloat().coerceIn(5f, 12f)
        val gap = (bodySize * 0.14f).roundToInt().toFloat().coerceIn(3f, 7f)
        val padBottom = (bodySize * 0.28f).roundToInt().toFloat().coerceIn(5f, 14f)

        return ChatTypography(
            bodyTextSizePx = bodySize,
            senderTextSizePx = senderSize,
            timeTextSizePx = timeSize,
            bodyLineHeightPx = bodyLineH,
            headerLineHeightPx = headerLineH,
            rowPadTopPx = padTop,
            rowPadBottomPx = padBottom,
            headerBodyGapPx = gap,
            stripeWidthPx = stripeW,
            leftPadPx = leftPad,
            rightPadPx = rightPad,
            dividerHeightPx = 2f,
            showTime = safeW >= 240,
        )
    }

    /**
     * 計算最終要顯示哪些訊息、每則換成幾行以及各自的 Y 座標與高度。
     * [items] 與 [DashPoller.chatHistory] 相同為時間升冪（最舊在前、最新在後）。
     */
    fun plan(
        items: List<DashChatItem>,
        widthPx: Int,
        heightPx: Int,
        measureBodyText: (text: String, textSizePx: Float) -> Float,
    ): ChatLayoutPlan = planWithItem(items, widthPx, heightPx) { _, text, size -> measureBodyText(text, size) }

    fun planWithItem(
        items: List<DashChatItem>,
        widthPx: Int,
        heightPx: Int,
        measureBodyText: (item: DashChatItem, text: String, textSizePx: Float) -> Float,
    ): ChatLayoutPlan {
        val safeW = widthPx.coerceAtLeast(120)
        val safeH = heightPx.coerceAtLeast(64)
        val typo = typographyFor(safeW, safeH)
        if (items.isEmpty()) {
            return ChatLayoutPlan(typography = typo, rows = emptyList(), totalHeightPx = 0f)
        }

        val bodyAvailW = (safeW - typo.leftPadPx - typo.rightPadPx).coerceAtLeast(typo.bodyTextSizePx)
        val newestFirst = items.asReversed().take(MAX_VISIBLE_ROWS)

        // 最新一則最多換 3 行；若欄位極矮（例如 85px 單排格）則依實際能塞進的行數上限截斷，避免裁切
        val maxLinesNewest = ((safeH - typo.rowChromeHeightPx) / typo.bodyLineHeightPx)
            .toInt()
            .coerceIn(1, MAX_BODY_LINES)

        val rows = ArrayList<ChatPlannedRow>(newestFirst.size)
        var cursorY = 0f

        for ((idx, item) in newestFirst.withIndex()) {
            val isNewest = idx == 0
            val lineCap = if (isNewest) maxLinesNewest else MAX_BODY_LINES
            val measure: (String) -> Float = { s -> measureBodyText(item, s, typo.bodyTextSizePx) }
            val lines = ChatTextWrapper.wrap(item.message.text, bodyAvailW, lineCap, measure)
            val naturalRowH = typo.rowHeightPx(lines.size)

            if (isNewest) {
                val actualH = min(naturalRowH, safeH.toFloat())
                rows.add(ChatPlannedRow(item = item, bodyLines = lines, topPx = 0f, heightPx = actualH))
                cursorY = actualH
            } else {
                val nextTop = cursorY + typo.dividerHeightPx
                if (nextTop + naturalRowH <= safeH) {
                    rows.add(ChatPlannedRow(item = item, bodyLines = lines, topPx = nextTop, heightPx = naturalRowH))
                    cursorY = nextTop + naturalRowH
                } else {
                    // 空間不足時直接捨棄這則與更舊的訊息，不縮字、不跳號
                    break
                }
            }
        }

        return ChatLayoutPlan(typography = typo, rows = rows, totalHeightPx = cursorY)
    }
}

/**
 * 純計算文字換行與「…」截斷器。
 * 保留英文／數字單詞（如 "7-11"、"km/h"）不被隨意切開，中文可於任意字元處換行，並安全處理 emoji surrogate pair。
 */
object ChatTextWrapper {
    const val ELLIPSIS = "\u2026"
    private const val NO_LINE_START_CHARS = "，。！？、；：）】」』》〉…,.!?;:)]"

    fun wrap(
        text: String,
        maxWidthPx: Float,
        maxLines: Int,
        measureText: (String) -> Float,
    ): List<String> {
        val limit = maxLines.coerceAtLeast(1)
        val normalized = normalizeWhitespace(text)
        if (normalized.isEmpty()) return listOf("")
        if (measureText(normalized) <= maxWidthPx) return listOf(normalized)

        val tokens = tokenize(normalized)
        val lines = ArrayList<String>(limit)
        var tokenIdx = 0

        while (tokenIdx < tokens.size && lines.size < limit - 1) {
            // 跳過新行開頭的空白
            while (tokenIdx < tokens.size && tokens[tokenIdx] == " ") tokenIdx++
            if (tokenIdx >= tokens.size) break

            val lineTokens = ArrayList<String>()
            val line = StringBuilder()
            while (tokenIdx < tokens.size) {
                val tok = tokens[tokenIdx]
                val candidate = if (line.isEmpty()) tok else line.toString() + tok
                if (measureText(candidate) <= maxWidthPx) {
                    line.append(tok)
                    lineTokens.add(tok)
                    tokenIdx++
                } else if (line.isEmpty()) {
                    // 單一 token 本身就超過行寬（例如超長英數）：改依 code point 切出最長前綴
                    val splitIdx = longestFittingPrefixEnd(tok, maxWidthPx, measureText, minOneCodePoint = true)
                    val piece = tok.substring(0, splitIdx)
                    line.append(piece)
                    lineTokens.add(piece)
                    val rest = tok.substring(splitIdx)
                    if (rest.isNotEmpty()) {
                        tokens[tokenIdx] = rest
                    } else {
                        tokenIdx++
                    }
                    break
                } else {
                    // 避頭點：若下一個 token 是結尾標點（如「！」「。」），把行尾最後一個非空白 token 一起帶到下一行
                    if (isLineStartProhibited(tok) && lineTokens.size >= 2) {
                        var pullIdx = lineTokens.size - 1
                        while (pullIdx > 0 && lineTokens[pullIdx] == " ") pullIdx--
                        if (pullIdx > 0) {
                            val pulledCount = lineTokens.size - pullIdx
                            repeat(pulledCount) { lineTokens.removeAt(lineTokens.lastIndex) }
                            tokenIdx -= pulledCount
                            line.setLength(0)
                            lineTokens.forEach { line.append(it) }
                        }
                    }
                    break
                }
            }
            lines.add(line.toString().trimEnd())
        }

        // 處理最後一行（若仍有剩餘文字）
        while (tokenIdx < tokens.size && tokens[tokenIdx] == " ") tokenIdx++
        if (tokenIdx < tokens.size) {
            val remaining = tokens.subList(tokenIdx, tokens.size).joinToString("").trimEnd()
            if (measureText(remaining) <= maxWidthPx) {
                lines.add(remaining)
            } else {
                lines.add(ellipsize(remaining, maxWidthPx, measureText))
            }
        }

        return lines.ifEmpty { listOf("") }
    }

    private fun isLineStartProhibited(token: String): Boolean =
        token.length == 1 && NO_LINE_START_CHARS.indexOf(token[0]) >= 0

    private fun ellipsize(
        text: String,
        maxWidthPx: Float,
        measureText: (String) -> Float,
    ): String {
        if (measureText(ELLIPSIS) > maxWidthPx) return ELLIPSIS
        val offsets = codePointBoundaries(text)
        var lo = 0
        var hi = offsets.size - 1
        var best = 0
        while (lo <= hi) {
            val mid = (lo + hi) ushr 1
            val end = offsets[mid]
            val candidate = text.substring(0, end).trimEnd() + ELLIPSIS
            if (measureText(candidate) <= maxWidthPx) {
                best = end
                lo = mid + 1
            } else {
                hi = mid - 1
            }
        }
        return text.substring(0, best).trimEnd() + ELLIPSIS
    }

    private fun longestFittingPrefixEnd(
        text: String,
        maxWidthPx: Float,
        measureText: (String) -> Float,
        minOneCodePoint: Boolean,
    ): Int {
        val offsets = codePointBoundaries(text)
        if (offsets.size <= 1) return text.length
        var lo = if (minOneCodePoint) 1 else 0
        var hi = offsets.size - 1
        var best = if (minOneCodePoint) offsets[1] else 0
        while (lo <= hi) {
            val mid = (lo + hi) ushr 1
            val end = offsets[mid]
            if (measureText(text.substring(0, end)) <= maxWidthPx) {
                best = end
                lo = mid + 1
            } else {
                hi = mid - 1
            }
        }
        return best
    }

    /** 回傳字串所有合法 UTF-16 code point 邊界（包含 0 與 text.length）。 */
    private fun codePointBoundaries(text: String): IntArray {
        val list = ArrayList<Int>(text.length + 1)
        var i = 0
        list.add(0)
        while (i < text.length) {
            i += Character.charCount(text.codePointAt(i))
            list.add(i)
        }
        return list.toIntArray()
    }

    private fun normalizeWhitespace(raw: String): String {
        val sb = StringBuilder(raw.length)
        var prevSpace = true
        var i = 0
        while (i < raw.length) {
            val cp = raw.codePointAt(i)
            val charCount = Character.charCount(cp)
            if (Character.isWhitespace(cp)) {
                if (!prevSpace) {
                    sb.append(' ')
                    prevSpace = true
                }
            } else {
                sb.appendCodePoint(cp)
                prevSpace = false
            }
            i += charCount
        }
        if (sb.isNotEmpty() && sb[sb.length - 1] == ' ') {
            sb.setLength(sb.length - 1)
        }
        return sb.toString()
    }

    private fun tokenize(text: String): MutableList<String> {
        val out = ArrayList<String>()
        var i = 0
        while (i < text.length) {
            val cp = text.codePointAt(i)
            when {
                cp == ' '.code -> {
                    out.add(" ")
                    i++
                }
                cp in 33..126 -> {
                    val start = i
                    while (i < text.length && text[i].code in 33..126) i++
                    out.add(text.substring(start, i))
                }
                else -> {
                    val charCount = Character.charCount(cp)
                    out.add(text.substring(i, i + charCount))
                    i += charCount
                }
            }
        }
        return out
    }
}
