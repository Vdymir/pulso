plugins {
    kotlin("jvm") version "2.2.21"
    `maven-publish`
}
group = "dev.pulso"
version = "0.11.0"
repositories { mavenCentral() }
dependencies {
    compileOnly("org.json:json:20261213")
    testImplementation("org.json:json:20261213")
    testImplementation(kotlin("test"))
}
kotlin { jvmToolchain(17) }
publishing { publications { create<MavenPublication>("sdk") { from(components["java"]) } } }
