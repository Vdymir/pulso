import org.jetbrains.kotlin.gradle.dsl.KotlinVersion

// Optional ready-to-use survey UI for Jetpack Compose. The core SDK (sdks/kotlin) stays a plain JVM
// library without Android or Compose, so apps that draw their own surveys don't pull Compose in.
plugins {
    id("com.android.library") version "9.5.3"
    id("org.jetbrains.kotlin.plugin.compose") version "2.5.0"
    `maven-publish`
}
group = "dev.pulso"
version = "0.10.0"
android {
    namespace = "dev.pulso.compose"
    compileSdk = 36
    defaultConfig { minSdk = 26 }
    buildFeatures { compose = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    publishing { singleVariant("release") }
}
kotlin {
    // Apps read metadata at most one Kotlin minor version newer than their own, so keep it at the
    // core SDK's Kotlin 2.2 even though AGP compiles with a newer Kotlin.
    compilerOptions {
        languageVersion = KotlinVersion.KOTLIN_2_2
        apiVersion = KotlinVersion.KOTLIN_2_2
    }
}
dependencies {
    api("dev.pulso:pulso-kotlin:0.10.0")
    implementation("androidx.compose.material3:material3:1.3.2")
    testImplementation("org.json:json:20261213")
    testImplementation("org.jetbrains.kotlin:kotlin-test-junit:2.2.21")
}
publishing {
    publications { create<MavenPublication>("compose") { afterEvaluate { from(components["release"]) } } }
}
