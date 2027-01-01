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
