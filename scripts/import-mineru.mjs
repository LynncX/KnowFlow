#!/usr/bin/env node
// 把 MinerU 云端产物（--keep-json 的 middle_json + assets）导入 KnowFlow 增强层缓存。
// 按需增强：只导入指定页段，不自动跑全本；云端调用由 mineru2md 负责，本脚本只做本地解析落盘。
//
// 用法：
//   node scripts/import-mineru.mjs --middle <middle_json> --assets <mineru-out_assets> \
//        --data <KnowFlow 数据目录> --item <资料 uuid> --first-page <page_idx 0 对应的 PDF 页码>
// 示例（自动控制原理 361-363 页）：
//   node scripts/import-mineru.mjs \
//     --middle .context/mineru-experiment/mineru-out_assets/mineru-out.middle_json.json \
//     --assets .context/mineru-experiment/mineru-out_assets \
//     --data .knowflow --item b61c3520-f2b6-4550-9195-6ebf9df0dd73 --first-page 361
import { access, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseMiddle } from '../legacy/mineru.mjs';

function arg(name) {
  const index = process.argv.indexOf('--' + name);
  if (index === -1 || !process.argv[index + 1]) {
    console.error(`缺少 --${name} 参数。`);
    process.exit(2);
  }
  return process.argv[index + 1];
}

const middlePath = arg('middle'), assetsDir = arg('assets');
const dataDir = arg('data'), itemId = arg('item'), firstPage = Number(arg('first-page'));
const item = JSON.parse(await readFile(join(dataDir, itemId, 'meta.json'), 'utf8'));
if (item.id !== itemId || item.kind !== 'pdf') {
  console.error('item 不存在或不是 PDF：' + itemId);
  process.exit(2);
}
if (!/^[a-f0-9]{64}$/.test(item.sha256 ?? '')) {
  console.error('item 缺少有效 sha256，无法定位增强层缓存。');
  process.exit(2);
}

const middle = JSON.parse(await readFile(middlePath, 'utf8'));
const pages = parseMiddle(middle, { firstPage });
const cacheDir = join(dataDir, 'mineru', item.sha256), assetDir = join(cacheDir, 'assets');
await mkdir(assetDir, { recursive: true, mode: 0o700 });

const images = new Set(pages.flatMap(page => page.blocks.map(block => block.image).filter(Boolean)));
for (const name of images) {
  // 兼容两种产物布局：mineru2md 输出 images/ 子目录，云端原始 zip 是平铺
  const source = await access(join(assetsDir, 'images', name)).then(() => join(assetsDir, 'images', name),
    () => join(assetsDir, name));
  await copyFile(source, join(assetDir, name));
}
let blocks = 0;
for (const page of pages) {
  await writeFile(join(cacheDir, page.page + '.json'), JSON.stringify(page) + '\n', { mode: 0o600 });
  blocks += page.blocks.length;
}
console.log(`已导入 ${pages.length} 页（${pages[0].page}-${pages.at(-1).page}），` +
  `${blocks} 个对象（公式 ${pages.flatMap(p => p.blocks).filter(b => b.kind === 'equation').length}，` +
  `图/表 ${pages.flatMap(p => p.blocks).filter(b => b.kind !== 'equation').length}），裁剪图 ${images.size} 张。`);
