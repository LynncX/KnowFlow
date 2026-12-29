# KnowFlow Android 移动端（Kotlin）

本目录为第二十届全国大学生软件创新大赛 Android 移动端工程，采用 **Kotlin 原生容器（WebView + Camera FileProvider + NetworkCallback）+ 离线优先移动学习界面（`/mobile`）+ 局域网/端云增量同步协议（`/api/sync/*`）** 架构。

## 核心能力

1. **端云安全配对**：桌面端生成 5 分钟有效的 6 位一次性配对码，Android 端换取 Bearer Token（服务端仅存 SHA-256 哈希）。
2. **离线通勤刷复习**：联网拉取离线包后，断网仍可刷 FSRS 复习卡；`ConnectivityManager.NetworkCallback` 在恢复网络时自动触发离线队列幂等回传。
3. **课堂现场拍板书**：通过原生 `onShowFileChooser` + `FileProvider` 调用手机相机拍摄黑板/PPT 并压缩上传，自动进入桌面端 SQLite FTS5 知识库检索。
4. **多设备进度接续（Handoff）**：PC 阅读翻页自动上报断点，手机端一键接续到同一 PDF 页或 Markdown 章节。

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
