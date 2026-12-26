plugins {
    id("com.android.application") version "9.5.3"
    id("org.jetbrains.kotlin.plugin.compose") version "2.5.0"
}
android {
    namespace = "dev.pulso.demo"
    compileSdk = 36
    defaultConfig {
        applicationId = "dev.pulso.demo"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "1.0.0"
    }
    // BuildConfig carries the version and build number that R8 mappings are matched by.
    buildFeatures {
        compose = true
        buildConfig = true
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}
dependencies {
    implementation("dev.pulso:pulso-kotlin:0.11.0")
    // Optional ready-to-use survey UI; apps that draw their own surveys only need pulso-kotlin.
    implementation("dev.pulso:pulso-compose:0.11.0")
    implementation("androidx.activity:activity-compose:1.13.1")
    implementation("androidx.compose.material3:material3:1.4.0")
}
