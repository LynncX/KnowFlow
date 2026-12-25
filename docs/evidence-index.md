# 本地证据索引

把扫描 OCR 和学习功能解耦：索引保存原文行和图上位置，查询返回可跳页、可裁切的证据，不生成答案。无需启动服务器或配置模型密钥，也不依赖教材专用关键词。

## 快速试用

```sh
book='/path/to/book.pdf'
work=$(mktemp -d)
scripts/scan-ocr.sh "$book" "$work/ocr" all 8
node scripts/evidence.mjs build "$work/ocr" "$work/book.json" "教材名称"
node scripts/evidence.mjs search "$work/book.json" "书里哪里讲了零点对系统稳定性的影响？"
node scripts/evidence.mjs crop "$work/book.json" "$book" "零点对系统稳定性的影响" "$work/hit"
```

- 输入为项目扫描脚本产出的页 TSV 和 `source.sha256`。索引不保存绝对路径。JSON 含原资料文字，只应留在本地、不要提交。
- 每条证据包含来源 SHA-256、PDF 物理页码（从 1 开始）、OCR 原文以及归一化 `[left, top, right, bottom]`。`ocrConfidence` 是 OCR 自报的段内均值，不能跨引擎比较，也不证明公式正确。裁图前会校验 PDF 指纹。
- `createEvidenceSearch(index)` 可在进程中复用：`search(query, {limit, fromPage, toPage})`。默认一页只保留分数最高的片段，避免相邻窗口挤掉其他相关页。分数只在同次查询内排序，不是正确率。
- 默认 `hybrid` 指中文分词与汉字二元组两路 BM25，不涉及联网或向量模型。`search` 最后可指定 `page`、`passage` 或 `hybrid`。

## 可逆的按页补扫

用 `scan-rapid.py` 把要复扫的页写入**另一个目录**，然后 `overlay BASE.json RETRY_OCR_DIR NEW.json`。只替换成功识别并且指纹匹配的页，旧索引保持不变。以已存在的模型文件为例：

```sh
python scripts/scan-rapid.py "$book" "$work/retry" 178 --v6-det "$det_model_dir" --v6-rec "$rec_model_dir"
node scripts/evidence.mjs overlay "$work/book.json" "$work/retry" "$work/refined.json"
```

这个可选实验复用 `rapidocr_onnxruntime==1.4.4`、PyYAML 和已有的 PP-OCRv6 medium ONNX 文件，不下载权重。按页替换是已实现的能力；按裁剪区域重扫的速度与识别率已实验验证，但尚未实现自动回填局部文字。

## 教材实测

全书 681 页，冻结 8 条未用于前一次实验的问题及参考页范围（见 `control-retrieval-cases.json`）。以下是页级命中，不等于证据完整或答案正确；同一教材的小评测，不代表跨书泛化。

| OCR / 排序 | 首位命中 | 前五命中 | MRR@5 |
| --- | ---: | ---: | ---: |
| Tesseract / 整页分词 | 6/8 | 6/8 | .750 |
| Tesseract / 段落分词 | 6/8 | 7/8 | .775 |
| Tesseract / 段落分词 + 二元组 | 6/8 | 7/8 | .781 |
| 用 v4 补扫 PDF 350–352 / 段落分词 | 6/8 | 8/8 | .806 |

- 初始问题按原句搜索：整页分词和段落分词将 PDF 178 排第 2，混合排序将它排第 1。人工核对了**图 4-17（印刷第 169 页）**：例子确实比较了附加开环零点的位置对稳定性的影响，不是仅有关键词的相邻页。
- 补扫 350–352 是看过失败页后做的诊断，不是盲测；修复了段落分词的离散稳定性问题（第 351 页排第 4），但默认混合模式没有修复该项。OCR 质量和排序要分开验收。
- 可选 BGE-small-zh-v1.5 本地重排：同一批问题、每题 45 个候选；语义重排前五命中 6/8，和词法排序融合 7/8，总耗时约 30 秒。这个接法没有超过词法默认，因此不加入必选依赖；这不等同于全量向量召回的测试。
- 同样 4 线程、1800 像素长边，v6 的四页 OCR 约 100 秒，v4 约 21 秒。v6 在第 178 页正确恢复原图的 `z₁ ≥ −2`，v4 遗失了下标与等号；只重扫该段约 8 秒也保住不等式。四页换成 v6 后默认排序仍是 7/8：更强 OCR 的直接收益是**证据保真**，不是每条查询都升位。公式结构、图表理解未验证。

```sh
node scripts/evidence.mjs bench "$work/book.json" docs/control-retrieval-cases.json
```

仓库的 `node --test` 用合成 TSV 检查位置与搜索契约，无需教材、OCR 工具或网络。下一阶段先添加可公开再分发的扫描 fixture，验收图和证据区域，再在问答入口消费证据列表和原图。

## 学习空间联调（2026-12-25）

使用本地 Tesseract 全书缓存和 PDF 书签，经应用的 `searchMedia` 排序，按 [8 个回归用例](control-retrieval-cases.json) 中的 PDF 物理页判定。首个目标页排名依次为 1、1、1、2、1、4、1、1（Top 1 为 6/8，Top 5 为 8/8）。这组题用于改进分词，不能视为独立盲测。改动包括保留变量与中文名词组成的词项、减少“的”“对”两侧的无关二元组。“零点对稳定性的影响”和“书里哪个地方讲了关于零点对于系统稳定性影响？”都排在 PDF 178 页。OCR 的公式仍需对照原图。
