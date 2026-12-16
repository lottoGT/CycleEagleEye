import java.util.Properties

pluginManagement {
    repositories {
        google {
            content {
                includeGroupByRegex("com\\.android.*")
                includeGroupByRegex("com\\.google.*")
                includeGroupByRegex("androidx.*")
            }
        }
        mavenCentral()
        gradlePluginPortal()
    }
}

// GitHub Packages 一律需要權杖（即使是公開套件）。讀取順序：
//   1. ~/.gradle/gradle.properties 或 -P 的 gpr.user / gpr.key
//   2. apps/karoo/local.properties 的 gpr.user / gpr.key（已 gitignore）
//   3. 環境變數 GPR_USER / GPR_KEY
// 權杖只需要 read:packages 權限。
val localProps = Properties().apply {
    val f = file("local.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}
fun gpr(name: String, env: String): String =
    providers.gradleProperty(name).orNull
        ?: localProps.getProperty(name)
        ?: System.getenv(env)
        ?: ""

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        // scripts/build-karoo-ext.sh 從原始碼發佈的 karoo-ext（不需要權杖）
        mavenLocal { content { includeGroup("io.hammerhead") } }
        google()
        mavenCentral()
        maven {
            url = uri("https://maven.pkg.github.com/hammerheadnav/karoo-ext")
            content { includeGroup("io.hammerhead") }
            credentials {
                username = gpr("gpr.user", "GPR_USER")
                password = gpr("gpr.key", "GPR_KEY")
            }
        }
    }
}

rootProject.name = "cgel-karoo"

// core：不依賴 Android 的邏輯與 JVM 單元測試，沒有 Android SDK 也能 `./gradlew :core:test`。
include(":core")

// app：Karoo 擴充本體，需要 Android SDK 與 karoo-ext 權杖。
// 沒有 SDK 的環境（例如只跑 core 測試）可用 -PcoreOnly 略過。
if (!providers.gradleProperty("coreOnly").isPresent) {
    include(":app")
}
