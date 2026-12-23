# 构建并安装 Android 版 opi

适用于运行 Android 8.0 或更高版本的 ARM64 手机。

## 安装工具

按电脑系统选择一组命令。Bun 需要 1.4.0 或更高版本。

### Linux（以 Arch Linux 为例）

```bash
sudo pacman -S --needed git bun jdk-openjdk gradle cmake ninja android-tools android-udev
yay -S --needed android-sdk-cmdline-tools-latest android-platform android-sdk-build-tools android-ndk
```

### macOS（Homebrew）

```bash
brew install git bun gradle cmake ninja
brew install --cask android-cli android-platform-tools android-ndk
```

### Windows（PowerShell）

```powershell
winget install Git.Git Oven-sh.Bun Microsoft.OpenJDK.25 Kitware.CMake Ninja-build.Ninja Google.AndroidCLI Google.PlatformTools
```

安装后重新打开 PowerShell。

## 准备项目

```sh
git clone https://github.com/Orion-zhen/o-pi.git
cd o-pi
```

后续命令都在仓库根目录执行。构建时优先使用系统工具。只需将缺少的工具安装到 `.android/`，Git 已忽略该目录。

- **所有系统**：下载 [nodejs-mobile](https://github.com/digidem/nodejs-mobile/releases/latest) 的 `nodejs-mobile-android-<版本>.zip`，不要选 `lite`。解压到 `.android/nodejs-mobile/`，确保该目录下直接包含 `bin/` 和 `include/`。
- **Windows**：仅当 `PATH` 中找不到 `gradle` 时，下载 [Gradle](https://gradle.org/releases/) 最新正式版的 `gradle-<版本>-bin.zip`。将解压出的 `gradle-<版本>` 目录改名为 `gradle`，放到 `.android/` 下。

已设置 `NODEJS_MOBILE_DIR` 时，构建只检查指定目录。未设置时，依次查找 `~/.local/share/nodejs-mobile-android/` 和仓库下的 `.android/nodejs-mobile/`。使用 SDK 以外的 NDK 时，可用 `ANDROID_NDK_HOME` 指定安装目录。

macOS 和 Windows 如果尚未配置 Android SDK，运行对应命令：

**macOS**:

```sh
android --sdk=.android/sdk sdk install platforms/android-37.2 build-tools/37.0.0
```

**Windows**:

```powershell
android --sdk=.android/sdk sdk install platforms/android-37.2 build-tools/37.0.0 ndk/30.0.16248370
```

## 构建 APK

```sh
bun install --no-save
bun run build:android
```

生成的 APK 位于 `dist/android/opi.apk`。

## 用 adb 安装到手机

1. 在手机的「开发者选项」中开启「USB 调试」，用 USB 数据线连接电脑。
2. 在电脑上运行 `adb devices`，在手机上允许这台电脑调试。
3. 再次运行 `adb devices`。设备状态显示 `device` 后，在电脑上安装或更新：

```sh
adb install -r dist/android/opi.apk
```

看到 `Success` 后，在手机上打开 opi。
