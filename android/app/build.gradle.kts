import com.android.repository.Revision

plugins {
    id("com.android.application")
}

abstract class BuildEngine : Exec() {
    @get:OutputDirectory abstract val assets: DirectoryProperty
}

val sdk = androidComponents.sdkComponents.sdkDirectory.get().asFile

fun latestInstalled(component: String): Revision = sdk.resolve(component).listFiles().orEmpty()
    .filter { it.isDirectory }
    .map { it.name.removePrefix("android-") }
    .filter { it.matches(Regex("""\d+(\.\d+)*""")) }
    .maxOfOrNull { Revision.parseRevision(it) }
    ?: error("未在 $sdk/$component 找到已安装的版本")

android {
    namespace = "dev.opi.android"
    val platform = latestInstalled("platforms")
    compileSdk {
        version = release(platform.major) {
            if (platform.minor > 0) minorApiLevel = platform.minor
        }
    }
    buildToolsVersion = latestInstalled("build-tools").toString()
    ndkVersion = latestInstalled("ndk").toString()

    defaultConfig {
        minSdk = 26
        targetSdk = platform.major
        ndk { abiFilters += "arm64-v8a" }
        externalNativeBuild.cmake.arguments += "-DANDROID_STL=c++_shared"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    externalNativeBuild.cmake {
        path = file("src/main/cpp/CMakeLists.txt")
        version = providers.exec { commandLine("cmake", "--version") }
            .standardOutput.asText.get().lineSequence().first().substringAfterLast(' ')
    }

    buildTypes {
        for (name in listOf("probe", "workspace", "conversation")) {
            create(name) {
                initWith(getByName("debug"))
                applicationIdSuffix = ".$name"
            }
        }
    }
    testBuildType = providers.gradleProperty("testBuildType").orElse("probe").get()
}

androidComponents.onVariants { variant ->
    if (variant.buildType == "probe") return@onVariants
    val bundle = tasks.register<BuildEngine>("build${variant.name.replaceFirstChar(Char::uppercase)}Engine") {
        workingDir(rootDir.parentFile)
        outputs.upToDateWhen { false }
        doFirst { commandLine("bun", "run", "build:android-engine", assets.get().asFile, "--gui") }
    }
    variant.sources.assets?.addGeneratedSourceDirectory(bundle, BuildEngine::assets)
}

dependencies {
    implementation("androidx.activity:activity:latest.release")
    implementation("androidx.webkit:webkit:latest.release")
    androidTestImplementation("androidx.test:runner:latest.release")
    androidTestImplementation("androidx.test.ext:junit:latest.release")
}
