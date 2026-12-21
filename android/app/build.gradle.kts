import java.util.Properties

plugins {
  id("com.android.application")
  id("org.jetbrains.kotlin.android")
}

val requestedVersionName = (project.findProperty("versionName") as String?)
  ?.takeIf { it.isNotBlank() } ?: "0.2.0"
val requestedVersionCode = (project.findProperty("versionCode") as String?)
  ?.toIntOrNull() ?: 1

val keystoreProps = Properties().apply {
  val propsFile = rootProject.file("keystore.properties")
  if (propsFile.isFile) {
    propsFile.inputStream().use { load(it) }
  }
}

fun signingProp(propKey: String, envKey: String): String? {
  return (keystoreProps.getProperty(propKey) ?: System.getenv(envKey))?.takeIf { it.isNotBlank() }
}

val releaseStorePath = signingProp("storeFile", "ANDROID_KEYSTORE_PATH")
val releaseStorePassword = signingProp("storePassword", "ANDROID_KEYSTORE_PASSWORD")
val releaseKeyAlias = signingProp("keyAlias", "ANDROID_KEY_ALIAS")
val releaseKeyPassword = signingProp("keyPassword", "ANDROID_KEY_PASSWORD")
val releaseStoreExists = releaseStorePath != null && file(releaseStorePath).isFile
val hasReleaseSigning =
  releaseStoreExists &&
    releaseStorePassword != null &&
    releaseKeyAlias != null &&
    releaseKeyPassword != null
val requireReleaseSigning =
  project.findProperty("requireSigning")?.toString()?.equals("true", ignoreCase = true) == true
val signingSource = when {
  keystoreProps.isNotEmpty() -> "keystore.properties"
  releaseStorePath != null ||
    releaseStorePassword != null ||
    releaseKeyAlias != null ||
    releaseKeyPassword != null -> "env"
  else -> "none"
}
val isReleaseRequested =
  requireReleaseSigning ||
    gradle.startParameter.taskNames.any { it.contains("Release", ignoreCase = true) }

if (isReleaseRequested) {
  if (hasReleaseSigning) {
    logger.lifecycle("Android release signing: ENABLED (source=$signingSource, alias=$releaseKeyAlias)")
  } else {
    val storeState = when {
      releaseStorePath == null -> "not-set"
      releaseStoreExists -> "found"
      else -> "not-found"
    }
    logger.lifecycle(
      "Android release signing: UNSIGNED (" +
        "storeFile=$storeState, " +
        "alias=${if (releaseKeyAlias != null) "set" else "missing"}, " +
        "storePassword=${if (releaseStorePassword != null) "set" else "missing"}, " +
        "keyPassword=${if (releaseKeyPassword != null) "set" else "missing"})",
    )
  }
  if (requireReleaseSigning && !hasReleaseSigning) {
    throw GradleException(
      "Signed release build required (-PrequireSigning=true), but release signing configuration is incomplete.",
    )
  }
}

android {
  namespace = "dev.inkshine.app"
  compileSdk = 35
  buildToolsVersion = "35.0.0"

  defaultConfig {
    applicationId = "dev.inkshine.app"
    minSdk = 26
    targetSdk = 35
    versionCode = requestedVersionCode
    versionName = requestedVersionName
  }

  signingConfigs {
    if (hasReleaseSigning) {
      create("release") {
        storeFile = file(releaseStorePath!!)
        storePassword = releaseStorePassword
        keyAlias = releaseKeyAlias
        keyPassword = releaseKeyPassword
      }
    }
  }

  buildTypes {
    release {
      isMinifyEnabled = false
      proguardFiles(
        getDefaultProguardFile("proguard-android-optimize.txt"),
        "proguard-rules.pro",
      )
      if (hasReleaseSigning) {
        signingConfig = signingConfigs.getByName("release")
      }
    }
    debug {
      applicationIdSuffix = ".debug"
      versionNameSuffix = "-debug"
    }
  }

  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }

  kotlinOptions {
    jvmTarget = "17"
  }

  dependenciesInfo {
    includeInApk = false
    includeInBundle = false
  }

  packaging {
    resources {
      excludes += setOf(
        "META-INF/versions/*/OSGI-INF/MANIFEST.MF",
        "META-INF/LICENSE*",
        "META-INF/NOTICE*",
      )
    }
  }

  testOptions {
    unitTests.isReturnDefaultValues = true
  }
}

dependencies {
  implementation("androidx.core:core-ktx:1.15.0")
  implementation("androidx.appcompat:appcompat:1.7.0")
  implementation("androidx.activity:activity-ktx:1.9.3")
  implementation("androidx.biometric:biometric:1.1.0")
  implementation("androidx.webkit:webkit:1.12.1")
  implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
  implementation("com.github.mwiede:jsch:2.28.9")
  implementation("org.bouncycastle:bcprov-jdk18on:1.87")

  testImplementation("junit:junit:4.13.2")
  testImplementation("org.json:json:20240303")
}
