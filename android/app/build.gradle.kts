import com.android.repository.Revision
import java.util.Properties

plugins {
    id("com.android.application")
}

abstract class BuildEngine : Exec() {
    @get:OutputDirectory abstract val assets: DirectoryProperty
}

val sdk = androidComponents.sdkComponents.sdkDirectory.get().asFile
val abi = "arm64-v8a"
val nodeDirs = System.getenv("NODEJS_MOBILE_DIR")?.let { listOf(rootDir.parentFile.resolve(it)) } ?: listOfNotNull(
    System.getenv("HOME")?.let { File(it, ".local/share/nodejs-mobile-android") },
    rootDir.parentFile.resolve(".android/nodejs-mobile"),
)
val nodeDir = nodeDirs.firstOrNull { it.resolve("bin/$abi/libnode.so").isFile && it.resolve("include/node/node.h").isFile }
    ?: error("未在 ${nodeDirs.joinToString()} 找到 nodejs-mobile Android 完整版，请检查 NODEJS_MOBILE_DIR。")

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
    val ndk = System.getenv("ANDROID_NDK_HOME")
    if (ndk == null) {
        ndkVersion = latestInstalled("ndk").toString()
    } else {
        ndkPath = ndk
        val properties = Properties()
        file("$ndk/source.properties").inputStream().use(properties::load)
        ndkVersion = properties.getProperty("Pkg.Revision")
    }

    sourceSets["main"].jniLibs.srcDir(nodeDir.resolve("bin"))
    defaultConfig {
        minSdk = 26
        targetSdk = platform.major
        ndk { abiFilters += abi }
        externalNativeBuild.cmake.arguments += listOf(
            "-DANDROID_STL=c++_shared",
            "-DNODEJS_MOBILE_DIR=${nodeDir.invariantSeparatorsPath}",
        )
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    externalNativeBuild.cmake {
        path = file("src/main/cpp/CMakeLists.txt")
        version = providers.exec { commandLine("cmake", "--version") }
            .standardOutput.asText.get().lineSequence().first().substringAfterLast(' ')
    }

    for (name in listOf("debug", "release")) {
        sourceSets[name].kotlin.directories += "src/phone/kotlin"
    }
    for (name in listOf("workspace", "conversation")) {
        buildTypes.create(name) {
            initWith(buildTypes.getByName("debug"))
            applicationIdSuffix = ".$name"
        }
        sourceSets[name].kotlin.directories += "src/isolated/kotlin"
    }
    testBuildType = providers.gradleProperty("testBuildType").orElse("workspace").get()
}

val bundle = tasks.register<BuildEngine>("buildAndroidAssets") {
    workingDir(rootDir.parentFile)
    outputs.upToDateWhen { false }
    doFirst { commandLine("bun", "scripts/build/android-engine.mjs", assets.get().asFile, "--gui") }
}

androidComponents.onVariants { variant ->
    checkNotNull(variant.sources.assets).addGeneratedSourceDirectory(bundle, BuildEngine::assets)
}

dependencies {
    implementation("androidx.activity:activity:latest.release")
    implementation("androidx.webkit:webkit:latest.release")
    androidTestImplementation("androidx.test:runner:latest.release")
    androidTestImplementation("androidx.test.ext:junit:latest.release")
}
