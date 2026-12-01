// The Android app (doc/native/android.md): the page in a WebView, its engine the
// native qemu this repo cross-builds. platforms/android/scripts/build-android.sh stages what the
// APK carries and runs this build:
//   -Ppmb.assets=DIR    the staged page (DIR/site/...), default build/android-site
//   -Ppmb.jniLibs=DIR   DIR/<abi>/libqemu-system-arm.so, default build/android-qemu
//   -Ppmb.version=X.Y.Z, -Ppmb.versionCode=N
// A release build is signed when PMB_KEYSTORE, PMB_KEYSTORE_PASSWORD,
// PMB_KEY_ALIAS and PMB_KEY_PASSWORD are set, and left unsigned otherwise.

plugins {
    id("com.android.application")
}

val buildDir = rootProject.file("../../build")
fun prop(name: String) = providers.gradleProperty(name).orNull
val assetsDir = prop("pmb.assets")?.let(::file) ?: File(buildDir, "android-site")
val jniLibsDir = prop("pmb.jniLibs")?.let(::file) ?: File(buildDir, "android-qemu")
val keystore = System.getenv("PMB_KEYSTORE")
// the repository's VERSION, X.Y.Z, when build-android.sh passes none
val repoVersion = rootProject.file("../../VERSION").readText().trim()
val repoVersionCode = repoVersion.split(".").map(String::toInt).let { (x, y, z) -> x * 10000 + y * 100 + z }

android {
    namespace = "io.github.siemens_mobile_hacks.pmb887x"
    compileSdk = 37
    buildToolsVersion = "37.0.0"

    defaultConfig {
        applicationId = "io.github.siemens_mobile_hacks.pmb887x"
        // Android 10: qemu uses ELF TLS, which bionic has from 29 on (platforms/android/scripts/build-android-qemu.sh)
        minSdk = 29
        targetSdk = 37
        versionCode = prop("pmb.versionCode")?.toInt() ?: repoVersionCode
        versionName = prop("pmb.version") ?: repoVersion
    }

    // qemu removed 32-bit hosts: one APK per 64-bit ABI
    splits {
        abi {
            isEnable = true
            reset()
            include("arm64-v8a", "x86_64")
            isUniversalApk = false
        }
    }

    sourceSets["main"].assets.directories += assetsDir.path
    sourceSets["main"].jniLibs.directories += jniLibsDir.path

    packaging {
        jniLibs {
            // extracted at install: the native library directory is the one
            // place an app may execute a file from (Host.kt)
            useLegacyPackaging = true
            // stripped by platforms/android/scripts/build-android-qemu.sh already
            keepDebugSymbols += "**/libqemu-system-arm.so"
        }
    }

    signingConfigs {
        if (keystore != null) {
            create("release") {
                storeFile = file(keystore)
                storePassword = System.getenv("PMB_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("PMB_KEY_ALIAS")
                keyPassword = System.getenv("PMB_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            // R8 takes the dex from 3.6 MB to 128 KB, mostly Kotlin's library
            // and androidx. The app reaches nothing by reflection; webkit's
            // boundary interfaces are kept by the rules its AAR carries
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
            if (keystore != null) signingConfig = signingConfigs.getByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    testOptions {
        unitTests.all {
            // the argv vectors platforms/desktop/bridge.mjs is tested against too
            it.systemProperty("pmb.vectors", rootProject.file("../../tests/fixtures/native-args.json").path)
        }
    }
}

dependencies {
    implementation("androidx.webkit:webkit:1.18.0")
    testImplementation("junit:junit:4.13.2")
    // android.jar's org.json is stubs in JVM tests
    testImplementation("org.json:json:20260814")
}
