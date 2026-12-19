plugins {
    kotlin("multiplatform") version "2.2.21"
    `maven-publish`
}
group = "dev.pulso"
version = "0.1.0"
repositories { mavenCentral() }
kotlin {
    jvm()
    iosArm64()
    iosSimulatorArm64()
    sourceSets {
        commonMain.dependencies { api("org.jetbrains.kotlinx:kotlinx-serialization-json:1.13.0") }
        jvmTest.dependencies { implementation(kotlin("test")) }
    }
}
