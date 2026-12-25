# 知序 · KnowFlow

单机学习原型：导入资料 → 按背景和目标生成带出处的学习路径 → 定位到指定页或时间段 → 提问、做题和看解析。

## 前端交互 Demo

这是一个个人学习助理的交互原型。首页是使用真实资料、模型和本地学习记录的学习空间。`/demo` 保留离线演示，`/classic` 保留旧界面。演示数据不进入真实学习记录。

直接用浏览器打开 [public/demo.html](public/demo.html)，或运行 `node server.mjs` 访问 <http://127.0.0.1:8787/demo>。无需密钥或安装依赖。

- 在「学习路径」选择时间和专题，进入片段后点击「解释当前帧」。在「AI 伴学」点击提问出处，可跳回原页或原时间点。
- 点击「出一道题」或「智能复习」：答错会进入重练队列，答对后按掌握度安排 3 天或 7 天后的复习。
- 导入只读取文件名，课件、视频、问答、图表和学习状态使用模拟数据。搜索支持预设别名和提问记录。进度保存在浏览器本地，可在「学习设置」重置。

扫描教材能力单独评估，见[扫描 PDF 基准与复跑方法](docs/scan-benchmark.md)。

已有本地 OCR TSV 时，可用[证据索引 CLI](docs/evidence-index.md)跨页检索、裁出原图并按页替换识别结果；不需要密钥。

## 原型启动（接入真实资料与模型）

使用已有的 Node.js 22+、Poppler（`pdfinfo`、`pdftotext`、`pdftohtml`、`pdftoppm`）和 FFmpeg（`ffprobe`、`ffmpeg`）；不需要安装 npm 依赖。进入项目目录，在 zsh 中执行：

```zsh
read -rs 'DEEPSEEK_API_KEY?DeepSeek API Key: '; echo
export DEEPSEEK_API_KEY
node server.mjs
unset DEEPSEEK_API_KEY
```

打开 <http://127.0.0.1:8787/>。如端口占用，可用 `PORT=8788 node server.mjs`。仅监听本机，不应直接对外部署。未配置模型时仍可导入和预览。推荐使用环境变量注入，不要把密钥写进源码或命令历史。

### 自定义模型

直接运行 `node server.mjs`，在 **/classic → 模型设置** 中选择协议，填写 Base URL、模型 ID 和 API Key。设置仅在本页生效，不写入浏览器存储；切换协议或修改地址会清空密钥。无需认证的本地服务可留空密钥。

| 协议 | Base URL 示例 | 自动追加 | 认证 |
| --- | --- | --- | --- |
| OpenAI 兼容 | https://api.openai.com/v1 或 http://127.0.0.1:8000/v1 | /chat/completions | Bearer |
| Anthropic 兼容 | https://api.anthropic.com/v1 | /messages | x-api-key |

可填完整接口地址，或带网关前缀和版本号的地址。不支持 URL 内嵌凭据、查询参数、重定向。仅向可信地址发送资料和密钥，远端请使用 HTTPS。服务须支持非流式 JSON 文本回答；涉及抽帧、扫描件、当前页问答或测验时还需支持图像输入。

如需设置服务端默认值，参照 [.env.example](.env.example) 在本地 .env 填写 AI_PROTOCOL（openai 或 anthropic）、AI_BASE_URL、AI_MODEL、AI_API_KEY，运行 `node --env-file=.env server.mjs`。自定义配置优先于 DEEPSEEK_API_KEY，且不会复用它。网页自定义设置也不会继承服务端密钥。

### 多服务切换

在本地创建 `.knowflow/providers.json`（Git 已忽略），限制为仅本人可读，重启服务后在 **/classic → 模型设置 → 连接方式** 选择预设。示例：

```json
{
  "local": { "protocol": "openai", "baseUrl": "http://127.0.0.1:8000/v1", "model": "local-model" },
  "gateway": { "protocol": "anthropic", "baseUrl": "https://gateway.example/v1", "model": "model-id", "apiKey": "replace-me" }
}
```

预设列表只返回名称和模型 ID。浏览器按名称选择，服务端使用对应的固定地址和密钥。切换预设不修改默认配置。

## 使用学习空间

- 导入本地教材或多选同系列视频，最多同时选 120 份，单文件上限 4 GiB，PDF 最多 5000 页。推荐 H.264 + AAC 的 MP4。视频可以配合同名 UTF-8 SRT/VTT 使用。没有字幕时，画面证据不能代替语音转写。
- 扫描教材还需要 Tesseract 和 `chi_sim`、`eng` 语言数据。用 `tesseract --list-langs` 检查，可用 `TESSERACT` 指定可执行文件。导入后先检查目录、抽查正文，再观察索引进度。部分索引阶段可能遗漏相关页。
- 选择资料，分别填写已有基础和学习目标，例如“会列闭环特征方程，但不会画根轨迹”“找出附加开环零点对稳定性的影响，先看直观解释再做题”。生成学习路径后点开推荐，核对原页或播放位置。
- 在阅读器内针对当前页或暂停位置提问、生成测验、提交答案。刷新后可查看历史。资料、索引和学习记录保存在本机 `.knowflow/` 下，注意其中的学习记录可能包含原文；删除资料不等于清除全部历史和缓存。
- 请求 AI 时，相关资料片段、画面、个人背景和学习历史可能发送给所选服务。使用可信的模型服务；如选择纯文本模式，请确认当前页已识别或视频有可用文字证据。预设可在首页模型连接中切换。

## 验证

```sh
node --test
```

测试使用临时目录，实际生成 PDF/视频样本并运行媒体处理，默认模拟 DeepSeek 输出。设置 `KNOWFLOW_LIVE_TEST=1` 和密钥可重跑真实 API 联调（会计费）。

API 对接参考 [DeepSeek JSON 输出](https://api-docs.deepseek.com/guides/json_mode/) 和 [图像输入](https://api-docs.deepseek.com/guides/vision/) 文档。
