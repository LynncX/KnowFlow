// MinerU 增强层（可选，按页缓存）：解析 middle_json 的公式/插图/表格块，
// 与 ocr/ 同模式缓存到 mineru/<sha>/<page>.json。导入用 scripts/import-mineru.mjs，
// 服务端只读取。没有增强数据的页返回空块，不阻塞任何主流程。
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

// VLM 输出伪影：数字/小数点间被插入空格（`0 . 3 6 8` → `0.368`）。
// 只折叠 [0-9.] 相邻空格，不动 LaTeX 结构里的合法空格（`\frac {z}{z - 1}`）。
export function cleanLatex(latex) {
  if (typeof latex !== 'string') throw new Error('公式内容不是文本：' + typeof latex);
  let out = latex;
  for (let prev = null; prev !== out;) {
    prev = out;
    out = out.replace(/([0-9.]) +(?=[0-9.])/g, '$1');
  }
  return out;
}

const shaPattern = /^[a-f0-9]{64}$/;

function blockContent(block, page) {
  const content = block.content;
  if (typeof content === 'string') return { latex: cleanLatex(content) };
  if (Array.isArray(content)) {
    const entry = content.find(part => typeof part?.image_path === 'string' && part.image_path);
    if (entry) return { image: entry.image_path.replace(/^images\//, '') };
    const inline = content.filter(part => part?.type === 'equation_inline')
      .map(part => part.content).filter(Boolean).map(cleanLatex);
    if (inline.length) return { latex: inline.join(' ') };
    throw new Error(`MinerU ${block.type} 块（第 ${page} 页）既无图片也无公式内容`);
  }
  throw new Error(`MinerU ${block.type} 块（第 ${page} 页）内容类型未知：${typeof content}`);
}

// middle_json → 按页对象列表。firstPage：page_idx 0 对应的 PDF 页码（1-based）。
export function parseMiddle(middle, { firstPage = 1 } = {}) {
  if (!Number.isInteger(firstPage) || firstPage < 1) throw new Error('firstPage 页码无效');
  const pages = middle?.pages;
  if (!Array.isArray(pages) || !pages.length) throw new Error('middle_json 缺少 pages 数组');
  const kinds = { equation: 'equation', chart: 'chart', table: 'table' };
  return pages.map((page, index) => {
    const number = firstPage + index;
    if (page.page_idx !== index) throw new Error(`middle_json page_idx ${page.page_idx} 与位置 ${index} 不符`);
    const blocks = (Array.isArray(page.blocks) ? page.blocks : []).flatMap(block => {
      const kind = kinds[block.type];
      if (!kind) return [];
      const bbox = Array.isArray(block.bbox) ? block.bbox.map(Number) : [];
      if (bbox.length !== 4 || bbox.some(v => !Number.isFinite(v) || v < 0 || v > 1)) {
        throw new Error(`MinerU ${block.type} 块（第 ${number} 页）bbox 无效：${JSON.stringify(block.bbox)}`);
      }
      return [{ kind, bbox, ...blockContent(block, number) }];
    });
    return { page: number, blocks };
  });
}

// 服务端读取：无缓存/无效 sha 是常态（未增强），返回空块；损坏数据 fail loud。
export async function readPageObjects(directory, item, page) {
  if (item.kind !== 'pdf' || !Number.isInteger(page) || page < 1 || page > item.pages.length) {
    throw Object.assign(new Error('页码无效。'), { status: 404 });
  }
  const { sha256 } = item;
  if (typeof sha256 !== 'string' || !shaPattern.test(sha256)) return { page, blocks: [] };
  let raw;
  try {
    raw = await readFile(join(directory, 'mineru', sha256, page + '.json'), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { page, blocks: [] };
    throw error;
  }
  const parsed = JSON.parse(raw); // 损坏的增强数据必须暴露，不能静默当空页
  if (!Array.isArray(parsed?.blocks)) throw new Error(`增强层缓存损坏：${file()}`);

  function file() { return join('mineru', sha256, page + '.json'); }
  return { page, blocks: parsed.blocks };
}
