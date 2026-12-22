package com.cgel.karoo.extension

import android.content.Context
import android.graphics.drawable.LayerDrawable
import android.graphics.drawable.VectorDrawable
import androidx.test.core.app.ApplicationProvider
import com.cgel.karoo.R
import com.cgel.karoo.ui.TestCgelApp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory

@RunWith(RobolectricTestRunner::class)
@Config(application = TestCgelApp::class, sdk = [34])
class RiderIconsTest {

    @Test
    fun generatedRiderIconsAreAllSingleVectorDrawablesWithoutLayerList() {
        val baseDirPath = System.getProperty("cgel.riderIconsDir")
            ?: error("missing system property cgel.riderIconsDir")
        val drawableDir = File(baseDirPath, "drawable")
        assertTrue("generated drawable dir should exist: $drawableDir", drawableDir.isDirectory)

        val xmlFiles = drawableDir.listFiles { f -> f.isFile && f.extension == "xml" }
            ?.sortedBy { it.name }
            .orEmpty()

        // 20 色 × 36 字元（a-z, 0-9）× 2 狀態（online / _off）= 1440；不再產生 ic_dot_* 或 ic_glyph_*
        assertEquals(1440, xmlFiles.size)
        assertTrue(
            "should not generate unused ic_dot_* or ic_glyph_* drawables",
            xmlFiles.none { it.name.startsWith("ic_dot_") || it.name.startsWith("ic_glyph_") },
        )

        val dbf = DocumentBuilderFactory.newInstance()
        for (file in xmlFiles) {
            assertTrue("unexpected filename ${file.name}", file.name.startsWith("ic_rider_"))
            val text = file.readText()
            assertFalse("${file.name} must not contain layer-list", text.contains("layer-list"))
            val doc = dbf.newDocumentBuilder().parse(file)
            assertEquals("${file.name} root must be <vector>", "vector", doc.documentElement.tagName)
            assertEquals(
                "${file.name} should have 2 paths (circle + glyph)",
                2,
                doc.getElementsByTagName("path").length,
            )
        }
    }

    @Test
    fun riderAndMapDrawablesLoadAsVectorDrawableNotLayerDrawable() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val sampleIds = listOf(
            R.drawable.ic_rider_0_a,
            R.drawable.ic_rider_0_a_off,
            R.drawable.ic_rider_19_9,
            R.drawable.ic_rider_19_9_off,
            R.drawable.ic_rider_0,
            R.drawable.ic_rider_0_off,
            R.drawable.ic_poi_convenience,
            R.drawable.ic_support_car,
        )
        for (resId in sampleIds) {
            val drawable = context.getDrawable(resId)
            val name = context.resources.getResourceEntryName(resId)
            assertNotNull("$name should load", drawable)
            assertFalse("$name must not be LayerDrawable", drawable is LayerDrawable)
            assertTrue("$name should be VectorDrawable (was ${drawable!!::class.java.name})", drawable is VectorDrawable)
        }
    }
}
