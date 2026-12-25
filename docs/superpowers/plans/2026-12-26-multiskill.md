# KnowFlow 多知识点 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 同一档案可独立完成多项诊断、换例和次日复习，两个入口都能看到真实进度。

**Architecture:** 把题目、回看规则与变式生成收进技能目录。SQLite 快照按档案、知识点和试卷类型索引读取。复用分页、条件写入、服务内图片缓存与远端检索。

**Tech Stack:** Node.js 24、node:sqlite、Poppler、FFmpeg、原生 DOM、Playwright。

**Spec:** [多知识点设计](../specs/2026-12-26-multiskill-design.md)

## Global Constraints

- 旧版本离线稳定性练习、工作区 AI 测验、已保存答案、档案隔离和 30 条分页保持可用。
- 合并前冻结原始基线，临时目录测量，关闭付费模型。仅合并到本地功能分支。

## Review Focus

- 无 skill 的旧诊断仍可启动稳定性复测。
- 在同一档案两点同日待测时分别开题，重复提交幂等。
- 同一课件的核对页码独立，跨技能游标不可复用。
- 迟到响应、跨档案切换与原件删除均不能串用他点任务。
- 真实学习空间与演示只读展示，导航不自动创建新题。

## 1　题库与持久化

- [x] 增加 test/multiskill.test.mjs 和交换题独立推演测试。断言两个 activeId 不同、失效与确认时间互不影响、午夜两项均就绪。先运行 node --test test/multiskill.test.mjs 观察旧版失败。
- [x] 实现 skills.mjs、practice.mjs、server.mjs 的按点目录、复测和摘要查询。复测从父练习派生技能，旧快照按类型兼容。
- [x] 运行 node --test，确认题库、重启及隔离断言通过。

## 2　界面与入口

- [x] 在 scripts/check-multiskill.mjs 验证同课件独立页码和任务，旧版无切换入口时失败。
- [x] 更新 public/practice.js、history.js、index.html 和 style.css，支持选点、分项队列与筛选。public/learn.js 与 demo.js 共用 skill-reminders.js 显示待办，跳至对应任务。
- [x] 运行 scripts/check-*.mjs，包含原有历史翻页、跨标签、学习闭环与重复点击验证。

## 3　自定义知识点

- [x] 新增 test/custom-topics.test.mjs 和 test/custom-questions.test.mjs，先确认旧接口返回 404，再验证证据不足、重复出题、跨档案和复测防重。
- [x] 用 custom-questions.mjs 隔离模型出题。practice.mjs 和 server.mjs 实现 POST /api/topics、服务端判分、事务内复查任务。题目与模型配置分开存储。
- [x] 经典版从阅读器选择新建或已有知识点，提供定位、试题、订正与复习。用 scripts/check-custom.mjs 验证真实页面和离线桩。

## 4　复核与交付

- [x] 用 scripts/bench-history.mjs、scripts/bench-pdf.mjs 和多知识点基准比较千轮与万轮数据。记录 P95、响应体与队列查询，明确首次和缓存切换口径。
- [x] 补 README.md、性能记录，执行 git diff --check、Node 和浏览器全套回归。确认 origin/main 被包含且没有用户数据加入提交。
