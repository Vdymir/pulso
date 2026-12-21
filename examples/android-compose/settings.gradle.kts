pluginManagement { repositories { google(); mavenCentral(); gradlePluginPortal() } }
dependencyResolutionManagement { repositories { google(); mavenCentral() } }
rootProject.name = "PulsoDemo"
includeBuild("../../sdks/kotlin")
includeBuild("../../sdks/kotlin-compose")
