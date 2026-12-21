pluginManagement { repositories { google(); mavenCentral(); gradlePluginPortal() } }
dependencyResolutionManagement { repositories { google(); mavenCentral() } }
rootProject.name = "pulso-compose"
// Builds against the SDK in this repository, like the Android sample.
includeBuild("../kotlin")
