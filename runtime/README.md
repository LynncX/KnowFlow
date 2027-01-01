# 学习运行时 · 第一阶段

设计背景见[架构与数据流](../docs/ARCHITECTURE.md)。本页只描述已实现的接口。

Node 24 原生 ESM + node:sqlite，无需安装依赖。独立进程内库，不启动 HTTP 或模型，不读旧库。
从仓库根运行：

```sh
node --test runtime/test/*.test.mjs
tsc --noEmit --strict --module nodenext runtime/index.d.mts
```

第二条仅检查接口声明，需要已有 TypeScript。真实使用示例见 [契约测试](test/runtime.test.mjs)，公开协议见 [index.d.mts](index.d.mts)，并行开发见 [任务包](WORK.md)。

## 写入边界

- 每个 learner 一个独立文件，传 path 才持久化。仅可信进程调用，learner 检查是防误开，不是认证。将来由服务端选择文件和 actor，不能让模型或客户端直接指定路径或冒充用户。
- 输入为普通 JSON。每次逻辑操作生成一次 Meta（key 用 UUID，occurred 是设备 UTC 毫秒），网络重发必须保留完整命令。command 在 BEGIN IMMEDIATE 内同时写状态、事件、回执；同 key 异内容报 KEY_REUSED。事务内只做同步本地计算，不调用模型或网络。
- 当前树按添加顺序排列，parent 用稳定 ID；版本号从 1 开始，只对正文生效。read({id}) 取当前，read({id,version}) 固定。revise 是完整正文替换，STALE_VERSION 时须重新读取、比较后发新命令。源文件保真、结构版本、拆分合并尚未实现。
- 知识边用稳定节点 ID，方向如 block → defines → concept、推导 → derives_from → 定义。evidence 是本库对象 ID；要证明某一版的事实优先用固定锚点。关系仅表示已记录的关联，不保证新版本仍然成立。
- ask 一次写入问题、原始选区、固定视图与事件。visible 是有序的可见节点版本，不代表阅读；selection 是 body.text 的 UTF-16 半开区间，保持原文不做归一化。restore 恢复当时文字及选择，不含像素布局。模糊匹配另存候选，不覆盖原始选择。

## 事件与读取

| type (schema_version=1) | targets | payload |
|---|---|---|
| node.created / node.revised | 新版本 | {} |
| relation.added | 两个端点 | Edge |
| question.asked | 被问版本、锚点 | {question}，snapshot 必填 |

- seq 是本库提交顺序，不是用户操作时间。events({after,target,limit}) 的 after 是排他的 seq，默认 100，最多 500；target 只筛直接目标。事件和引用需可回溯，不靠摘要重放原文。
- advance() 手动消费一批事件，返回已扫描数；循环到 0 即追平当下事件。exposures 是最终一致的提问现场可见记录，不是所有浏览行为。投影写入与游标一起提交。外部动作以后需独立持久任务与幂等键，不能在投影回调中执行。
- 本阶段没有自动遗忘、在线迁移、跨设备合并或生产隐私清理。测试用临时库，不把实际学习记录导入实验库。

## 模块装配

核心拥有对象身份、事务、事件信封和数据库初始化。各模块工厂只接收注入的 store、append 或读接口，不直接打开文件、引用其他模块的表实现或修改核心表。基础表见 [001.sql](core/001.sql)。每个模块有独立 schema.sql 初始扩展槽，空文件跳过，首次非空时随建库事务执行并锁定摘要。仅加本模块前缀表、索引，禁止事务控制。已发布扩展的后续升级需由集成者新增迁移，不能直接覆盖。开发测试每次用新库。
