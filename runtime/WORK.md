# 并行任务包

开工前先看[目标体验](../docs/EXPERIENCE.md)和[共同验收场景](../docs/ARCHITECTURE.md#本轮如何合并)。每个任务独立提交，PR 附测试结果及仍需集成的事项。

从同一份包含 runtime 的基线建独立分支或 worktree。每人读 [README](README.md)、[接口](index.d.mts) 和测试。只写分配目录，新增独立入口 next.mjs、类型 next.d.mts 和目录内 *.test.mjs。先导出工厂，不改主入口；测试可以注入 openStore、journal 和 content。所有模块需可离线测试，无安装、无外部模型依赖。

## CodeBuddy — content/

工厂 createResolver({read,children})。resolveSelection(selection) 返回 {raw, candidates:[{selection,reason}]}。基于原文边界和传入或本地词表支持“准 BO”→“标准 BO”；禁止自动改变原锚点。relocate(selection,toVersion) 返回 {status:'exact'|'ambiguous'|'missing',candidates}。同一 Block 新版插入前缀可重定位，重复短语需上下文消歧，无把握返回多候选。测试中文、代理对、重复词、删除、旧版本仍能恢复。暂不接 PDF 解析。

## Collaborator A — perception/

工厂 createActivity({store,append,project,read})。record(meta,{type,target,workspace,payload}) 支持 branch.opened、hint.requested、attempt.submitted，target 是固定 Ref。校验各自 payload，定义并交付样例。用独立游标实现 advance(limit) 与 evidence(id)，区分接触、提示、独立作答；不输出掌握率。表前缀 act_。测试乱序设备时间、重复上传、失败恢复、相同目标跨版本。不要修改现有 ask。

## Collaborator B — knowledge/

工厂 createRetrieval({store,project,read,links})。advance(limit) 消费 node.created/revised 建索引，search({query,limit}) 返回 [{ref,excerpt,reason}]，ref 为固定 Ref。优先实现中文短词与 BO 精确检索、沿一跳知识边补充关联内容，区分命中与关联，去重、稳定排序。表前缀 search_。测试旧词被改掉、重复投影、空检索、标点及查询特殊字符。暂不接向量服务。

## 集成者

负责 core/、index.*、test/ 与服务边界。按各分支交付的工厂装配；新增跨模块用例：模糊选择 → 检索过去定义 → 打开支线 → 独立作答 → 修订后恢复现场。共同验收：从仓库根运行 node --test runtime/*/*.test.mjs。提交说明列出新增事件、输入输出样例、失败语义与测试结果。若需改变公共协议，先提交最小失败用例交集成者，不各自复制协议。
