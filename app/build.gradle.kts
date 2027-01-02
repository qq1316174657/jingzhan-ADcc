import java.io.File

plugins {
    id("com.android.application")
}

val detectedSdkRoot: File? = listOfNotNull(
    System.getenv("ANDROID_HOME"),
    System.getenv("ANDROID_SDK_ROOT"),
    "/usr/local/lib/android/sdk",
    "/opt/android-sdk"
).map(::File).firstOrNull { it.isDirectory }

val detectedCompileSdk: Int = System.getenv("ANDROID_COMPILE_SDK")?.toIntOrNull() ?: run {
    val platDir = detectedSdkRoot?.resolve("platforms")
    if (platDir?.resolve("android-34")?.isDirectory == true) 34
    else platDir?.listFiles()
        ?.mapNotNull { Regex("^android-(\\d+)$").matchEntire(it.name)?.groupValues?.get(1)?.toIntOrNull() }
        ?.filter { it >= 34 }?.minOrNull() ?: 34
}

val detectedBuildTools: String? = System.getenv("ANDROID_BUILD_TOOLS") ?: run {
    val btDir = detectedSdkRoot?.resolve("build-tools")
    if (btDir?.resolve("34.0.0")?.isDirectory == true) "34.0.0"
    else btDir?.listFiles()?.filter { it.isDirectory }?.map { it.name }?.sortedDescending()?.firstOrNull()
}

android {
    namespace = "com.adcc.relaypreview"
    compileSdk = detectedCompileSdk
    if (detectedBuildTools != null) buildToolsVersion = detectedBuildTools

    defaultConfig {
        applicationId = "com.adcc.relaypreview"
        minSdk = 24
        targetSdk = 34
        versionCode = 4202
        versionName = "4.2.2"

        ndk {
            val envAbis = System.getenv("RUST_ABIS")?.trim()
            val abisList = if (!envAbis.isNullOrEmpty()) {
                envAbis.split(Regex("\\s+")).filter { it.isNotEmpty() }
            } else {
                val jniDir = file("../native-patch/jniLibs")
                val present = jniDir.listFiles()
                    ?.filter { it.isDirectory && File(it, "libmirror_core.so").isFile }
                    ?.map { it.name }?.sorted().orEmpty()
                if (present.isNotEmpty()) present else listOf("arm64-v8a")
            }
            abiFilters.addAll(abisList)
        }
    }

    sourceSets {
        getByName("main") {
            manifest.srcFile("src/main/AndroidManifest.xml")
            java.srcDirs("src/main/java", "../native-patch/src")
            res.srcDirs("src/main/res", "../native-patch/res")
            jniLibs.srcDirs("../native-patch/jniLibs")
            assets.srcDirs("src/main/assets")
        }
    }

    signingConfigs {
        create("release") {
            val envKsPath = System.getenv("KEYSTORE_PATH")?.takeIf { it.isNotBlank() }
            val ksFile = if (envKsPath != null) {
                val direct = java.io.File(envKsPath)
                when {
                    direct.isAbsolute -> direct
                    file(envKsPath).exists() -> file(envKsPath)
                    else -> rootProject.file(envKsPath)
                }
            } else {
                rootProject.file("signing/release.keystore")
            }
            if (ksFile.exists()) {
                storeFile = ksFile
                storePassword = System.getenv("KEYSTORE_PASS") ?: ""
                keyAlias = System.getenv("KEY_ALIAS") ?: ""
                keyPassword = System.getenv("KEY_PASS") ?: ""
                enableV1Signing = false
                enableV2Signing = true
                enableV3Signing = true
            }
        }
    }

    buildTypes {
        getByName("debug") {
            isMinifyEnabled = false
        }
        getByName("release") {
            isMinifyEnabled = false
            isShrinkResources = false
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            val relSign = signingConfigs.getByName("release")
            val releaseTaskRequested = gradle.startParameter.taskNames.any { it.contains("Release", ignoreCase = true) }
            if (relSign.storeFile != null && relSign.storeFile!!.exists()) {
                signingConfig = relSign
            } else if (releaseTaskRequested) {
                throw org.gradle.api.GradleException(
                    "Release build requires an existing keystore (KEYSTORE_PATH=${System.getenv("KEYSTORE_PATH") ?: "<unset>"})."
                )
            }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }

    packaging {
        jniLibs {
            useLegacyPackaging = true
        }
        resources {
            excludes += setOf("/META-INF/{AL2.0,LGPL2.1}", "META-INF/DEPENDENCIES")
        }
    }

    lint {
        abortOnError = false
        checkReleaseBuilds = false
    }
}

val syncWebAsset by tasks.registering(Copy::class) {
    from(rootProject.file("design-final.html"))
    into(file("src/main/assets"))
}

tasks.named("preBuild") {
    dependsOn(syncWebAsset)
}

dependencies {
    // Lean modern AndroidX engines only (0 Compose, 0 Kotlin stdlib, 0 Material Icons bloat)
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.browser:browser:1.8.0")
    implementation("androidx.work:work-runtime:2.9.1")
}
