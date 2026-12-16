package com.cgel.karoo.core

import kotlin.math.abs
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class RiderMapTest {
    @Test
    fun parsesColors() {
        assertEquals(0xFF38BDF8.toInt(), RiderColors.parse("#38bdf8"))
        assertEquals(0xFFFFAA00.toInt(), RiderColors.parse("#fa0"))
        assertNull(RiderColors.parse("blue"))
        assertNull(RiderColors.parse("#12345"))
    }

    @Test
    fun dimKeepsOpaqueButDarker() {
        val c = RiderColors.parse("#ffffff")!!
        val d = RiderColors.dim(c)
        assertEquals(0xFF, (d ushr 24) and 0xFF)
        assertTrue((d and 0xFF) < 0xFF)
    }

    @Test
    fun paletteIndexMatchesSharedPalette() {
        RiderColors.PALETTE.forEachIndexed { i, hex ->
            assertEquals(i, RiderColors.nearestPaletteIndex(RiderColors.parse(hex)!!))
        }
        assertEquals(20, RiderColors.PALETTE.size)
    }

    @Test
    fun markersJoinRidersAndStatesAndDimOffline() {
        val snap = Fixtures.snapshot(Fixtures.event(0), Fixtures.rider(), 0)
        val markers = RiderMarkers.from(snap, selfRiderId = "rd1")
        assertEquals(listOf("rd2", "rd1"), markers.map { it.riderId }, "自己畫在最上層")
        val other = markers.first()
        assertFalse(other.online)
        assertEquals("小華", other.name)
        assertNotEquals(other.baseColorArgb, other.colorArgb)
        assertEquals(1, other.paletteIndex)
        val me = markers.last()
        assertTrue(me.isSelf)
        assertEquals(me.baseColorArgb, me.colorArgb)
    }

    @Test
    fun ridersWithoutStateAreNotDrawn() {
        val snap = Fixtures.snapshot(Fixtures.event(0), Fixtures.rider(), 0).let { it.copy(states = it.states.take(1)) }
        assertEquals(1, RiderMarkers.from(snap, null).size)
    }

    @Test
    fun fitPutsEveryPointOnScreen() {
        val pts = listOf(25.17 to 121.44, 25.18 to 121.45, 25.10 to 121.60)
        val w = 480
        val h = 640
        val v = assertNotNull(Viewport.fit(pts, w, h, paddingPx = 40))
        pts.forEach { (lat, lng) ->
            val (x, y) = v.project(lat, lng, w, h)
            assertTrue(x in 0.0..w.toDouble() && y in 0.0..h.toDouble(), "($lat,$lng) → ($x,$y) at z=${v.zoom}")
        }
        // 再放大一級就會有人出界（確認不是無腦縮到最小）
        val tighter = v.zoomBy(1.0)
        assertTrue(pts.any { (lat, lng) ->
            val (x, y) = tighter.project(lat, lng, w, h)
            x < 40 || x > w - 40 || y < 40 || y > h - 40
        })
    }

    @Test
    fun fitSinglePointUsesMaxZoomCentred() {
        val v = assertNotNull(Viewport.fit(listOf(25.0 to 121.5), 480, 640, maxZoom = 16.0))
        assertEquals(16.0, v.zoom)
        val (x, y) = v.project(25.0, 121.5, 480, 640)
        assertTrue(abs(x - 240) < 1e-6 && abs(y - 320) < 1e-6)
    }

    @Test
    fun fitEmptyIsNull() {
        assertNull(Viewport.fit(emptyList(), 100, 100))
    }

    @Test
    fun zoomIsClamped() {
        assertEquals(Viewport.MAX_ZOOM, Viewport(0.0, 0.0, 18.5).zoomBy(5.0).zoom)
        assertEquals(Viewport.MIN_ZOOM, Viewport(0.0, 0.0, 4.0).zoomBy(-5.0).zoom)
    }

    @Test
    fun metersPerPixelAtEquatorZoom0() {
        val mpp = Viewport(0.0, 0.0, 0.0).metersPerPixel()
        assertTrue(abs(mpp - 156_543.03) < 1)
    }

    @Test
    fun northIsUp() {
        val v = Viewport(25.0, 121.5, 15.0)
        val (_, yNorth) = v.project(25.01, 121.5, 100, 100)
        val (xEast, _) = v.project(25.0, 121.51, 100, 100)
        assertTrue(yNorth < 50)
        assertTrue(xEast > 50)
    }

    @Test
    fun panMovesContentWithFinger() {
        val v = Viewport(25.0, 121.5, 15.0)
        val (x0, y0) = v.project(25.0, 121.5, 200, 200)
        val panned = v.panByPixels(30.0, -20.0)
        val (x1, y1) = panned.project(25.0, 121.5, 200, 200)
        assertTrue(abs(x1 - x0 - 30.0) < 1e-6, "x moved ${x1 - x0}")
        assertTrue(abs(y1 - y0 + 20.0) < 1e-6, "y moved ${y1 - y0}")
    }

    @Test
    fun initialsOnlyForAsciiLettersAndDigits() {
        assertEquals('l', markerInitial(" Luo"))
        assertEquals('7', markerInitial("7-Eleven 車隊"))
        assertNull(markerInitial("阿明"))
        assertNull(markerInitial("Émile"))
        assertNull(markerInitial(""))
        assertNull(markerInitial("🚴 Bob"))
    }

    private fun testMarker(
        id: String,
        name: String,
        lat: Double,
        lng: Double,
        online: Boolean = true,
        isSelf: Boolean = false,
    ) = RiderMarker(
        riderId = id,
        name = name,
        lat = lat,
        lng = lng,
        headingDeg = null,
        baseColorArgb = 0xFF38BDF8.toInt(),
        colorArgb = 0xFF38BDF8.toInt(),
        paletteIndex = 0,
        online = online,
        isSelf = isSelf,
    )

    @Test
    fun hitTestHitsDotAndWithin48dp() {
        val v = Viewport(25.0, 121.5, 15.0)
        val w = 480
        val h = 640
        val density = 2.0
        val m = testMarker("r1", "小華", 25.0, 121.5)
        val (mx, my) = v.project(m.lat, m.lng, w, h)

        // 直接點中光點中心
        assertEquals("r1", hitTestRider(mx, my, v, w, h, listOf(m), density))
        // 在光點左側 47dp（48dp 內）仍應命中
        assertEquals("r1", hitTestRider(mx - 47.0 * density, my, v, w, h, listOf(m), density))
        // 超過 48dp（左側 50dp，不在名字那一側）應回 null
        assertNull(hitTestRider(mx - 50.0 * density, my, v, w, h, listOf(m), density))
    }

    @Test
    fun hitTestHitsNameLabelEvenFarFromDot() {
        val v = Viewport(25.0, 121.5, 15.0)
        val w = 480
        val h = 640
        val density = 2.0
        // 長名字：寬度約 6 * 15dp = 90dp，文字末端距光點中心超過 48dp
        val m = testMarker("r1", "陽明山爬坡王", 25.0, 121.5)
        val (mx, my) = v.project(m.lat, m.lng, w, h)

        // 點在名字右半段（距光點中心 80dp，但落在標籤範圍內）
        assertEquals("r1", hitTestRider(mx + 80.0 * density, my, v, w, h, listOf(m), density))
        // 離標籤右緣再往右超過 48dp 應回 null
        assertNull(hitTestRider(mx + 180.0 * density, my, v, w, h, listOf(m), density))
    }

    @Test
    fun hitTestReturnsNullOnEmptySpaceOrEmptyMarkers() {
        val v = Viewport(25.0, 121.5, 15.0)
        val m = testMarker("r1", "阿明", 25.0, 121.5)
        assertNull(hitTestRider(0.0, 0.0, v, 480, 640, listOf(m), density = 2.0))
        assertNull(hitTestRider(240.0, 320.0, v, 480, 640, emptyList(), density = 2.0))
    }

    @Test
    fun hitTestPicksNearestWhenTwoRidersOverlap() {
        val v = Viewport(25.0, 121.5, 16.0)
        val w = 480
        val h = 640
        val density = 1.0
        // 把 r2 放在 r1 右側約 20px（正好壓在 r1 名字標籤起點上）
        val r1 = testMarker("r1", "阿明大隊長", 25.0, 121.5)
        val shifted = v.panByPixels(-20.0, 0.0)
        val r2 = testMarker("r2", "小華", shifted.centerLat, shifted.centerLng)
        val (x1, y1) = v.project(r1.lat, r1.lng, w, h)
        val (x2, y2) = v.project(r2.lat, r2.lng, w, h)
        assertTrue(abs((x2 - x1) - 20.0) < 0.5)

        // 點在靠 r1 光點側 → 命中 r1
        assertEquals("r1", hitTestRider(x1 + 4.0, y1, v, w, h, listOf(r1, r2), density))
        // 點在 r2 光點中心（雖然同時落在 r1 標籤內）→ r2 較近應命中 r2
        assertEquals("r2", hitTestRider(x2, y2, v, w, h, listOf(r1, r2), density))
        // 完全同點時取畫在最上層（清單較後）的車友
        val rSame = testMarker("rTop", "上層", 25.0, 121.5, isSelf = true)
        assertEquals("rTop", hitTestRider(x1, y1, v, w, h, listOf(r1, rSame), density))
    }

    @Test
    fun zoomAroundKeepsFocusPointFixedAndRespectsLimits() {
        val v = Viewport(25.0, 121.5, 14.0)
        val w = 480
        val h = 640
        val targetLat = 25.005
        val targetLng = 121.508
        val (fx, fy) = v.project(targetLat, targetLng, w, h)

        val zoomed = v.zoomAround(1.5, fx, fy, w, h)
        assertEquals(15.5, zoomed.zoom, 1e-9)
        val (nx, ny) = zoomed.project(targetLat, targetLng, w, h)
        assertTrue(abs(nx - fx) < 1e-6 && abs(ny - fy) < 1e-6, "($fx,$fy) → ($nx,$ny)")

        // 已在上限時再放大不應漂移
        val atMax = Viewport(25.0, 121.5, Viewport.MAX_ZOOM)
        assertEquals(atMax, atMax.zoomAround(2.0, 100.0, 100.0, w, h))
    }

    @Test
    fun formatFollowedRiderInfoShowsRelativeDistanceAndRespectsPrivacy() {
        val ev = Fixtures.event(0)
        val me = Fixtures.rider("me", "#38bdf8").copy(name = "阿明")
        val ahead = Fixtures.rider("r2", "#f59e0b").copy(name = "小華")
        val behind = Fixtures.rider("r3", "#22c55e").copy(name = "大強")

        val myState = Fixtures.state("me", 25.17, 121.44).copy(routeDistM = 2000.0, rank = 2)
        val aheadState = Fixtures.state("r2", 25.18, 121.45).copy(
            routeDistM = 2350.0,
            rank = 1,
            speedKph = 34.2,
            hrBpm = 162.4,
            powerW = 248.6,
            powerEstimated = false,
        )
        // 對方關閉心率與功率分享（伺服器已過濾為 null），且無路線距離
        val behindPrivate = Fixtures.state("r3", 25.16, 121.43).copy(
            routeDistM = null,
            rank = 3,
            speedKph = 27.0,
            hrBpm = null,
            powerW = null,
            powerEstimated = false,
        )
        val snap = RoomSnapshot(
            eventId = ev.id,
            status = EventStatus.LIVE,
            serverTime = 0,
            endsAt = ev.endsAt,
            riders = listOf(me, ahead, behind),
            states = listOf(myState, aheadState, behindPrivate),
            groups = emptyList(),
        )

        assertEquals(
            "小華・第 1 名・前方 350 m\n34.2 km/h・162 bpm・249 W",
            formatFollowedRiderInfo(snap, "r2", "me"),
        )
        // 隱私過濾掉的心率、功率絕不顯示或補值；沒有 routeDistM 不顯示距離差
        assertEquals(
            "大強・第 3 名\n27.0 km/h",
            formatFollowedRiderInfo(snap, "r3", "me"),
        )
        // 後方距離與估算功率標 ~
        val behindWithDist = snap.copy(
            states = listOf(
                myState,
                aheadState,
                behindPrivate.copy(routeDistM = 750.0, powerW = 195.0, powerEstimated = true),
            ),
        )
        assertEquals(
            "大強・第 3 名・後方 1.3 km\n27.0 km/h・~195 W",
            formatFollowedRiderInfo(behindWithDist, "r3", "me"),
        )
        // 跟隨自己不顯示距離差
        assertEquals(
            "阿明・第 2 名\n28.0 km/h・~210 W",
            formatFollowedRiderInfo(snap, "me", "me"),
        )
        // 找不到車友回 null
        assertNull(formatFollowedRiderInfo(snap, "missing", "me"))
    }

    @Test
    fun haversineMatchesSharedEarthRadius() {
        assertEquals(0.0, haversineM(25.0, 121.0, 25.0, 121.0))
        // 0.01 緯度 ≈ 1111.9 m（與 @cgel/shared 的地球半徑 6_371_008.8 相同）
        assertTrue(abs(haversineM(25.0, 121.0, 25.01, 121.0) - 1111.9) < 1.0)
    }

    @Test
    fun formatFollowedRiderInfoInFreeModeShowsStraightLineGapAndRiddenM() {
        val ev = Fixtures.event(0)
        val me = Fixtures.rider("me", "#38bdf8").copy(name = "阿明")
        val other = Fixtures.rider("r2", "#f59e0b").copy(name = "小華")

        val myState = Fixtures.state("me", 25.0, 121.0)
        val otherState = Fixtures.state("r2", 25.01, 121.0).copy(
            rank = 1,
            riddenM = 15300.0,
            speedKph = 30.0,
            hrBpm = null,
            powerW = null,
            powerEstimated = false,
        )
        val snap = RoomSnapshot(
            eventId = ev.id,
            status = EventStatus.LIVE,
            serverTime = 0,
            endsAt = ev.endsAt,
            riders = listOf(me, other),
            states = listOf(myState, otherState),
            groups = emptyList(),
            rankingMode = "free",
        )

        // 直線距離 1111.95 m → 1.1 km；已騎 15300 m → 15 km；心率功率 null 不顯示
        assertEquals(
            "小華・第 1 名・相距 1.1 km・已騎 15 km\n30.0 km/h",
            formatFollowedRiderInfo(snap, "r2", "me"),
        )

        // 跟隨自己：沒有「相距」，但仍顯示自己的已騎距離
        val selfSnap = snap.copy(states = listOf(myState.copy(riddenM = 2500.0, rank = 2), otherState))
        assertEquals(
            "阿明・第 2 名・已騎 2.5 km\n28.0 km/h・~210 W",
            formatFollowedRiderInfo(selfSnap, "me", "me"),
        )

        // 對方沒有已騎距離：不顯示「已騎」
        val noRidden = snap.copy(states = listOf(myState, otherState.copy(riddenM = null)))
        assertEquals(
            "小華・第 1 名・相距 1.1 km\n30.0 km/h",
            formatFollowedRiderInfo(noRidden, "r2", "me"),
        )

        // stale：第一行最後是「連線中斷」
        assertEquals(
            "小華・第 1 名・相距 1.1 km・已騎 15 km・連線中斷\n30.0 km/h",
            formatFollowedRiderInfo(snap, "r2", "me", stale = true),
        )
    }
}
