import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import java.util.Locale
import java.util.Properties

val karooLocalProps = Properties().apply {
    val f = rootProject.file("local.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}
val defaultServerUrl = karooLocalProps.getProperty("cgel.serverUrl")?.trim().orEmpty()
val defaultServerUrlLiteral = "\"" + defaultServerUrl.replace("\\", "\\\\").replace("\"", "\\\"") + "\""

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.serialization")
}

android {
    namespace = "com.cgel.karoo"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.cgel.karoo"
        // 與 karoo-ext 相同（Karoo 2 / Karoo 3 都能裝）
        minSdk = 23
        targetSdk = 34
        versionCode = 2
        versionName = "0.1.1"
        buildConfigField("String", "DEFAULT_SERVER_URL", defaultServerUrlLiteral)
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    testOptions {
        unitTests {
            isIncludeAndroidResources = true
            all {
                // 避免 Robolectric 測試在 headless Mac 跳出 Dock 圖示，並允許傳入截圖輸出目錄
                it.systemProperty("java.awt.headless", "true")
                System.getProperty("cgel.screenshotOutDir")?.let { dir ->
                    it.systemProperty("cgel.screenshotOutDir", dir)
                }
            }
        }
    }

    packaging {
        resources.excludes += setOf("META-INF/*.kotlin_module", "META-INF/versions/**")
    }
}

kotlin {
    compilerOptions { jvmTarget.set(JvmTarget.JVM_17) }
}

dependencies {
    implementation(project(":core"))
    // 版本對齊 vendor/karoo-ext/lib/build.gradle.kts 的 libVersion
    implementation("io.hammerhead:karoo-ext:1.1.9")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    implementation("androidx.core:core-ktx:1.13.1")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.13")
    testImplementation("androidx.test:core:1.6.1")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.9.0")
}

// ───────── Karoo 地圖圖層的「顏色 + 名字首字」圖示 ─────────
// Symbol.Icon 只收 drawable 資源 id，不能動態畫字，所以在建置時產生：
//   ic_dot_<色>[_off]（40 個圓）、ic_glyph_<字>[_off]（72 個字形）、ic_rider_<色>_<字>[_off]（1440 個 layer-list）。
// 色盤取自 core 的 RiderColors.PALETTE（唯一來源），字形取自 rider-glyphs.txt。
val riderIconsDir = layout.buildDirectory.dir("generated/riderIcons/res")

val generateRiderIcons by tasks.registering {
    val glyphFile = file("rider-glyphs.txt")
    val paletteSource = rootProject.file("core/src/main/kotlin/com/cgel/karoo/core/RiderMap.kt")
    inputs.files(glyphFile, paletteSource)
    outputs.dir(riderIconsDir)
    doLast {
        val out = riderIconsDir.get().asFile.resolve("drawable")
        out.deleteRecursively()
        out.mkdirs()
        val paletteBlock = Regex("""PALETTE[^=]*=\s*listOf\(([^)]*)\)""").find(paletteSource.readText())!!.groupValues[1]
        val palette = Regex("\"(#[0-9a-fA-F]{6})\"").findAll(paletteBlock).map { it.groupValues[1] }.toList()
        check(palette.size == 20) { "palette size ${palette.size}" }
        fun dim(hex: String): String {
            val c = hex.removePrefix("#").chunked(2).map { (it.toInt(16) * 0.4).toInt() }
            return "#%02X%02X%02X".format(c[0], c[1], c[2])
        }
        val header = "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n<!-- 建置時產生（app/build.gradle.kts generateRiderIcons），不要手改 -->\n"
        fun vector(body: String) = header +
            "<vector xmlns:android=\"http://schemas.android.com/apk/res/android\"\n" +
            "    android:width=\"28dp\" android:height=\"28dp\" android:viewportWidth=\"28\" android:viewportHeight=\"28\">\n" +
            body + "</vector>\n"

        palette.forEachIndexed { i, hex ->
            for (off in listOf(false, true)) {
                val fill = if (off) dim(hex) else hex.uppercase()
                val stroke = if (off) "#9CA3AF" else "#FFFFFF"
                out.resolve("ic_dot_${i}${if (off) "_off" else ""}.xml").writeText(
                    vector(
                        "    <path android:fillColor=\"$fill\" android:strokeColor=\"$stroke\" android:strokeWidth=\"2.5\"\n" +
                            "        android:pathData=\"M14,2.5a11.5,11.5 0,1 1,0 23a11.5,11.5 0,1 1,0 -23z\" />\n",
                    ),
                )
            }
        }

        // 字形：4×6 格子 → 置中、高 11 的區域
        val scale = 11.0 / 6
        val ox = 14 - 2 * scale
        val oy = 14 - 3 * scale
        val glyphs = glyphFile.readLines().filter { it.isNotBlank() && !it.startsWith("#") }.map {
            val ch = it.substringBefore(' ')
            ch to it.substringAfter(' ').trim()
        }
        check(glyphs.size == 36) { "glyph count ${glyphs.size}" }
        fun transform(path: String): String {
            val tokens = Regex("[MLQZ]|-?[0-9.]+").findAll(path).map { it.value }.toList()
            val sb = StringBuilder()
            var coord = 0
            for (t in tokens) {
                if (t[0].isLetter()) {
                    sb.append(' ').append(t)
                    coord = 0
                } else {
                    val v = t.toDouble()
                    val mapped = if (coord % 2 == 0) ox + v * scale else oy + v * scale
                    sb.append(if (coord % 2 == 0) " " else ",").append("%.2f".format(Locale.ROOT, mapped))
                    coord++
                }
            }
            return sb.toString().trim()
        }
        for ((ch, path) in glyphs) {
            val key = ch.lowercase()
            for (off in listOf(false, true)) {
                val color = if (off) "#9CA3AF" else "#FFFFFF"
                out.resolve("ic_glyph_${key}${if (off) "_off" else ""}.xml").writeText(
                    vector(
                        "    <path android:strokeColor=\"$color\" android:strokeWidth=\"2.4\" android:fillColor=\"#00000000\"\n" +
                            "        android:strokeLineCap=\"round\" android:strokeLineJoin=\"round\"\n" +
                            "        android:pathData=\"${transform(path)}\" />\n",
                    ),
                )
            }
        }

        for (i in palette.indices) for ((ch, _) in glyphs) for (off in listOf(false, true)) {
            val sfx = if (off) "_off" else ""
            val key = ch.lowercase()
            out.resolve("ic_rider_${i}_${key}$sfx.xml").writeText(
                header + "<layer-list xmlns:android=\"http://schemas.android.com/apk/res/android\">\n" +
                    "    <item android:drawable=\"@drawable/ic_dot_$i$sfx\" />\n" +
                    "    <item android:drawable=\"@drawable/ic_glyph_$key$sfx\" />\n" +
                    "</layer-list>\n",
            )
        }
    }
}

android.sourceSets["main"].res.srcDir(riderIconsDir)
tasks.named("preBuild") { dependsOn(generateRiderIcons) }
