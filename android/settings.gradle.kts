pluginManagement {
    plugins {
        id("com.android.application") version "latest.release"
    }
    repositories {
        google {
            content { excludeVersionByRegex("com\\.android\\.application", ".*", ".*-.*") }
        }
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositories {
        google {
            content { excludeVersionByRegex("androidx\\.test.*", ".*", ".*-.*") }
        }
        mavenCentral()
    }
}

rootProject.name = "opi"
include(":app")
