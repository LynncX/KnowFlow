# KnowFlow 渲染优化 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 保留两个入口，保护未提交的作答，限制历史读取与重绘，复用原页转换。

**Architecture:** 原生页面分别持有列表、当前练习和阅读器状态。SQLite 保存完整快照，服务端按需投影摘要，在服务实例内合并同页转图任务。

**Tech Stack:** Node.js 24、node:sqlite、原生 DOM、Poppler、node:test、本机 Playwright。

**Spec:** [评审与设计](../specs/2026-12-25-knowflow-rendering-design.md)

## Global Constraints

- 保留旧版全量接口、两个本地档案、离线学习、首次成绩与订正隔离、本机午夜开放复习、浏览器 no-store。
- 分阶段执行，先红灯后绿灯。每阶段用临时资料和数据库运行测试及性能对比。工作区含已有未提交功能，按路径检查差异，保留原有工作，避免把它们混入提交。
- 记录中位数与工作量计数，网络与同步切换分开。性能结果写入 docs/rendering-results.md。

## Review Focus

- 同轮定位和标签页切换保留选项，外部交卷后使用最新结果。
- 收藏移除最后一项时仍可用键盘继续导航。
- 同毫秒记录、跨档案游标和跨页父子关系不能串档或漏项。
- 队列刷新失败和响应乱序不能覆盖新判定或要求再次提交。
- 删除中转图、不同尺寸与失败重试不得返回陈旧图像。

---

### Task 1　P0 局部更新和请求内去重

**Files:** public/demo.js、public/practice.js、practice.mjs、server.mjs、test/history.test.mjs、scripts 下的浏览器检查和基准脚本。

**Interfaces:** openPractice 返回的 overview(learner) 生成 {sessions, review}。navigate(sessionId) 复用当前表单，visibilitychange 比较已提交版本。

- [x] 在测试中断言同源 1000 轮只检查一次、下一请求发现原件删除，浏览器验证同轮连点五次保留选项、收藏保留焦点、移除最后一项后显示空态。
- [x] 运行 node --test 和浏览器脚本，记录旧版重复检查、表单丢失和节点替换。
- [x] 让 history 与 reviews 使用同一请求范围的 Map。收藏仅同步同课程按钮，历史和继续统一导航，切回窗口时比对阶段与提交数。
- [x] 重跑以上检查，比较同源检查次数、历史耗时、收藏节点复用及焦点，检查 git diff --check。

### Task 2　P1 分页和独立详情

**Files:** practice.mjs、server.mjs、public/practice.js、public/app.js、public/index.html、public/style.css、test/history.test.mjs、scripts 下的浏览器检查和基准脚本。

**Interfaces:** GET /api/practice?view=summary&learner=me&limit=30 返回 {sessions,nextCursor,detail,review}，带 cursor 只取列表，includeDetail=0 省略详情。GET /api/practice/{sessionId}?learner=me 返回含 child 的单轮详情。

- [x] 测试 assert.equal(page.sessions.length, 30)、无答案泄漏、跨档案 404、同毫秒连续翻页与父子关系。浏览器检查切换不替换无关行、提交成功后队列出错仍保留结果，过期响应被忽略。
- [x] 运行 node --test test/history.test.mjs 和浏览器脚本，确认旧版没有分页与局部更新。
- [x] 实现按 updated DESC, rowid DESC 的键集分页，最大 50。限制详情缓存，按 ID 更新历史，复用 POST 结果，提交时局部锁定，独立重试读取。
- [x] 运行 node --test 和浏览器检查，验证跨页、冲突及离线闭环。对比 1000 轮首屏小于 64 KiB、已加载切换中位数小于 16 ms、复测不读全量，检查差异。

### Task 3　P2 PDF 缓存与并发合并

**Files:** page-cache.mjs、server.mjs、public/app.js、test/page-cache.test.mjs、scripts 下的基准及浏览器脚本。

**Interfaces:** 服务实例持有 createPageCache 返回的 get(item,page,size) 和 invalidate(id)，返回 JPEG 字节。预览、问答、规划共享转换。

- [x] 断言 11 次串行与 5 次并发各只转一次。验证失败、空输出、尺寸区分、版本变化、删除中转换、同名重导、超限和最近最少使用淘汰。
- [x] 运行 node --test test/page-cache.test.mjs，记录无缓存时的进程次数及中位数。
- [x] 实现 32 MiB 内存上限和在途任务共享，转换前后核对原件，清除失效任务，阅读器仅接受最新请求。
- [x] 重跑全部测试，对比 JPEG 字节、串行与并发耗时。完成逐阶段报告及 git diff --check。
