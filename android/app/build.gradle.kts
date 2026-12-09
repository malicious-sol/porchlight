import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

// The end-to-end test points these at a fake TMDB; real builds use TMDB itself.
val tmdbApi = (findProperty("porchlight.tmdbApi") as String?) ?: "https://api.themoviedb.org/3"
val tmdbImages = (findProperty("porchlight.tmdbImages") as String?) ?: "https://image.tmdb.org/t/p/"
// Sync talks to GitHub; the end-to-end test points it at a fake one.
val githubApi = (findProperty("porchlight.githubApi") as String?) ?: "https://api.github.com"
// Release signing comes from the CI secret; without it, release builds use the debug key.
val keystore: String? = System.getenv("PORCHLIGHT_KEYSTORE")

android {
    namespace = "app.porchlight.tv"
    compileSdk = 36

    defaultConfig {
        applicationId = "app.porchlight.tv"
        minSdk = 23
        targetSdk = 36
        // Raise both for every release: installed copies update when versionCode goes up.
        versionCode = 4
        versionName = "1.3.0"
        buildConfigField("String", "TMDB_API", "\"$tmdbApi\"")
        buildConfigField("String", "TMDB_IMAGES", "\"$tmdbImages\"")
        buildConfigField("String", "GITHUB_API", "\"$githubApi\"")
        buildConfigField("String", "UPDATE_BASE", "\"https://github.com/malicious-sol/porchlight/releases/download/tv/\"")
    }

    signingConfigs {
        if (keystore != null) {
            create("release") {
                storeFile = file(keystore)
                storePassword = System.getenv("PORCHLIGHT_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("PORCHLIGHT_KEY_ALIAS") ?: "porchlight"
                keyPassword = System.getenv("PORCHLIGHT_KEY_PASSWORD") ?: System.getenv("PORCHLIGHT_KEYSTORE_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = if (keystore != null) signingConfigs.getByName("release") else signingConfigs.getByName("debug")
        }
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    // The parsing and matching code lives in ../core, which has its own JVM tests.
    sourceSets["main"].java.srcDir("../core/src/main/kotlin")

    packaging {
        resources.excludes += setOf("/META-INF/{AL2.0,LGPL2.1}", "/META-INF/versions/9/OSGI-INF/MANIFEST.MF")
    }

    // CI runs lint for one thing: calls that don't exist on the oldest Android it installs on
    // (minSdk 23; Fire OS 6 sticks are Android 7.1). The emulator test runs a newer Android.
    lint {
        checkReleaseBuilds = false
        checkOnly.add("NewApi")
        abortOnError = true
    }
}

kotlin {
    compilerOptions { jvmTarget.set(JvmTarget.JVM_17) }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2025.06.01")
    implementation(composeBom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.animation:animation")
    implementation("androidx.compose.material:material-icons-extended:1.7.8")
    implementation("androidx.tv:tv-material:1.0.0")
    implementation("androidx.activity:activity-compose:1.10.1")
    implementation("androidx.core:core-ktx:1.16.0")

    val media3 = "1.9.0"
    implementation("androidx.media3:media3-exoplayer:$media3")
    implementation("androidx.media3:media3-exoplayer-hls:$media3")
    implementation("androidx.media3:media3-datasource-okhttp:$media3")
    implementation("androidx.media3:media3-ui:$media3")
    // Software decoding for Dolby Digital, DTS and TrueHD audio when the TV or receiver cannot take it.
    implementation("org.jellyfin.media3:media3-ffmpeg-decoder:$media3+1")

    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("io.coil-kt.coil3:coil-compose:3.2.0")
    implementation("io.coil-kt.coil3:coil-network-okhttp:3.2.0")
    implementation("com.google.zxing:core:3.5.3")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
}
