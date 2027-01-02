# KnowFlow Android 联调（旧版）

此客户端通过 WebView 加载旧服务的 `/mobile`，使用 `/api/sync/*` 同步。以下步骤仅用于维护旧客户端，不是[新内核](../runtime/README.md)的开发前置条件。

## 本地联调步骤

1. 在电脑端开启局域网协同启动 KnowFlow 服务端：

   ```powershell
   # Windows PowerShell
   $env:KNOWFLOW_LAN="1"
   node server.mjs
   ```

   ```bash
   # macOS / Linux
   KNOWFLOW_LAN=1 node server.mjs
   ```

   终端会打印本机局域网地址，例如 `http://192.168.1.8:8787/mobile`。

2. 在 Android Studio 打开 `android/` 目录，连接 Android 真机（如 OPPO 手机）或 AVD 模拟器，点击 **Run** 安装 APK。
   - 模拟器默认连接 `http://10.0.2.2:8787/mobile`（自动指向宿主机）。
   - 真机请确保与电脑在同一 Wi-Fi，在 App「协同」页填入电脑局域网地址与桌面端生成的 6 位配对码即可完成绑定。

## 原生硬件与权限能力

- **相机 / 板书拍摄**：通过 `FileProvider` 调起系统相机或相册完成课堂现场采集。
- **麦克风与语音输入**：
  - `AndroidManifest.xml` 声明 `RECORD_AUDIO` 与 Android 11+ `<queries>`（`RECOGNIZE_SPEECH`）。
  - `WebChromeClient.onPermissionRequest` 仅对当前已配置的 KnowFlow 服务端同源地址自动授出音频/视频权限，拦截非同源请求。
  - 提供 `KnowFlowAndroid.hasNativeVoice()` / `KnowFlowAndroid.startVoiceInput(lang)` 原生语音识别桥接，识别完成后通过 `knowflow:native-voice` 自定义事件回传 WebView，兼容未预装 Google Speech Services 的国产 Android 机型。

