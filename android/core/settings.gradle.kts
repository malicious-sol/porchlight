// The parsing and matching code shared with the app, built on its own so its tests run on any
// computer with a JDK (no Android SDK): ./gradlew -p core test
pluginManagement {
    repositories {
        gradlePluginPortal()
        mavenCentral()
    }
}
dependencyResolutionManagement {
    repositories {
        mavenCentral()
    }
}
rootProject.name = "porchlight-core"
