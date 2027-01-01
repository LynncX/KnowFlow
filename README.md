# 知序 · KnowFlow

**KnowFlow——基于情境感知与长期记忆的自适应学习智能体**

**Know** 既指知识，也指智能体对学习者和学习现场的了解。**Flow** 是我们希望保护的心流。系统从日常学习中积累记忆，主动关联已有材料、整理学习成果、调整交互方式，让学习者把注意力留给理解、推理和判断。

- 初次参与：[项目立意](docs/VISION.md) → [体验场景与原型反馈](docs/EXPERIENCE.md) → [架构与数据流](docs/ARCHITECTURE.md)
- 开始开发：[运行时契约与测试命令](runtime/README.md) · [本轮分工与验收](runtime/WORK.md)

## 从这里开始开发

当前工作集中在 [runtime/](runtime/)。先从最新的 main 创建自己的分支，按[任务包](runtime/WORK.md)确认负责的目录。用 Node.js 24 在仓库根目录运行：

```sh
node --test runtime/*/*.test.mjs
```

测试使用临时数据库，不需要安装依赖、配置模型或启动旧应用。

<details>
<summary>仅在维护旧应用时需要</summary>

根目录的 server.mjs、[旧后端模块](legacy/) 和 [Android 客户端](android/README.md) 尚未接入新内核。运行 `node server.mjs`，打开 [本地应用](http://127.0.0.1:8787/)。资料处理依赖 Poppler 和 FFmpeg，模型配置见 [.env.example](.env.example)。

</details>
