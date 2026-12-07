import java.util.Properties

plugins {
    id("com.android.application")
}

// 正式包的签名：钥匙不进仓库。local.properties（已 gitignore）里给两行：
//   release.storeFile=/Users/you/.android-release/gerdr.jks
//   release.passFile=/Users/you/.android-release/gerdr.pass   （库和私钥同一个密码）
// 没配就不签 —— assembleRelease 出一个 unsigned 包，装不上，但不会悄悄拿 debug 钥匙签一个
// 「看着能用、以后却升级不上去」的包。**这把钥匙丢了，已经装上的人就只能卸了重装**（签名对不上
// 不让覆盖安装），所以它和密码文件一定要备份。
val local = Properties().apply {
    rootProject.file("local.properties").takeIf { it.exists() }?.inputStream()?.use { load(it) }
}
//
// 没有 local.properties 的地方（以后接 CI 时）走环境变量：`GERDR_APP_KEYSTORE`（jks 的路径）+
// `GERDR_APP_KEY_PASS`。本机那份优先。
// 文件不存在时当没配：local.properties 里先写好路径、钥匙还没生成（或者换了台机器）的时候，
// 直接 readText 会在配置阶段就抛，连 debug 包都编不出来。
val releaseStore = (local.getProperty("release.storeFile") ?: System.getenv("GERDR_APP_KEYSTORE"))
    ?.takeIf { it.isNotBlank() }?.let(::file)?.takeIf { it.exists() }
val releasePass = local.getProperty("release.passFile")?.let(::file)?.takeIf { it.exists() }?.readText()?.trim()
    ?: System.getenv("GERDR_APP_KEY_PASS")?.takeIf { it.isNotBlank() }

// 版本号发版时传（`-PappVersion=0.10.0`），不传就是本机开发那个占位。
// versionCode 必须单调增（系统拿它判「这是不是升级」，小了不让覆盖装），按 主.次.修 各占三位算：
// 0.10.0 → 10000、1.2.3 → 1002003。预发布后缀（-rc1）丢掉 —— 同一个号的正式版会装不上去，
// 所以只拿正式版本号出包
val appVersion = (findProperty("appVersion") as String?)?.removePrefix("v")?.substringBefore('-') ?: "0.1.0"
val appCode = appVersion.split('.').map { it.toIntOrNull() ?: 0 }
    .let { (it + listOf(0, 0, 0)).take(3) }
    .let { (ma, mi, pa) -> ma * 1_000_000 + mi * 1_000 + pa }
    .coerceAtLeast(1)

android {
    namespace = "io.github.zbysir.gerdr"
    compileSdk = 36

    defaultConfig {
        // 上架后改不了（见 docs/dev/ANDROID.md）
        applicationId = "io.github.zbysir.gerdr"
        minSdk = 28
        targetSdk = 36
        versionCode = appCode
        versionName = appVersion
    }

    signingConfigs {
        if (releaseStore != null && releasePass != null) {
            create("release") {
                storeFile = releaseStore
                storePassword = releasePass
                keyAlias = "gerdr"
                keyPassword = releasePass
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("release")
            // Phones only: the x86_64 copy of Gerdr Connect's Go library is for the emulator (debug builds)
            ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a") }
        }
    }
    // Gerdr Connect's Go library is ~11 MB per ABI; stored compressed it is ~4 MB in the apk (unpacked once at
    // install) instead of 11 MB uncompressed for every download of the App
    packaging { jniLibs { useLegacyPackaging = true } }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("androidx.core:core-ktx:1.16.0")
    // addWebMessageListener：桥只对服务器那个 origin 开（见 Bridge.kt）
    implementation("androidx.webkit:webkit:1.14.0")
    // passkey 批准页用 Custom Tabs 打开：真浏览器（passkey 能用、带着浏览器自己的登录态），
    // 而且能只占下半屏，上面还看得见要输的那个码
    implementation("androidx.browser:browser:1.8.0")
    // Scanning the pairing QR code. ZXing rather than Google's code scanner: that one needs Play services,
    // which most phones sold in China don't have. Brings its own camera screen and CAMERA permission request.
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")
    // Add-ons' WebSockets and HTTP requests from the phone itself (NativeNet): Android has no WebSocket client of its own
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    // Gerdr Connect (GConnect.kt): the Go library from mobile/gconnect, built by `make gconnect-android` (not in git)
    implementation(files("libs/gconnect.aar"))
}
