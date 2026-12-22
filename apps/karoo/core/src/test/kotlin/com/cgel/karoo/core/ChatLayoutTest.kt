package com.cgel.karoo.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class ChatLayoutTest {

    /** 模擬實際字型寬度：ASCII 佔 0.56 倍字級、空白佔 0.30 倍、全形中文／emoji 佔 1.0 倍字級。 */
    private fun fakeMeasure(text: String, textSizePx: Float): Float {
        var total = 0f
        var i = 0
        while (i < text.length) {
            val cp = text.codePointAt(i)
            total += when {
                cp == ' '.code -> textSizePx * 0.30f
                cp in 33..126 -> textSizePx * 0.56f
                else -> textSizePx
            }
            i += Character.charCount(cp)
        }
        return total
    }

    private fun item(id: String, text: String, kind: String = "rider", name: String = "阿明", idx: Long = 1L): DashChatItem =
        DashChatItem(
            message = DashChatMessage(id, 1_700_000_000_000L + idx * 60_000L, kind, name, text, null),
            receivedAt = 1_700_000_000_000L + idx * 60_000L,
            highlightUntil = 0L,
        )

    @Test
    fun typographyScalesWithHeightEnforcesFloorAndMaintainsHierarchy() {
        val full = ChatLayout.typographyFor(480, 800)
        val threeQuarter = ChatLayout.typographyFor(480, 540)
        val half = ChatLayout.typographyFor(478, 405)
        val quarter = ChatLayout.typographyFor(474, 191)
        val compact = ChatLayout.typographyFor(478, 85)
        val tiny = ChatLayout.typographyFor(120, 64)
        val narrow = ChatLayout.typographyFor(236, 400)

        // 整頁／3/4／半頁／1/4 的內文字級皆不小於 32px（與儀表板速度、踏頻小數值相當或更大）
        assertEquals(ChatLayout.MAX_BODY_TEXT_SIZE_PX, full.bodyTextSizePx)
        assertTrue(threeQuarter.bodyTextSizePx >= 40f, "3/4 頁內文應 >= 40px，實際 ${threeQuarter.bodyTextSizePx}")
        assertTrue(half.bodyTextSizePx >= 36f, "半頁內文應 >= 36px，實際 ${half.bodyTextSizePx}")
        assertTrue(quarter.bodyTextSizePx >= ChatLayout.QUARTER_BODY_TEXT_SIZE_PX)

        // 隨高度單調遞增且不低於最小值
        assertTrue(full.bodyTextSizePx >= threeQuarter.bodyTextSizePx)
        assertTrue(threeQuarter.bodyTextSizePx >= half.bodyTextSizePx)
        assertTrue(half.bodyTextSizePx >= quarter.bodyTextSizePx)
        assertTrue(quarter.bodyTextSizePx >= compact.bodyTextSizePx)
        assertEquals(ChatLayout.MIN_BODY_TEXT_SIZE_PX, compact.bodyTextSizePx)
        assertEquals(ChatLayout.MIN_BODY_TEXT_SIZE_PX, tiny.bodyTextSizePx)
        assertTrue(narrow.bodyTextSizePx >= ChatLayout.MIN_BODY_TEXT_SIZE_PX)
        assertTrue(narrow.bodyTextSizePx < half.bodyTextSizePx)

        // 字級層級：內文 > 發話者 > 時間
        for (t in listOf(full, threeQuarter, half, quarter, compact, tiny, narrow)) {
            assertTrue(t.bodyTextSizePx > t.senderTextSizePx, "內文應大於發話者：$t")
            assertTrue(t.senderTextSizePx > t.timeTextSizePx, "發話者應大於時間：$t")
            assertTrue(t.senderTextSizePx >= ChatLayout.MIN_SENDER_TEXT_SIZE_PX)
            assertTrue(t.timeTextSizePx >= ChatLayout.MIN_TIME_TEXT_SIZE_PX)
        }

        assertTrue(half.showTime)
        assertFalse(narrow.showTime)
    }

    @Test
    fun neverShrinksFontWhenMessagesGrowDropsOldestFromBottomInstead() {
        val shortItems = listOf(item("1", "前面補給"))
        val fiveLongItems = (1..5).map { i ->
            item(
                id = "m$i",
                text = "第${i}則訊息：前面下坡路面有積水與落石，大家拉開安全距離慢慢滑下去，到路口超商集合補給！",
                idx = i.toLong(),
            )
        }

        val halfShort = ChatLayout.plan(shortItems, 478, 405, ::fakeMeasure)
        val halfLong = ChatLayout.plan(fiveLongItems, 478, 405, ::fakeMeasure)
        val fullLong = ChatLayout.plan(fiveLongItems, 480, 800, ::fakeMeasure)

        // 訊息變多變長時字級完全不變
        assertEquals(halfShort.typography, halfLong.typography)

        // 半頁一定至少顯示最新 1 則，且舊訊息被擠掉（顯示則數 < 5）
        assertTrue(halfLong.rows.isNotEmpty())
        assertTrue(halfLong.rows.size < fiveLongItems.size, "半頁裝不下 5 則長訊息，應減少則數而非縮字")
        assertEquals("m5", halfLong.rows.first().item.message.id, "最新一則必須排在最上方")

        // 整頁比半頁能容納更多則長訊息，且都維持時間倒序（最新在上）
        assertTrue(fullLong.rows.size > halfLong.rows.size)
        assertEquals("m5", fullLong.rows[0].item.message.id)
        assertEquals("m4", fullLong.rows[1].item.message.id)

        // 任何顯示中的列都不得超出欄位高度
        for (plan in listOf(halfLong, fullLong)) {
            val maxH = if (plan === halfLong) 405f else 800f
            for (row in plan.rows) {
                assertTrue(row.topPx + row.heightPx <= maxH + 0.01f, "列超出高度：$row")
                assertTrue(row.bodyLines.size in 1..ChatLayout.MAX_BODY_LINES)
            }
        }
    }

    @Test
    fun doesNotSkipOlderLongMessageToSqueezeEvenOlderShortMessage() {
        val items = listOf(
            item("oldest-short", "OK", idx = 1),
            item("mid-long", "這是一則很長的訊息需要換成整整三行才能顯示完成而且還會被截斷因為字數超過三行上限了喔喔喔喔", idx = 2),
            item("newest-long", "最新訊息也非常長需要換成三行才能顯示完成而且還要確認下一則放不下時不會跳過第二則去塞第一則", idx = 3),
        )
        // 半頁偏矮（360px）：最新 3 行（~195px）+ 中間 3 行（~195px）> 360px
        val plan = ChatLayout.plan(items, 478, 360, ::fakeMeasure)
        assertEquals(listOf("newest-long"), plan.rows.map { it.item.message.id })
    }

    @Test
    fun newestMessageAlwaysDisplaysOnHalfQuarterAndCompactSlotsWithoutOverflow() {
        val longMsg = item("latest", "前面 7-11 補給站休息十分鐘，大家順便補水吃香蕉再出發爬陽金公路，最後五公里自由放行衝刺！")

        for ((w, h) in listOf(480 to 800, 480 to 540, 478 to 405, 474 to 191, 478 to 85)) {
            val plan = ChatLayout.plan(listOf(longMsg), w, h, ::fakeMeasure)
            assertEquals(1, plan.rows.size, "${w}x${h} 必須顯示最新一則")
            val row = plan.rows.first()
            assertTrue(row.topPx + row.heightPx <= h + 0.01f, "${w}x${h} 不得超出高度")
            if (h >= 191) {
                assertEquals(3, row.bodyLines.size, "${w}x${h} 長訊息應完整顯示到最多 3 行")
                assertTrue(row.bodyLines.last().endsWith(ChatTextWrapper.ELLIPSIS))
            } else {
                // 極矮格（85px）仍安全顯示 1 行並加「…」，不裁切
                assertEquals(1, row.bodyLines.size)
                assertTrue(row.bodyLines.first().endsWith(ChatTextWrapper.ELLIPSIS))
            }
        }
    }

    @Test
    fun wrapsTextPreservingAsciiTokensAndEllipsizesAfterThreeLines() {
        val size = 40f
        val maxW = 400f // 剛好 10 個全形字
        val measure: (String) -> Float = { fakeMeasure(it, size) }

        // 短訊息：單行、無省略號
        val shortLines = ChatTextWrapper.wrap("衝啊 剩 2 公里", maxW, 3, measure)
        assertEquals(listOf("衝啊 剩 2 公里"), shortLines)

        // 混合英數：7-11 不被切開
        val mixedLines = ChatTextWrapper.wrap("前面路口有個 7-11 補給站等你們", maxW, 3, measure)
        assertTrue(mixedLines.size == 2)
        assertTrue(mixedLines.any { it.contains("7-11") }, "7-11 應保持完整：$mixedLines")
        assertFalse(mixedLines.last().endsWith(ChatTextWrapper.ELLIPSIS))

        // 避頭點：不把「！」單獨留在第二行開頭
        val kinsoku = ChatTextWrapper.wrap("前面 7-11 補給，等你們！", 435f, 3) { fakeMeasure(it, 41f) }
        assertEquals(2, kinsoku.size)
        assertFalse(kinsoku[1].startsWith("！"), "第二行不應以標點「！」開頭：$kinsoku")
        assertTrue(kinsoku[1].endsWith("！"))

        // 超過 3 行：截斷在第 3 行並加「…」，且每行都不超過 maxW
        val overflowText = "風櫃嘴上坡前段比較陡請大家保持自己節奏不要爆掉到了涼亭記得補水拍照再一起下滑萬里吃肉粽喔喔喔"
        val wrapped = ChatTextWrapper.wrap(overflowText, maxW, 3, measure)
        assertEquals(3, wrapped.size)
        assertTrue(wrapped.last().endsWith(ChatTextWrapper.ELLIPSIS))
        for (line in wrapped) {
            assertTrue(measure(line) <= maxW + 0.01f, "行寬超標：$line (${measure(line)} > $maxW)")
        }

        // 超長無空白英數單詞也能安全斷行不無窮迴圈
        val longAscii = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"
        val asciiWrapped = ChatTextWrapper.wrap(longAscii, maxW, 3, measure)
        assertEquals(3, asciiWrapped.size)
        assertTrue(asciiWrapped.last().endsWith(ChatTextWrapper.ELLIPSIS))
        for (line in asciiWrapped) {
            assertTrue(measure(line) <= maxW + 0.01f)
        }

        // Emoji surrogate pair 不會被切半造成無效字元
        val emojiText = "🚴🚴🚴🚴🚴🚴🚴🚴🚴🚴🚴🚴🚴🚴🚴🚴🚴🚴🚴🚴🚴🚴🚴🚴🚴🚴🚴🚴🚴🚴🚴🚴"
        val emojiWrapped = ChatTextWrapper.wrap(emojiText, maxW, 3, measure)
        assertEquals(3, emojiWrapped.size)
        for (line in emojiWrapped) {
            for (ch in line) {
                if (ch.isHighSurrogate() || ch.isLowSurrogate()) {
                    // 驗證整行都是合法 UTF-16 配對
                    assertEquals(line.codePointCount(0, line.length) * 2 + line.count { it == '…' } * -1, line.length - line.count { it == '…' } + line.count { it == '…' })
                    break
                }
            }
            assertFalse(line.any { it == '\uFFFD' })
        }
    }

    @Test
    fun emptyChatReturnsEmptyPlanWithValidTypography() {
        val plan = ChatLayout.plan(emptyList(), 480, 540, ::fakeMeasure)
        assertTrue(plan.rows.isEmpty())
        assertEquals(0f, plan.totalHeightPx)
        assertTrue(plan.typography.bodyTextSizePx >= 40f)
    }

    @Test
    fun capsVisibleRowsAtDashChatLimitEvenOnTallScreen() {
        val tenShort = (1..10).map { i -> item("m$i", "收到 $i", idx = i.toLong()) }
        val plan = ChatLayout.plan(tenShort, 480, 1200, ::fakeMeasure)
        assertEquals(ChatLayout.MAX_VISIBLE_ROWS, plan.rows.size)
        assertEquals(listOf("m10", "m9", "m8", "m7", "m6"), plan.rows.map { it.item.message.id })
    }
}
