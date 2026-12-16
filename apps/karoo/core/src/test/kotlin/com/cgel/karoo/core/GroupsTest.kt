package com.cgel.karoo.core

import kotlin.test.Test
import kotlin.test.assertEquals

class GroupsTest {
    @Test
    fun distanceFormat() {
        assertEquals("15 m", Format.distance(15.2))
        assertEquals("9.9 km", Format.distance(9_949.0))
        assertEquals("23 km", Format.distance(23_400.0))
    }

    @Test
    fun polylineMatchesGoogleReferenceExample() {
        // https://developers.google.com/maps/documentation/utilities/polylinealgorithm
        val pts = listOf(38.5 to -120.2, 40.7 to -120.95, 43.252 to -126.453)
        assertEquals("_p~iF~ps|U_ulLnnqC_mqNvxq`@", Polyline.encode(pts))
    }
}
