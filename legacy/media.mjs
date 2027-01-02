// The immutable upload metadata stays small. Only derived evidence and progress
// live here; OCR resumes from complete TSV files on the next process start.
import { access, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createEvidenceSearch, parseOCR, INDEX_VERSION } from '../evidence/index.mjs';
import { fingerprint, frameImage, pageImage, run, transcript, videoSegments } from './media-tools.mjs';
import { cleanExtractedText } from './text.mjs';
export { inspect, parseCaptions, parseMarkdownSections, frameImage, pageImage, transcript, videoSegments } from './media-tools.mjs';

// Page geometry for the PDF text overlay. Serves cached OCR lines with pixel
// boxes; never launches OCR on pages that already carry native PDF text.
export async function pageGeometry(item, file, page) {
  if (item.kind !== 'pdf' || !Number.isInteger(page) || page < 1 || page > item.pages.length) {
    throw Object.assign(new Error('页码无效。'), { status: 404 });
  }
  const native = item.pages[page - 1];
  if (typeof native === 'string' && useful(native)) return { page, native: true, lines: [] };
  await startIndex(item, file);
  const index = indexes.get(item);
  if (!index) return { page, lines: [] };
  const ocr = await ensurePage(index, page).catch(error => {
    throw Object.assign(new Error('本页文字层数据尚未就绪：' + error.message), { status: 503 });
  });
  return { page, width: ocr.width, height: ocr.height,
    lines: ocr.lines.filter(line => line.text) };
}

const indexes = new WeakMap();
const key = item => item.kind === 'pdf' ? item.pages.length
  : item.kind === 'markdown' ? (item.sections?.length ?? 0)
    : videoSegments(item.duration).length;
const clean = text => text.replace(/(?<=\p{Script=Han}) +| +(?=\p{Script=Han})/gu, '').trim();
const asText = page => clean(page.lines.map(l => l.text).join('\n'));
const useful = text => text.replace(/[\s\d·.\-]/g,'').length >= 8;

export function indexStatus(item) {
  const index = indexes.get(item);
  if (!index) return { state: 'pending', done: 0, total: key(item) };
  const { state, done, total, error } = index;
  return { state, done, total, error };
}
export function stopIndex(item) {
  const index = indexes.get(item);
  if (index) index.stopped = true;
  indexes.delete(item);
}

function segmentRows(item) {
  return videoSegments(item.duration).map(({start,end}) => ({ start, end,
    sample: Math.min(start + (end-start)*.4, start+25) }));
}
export function spokenText(item, start, end, limit = 3000) {
  const caption = transcript(item.cues ?? [], start, end, limit);
  if (caption) return { text: caption, source: 'captions' };
  const asr = transcript(item.transcript ?? [], start, end, limit);
  if (asr) return { text: asr, source: 'asr' };
  return { text: '', source: '' };
}

export function segments(item) {
  const index = indexes.get(item);
  return segmentRows(item).map(({start,end,sample},i) => {
    const spoken = spokenText(item, start, end, 3000);
    const ocr = index?.content.get(i+1);
    const ocrText = ocr ? asText(ocr) : '';
    const text = spoken.text
      ? (ocrText && !spoken.text.includes(ocrText.slice(0, 20)) ? `${spoken.text}\n${ocrText}` : spoken.text)
      : ocrText;
    return { start, end, sample, title: item.name, text,
      source: spoken.source || (ocrText ? 'frame' : 'timeline') };
  });
}

async function recognize(index, image) {
  return (await run(index.engine, ['stdin', 'stdout', '-l', 'chi_sim+eng', '--psm', index.item.kind === 'video' ? '6' : '3', 'tsv'], image)).toString();
}
async function readEvidence(index, page) {
  const file = join(index.dir, page + '.tsv');
  try { return parseOCR(await readFile(file, 'utf8'), page); }
  catch (e) { if (e.code && e.code !== 'ENOENT') throw e; }
}
async function extract(index, page) {
  const { item, file } = index;
  if (index.content.has(page)) return index.content.get(page);
  const cached = await readEvidence(index, page);
  if (cached) return cached;
  const image = item.kind === 'pdf' ? await pageImage(file, page, 1800)
    : await frameImage(file, item.stream, index.rows[page-1].sample);
  const raw = await recognize(index, image);
  const result = parseOCR(raw, page);
  if (index.stopped) return result;
  const path = join(index.dir, page + '.tsv');
  const tmp = path + '.' + randomUUID();
  await writeFile(tmp, raw, { mode: 0o600 });
  await rename(tmp, path);
  return result;
}

function ensurePage(index, page) {
  if (index.pending.has(page)) return index.pending.get(page);
  const task = extract(index, page).then(result => {
    if (!index.content.has(page)) index.done++;
    index.content.set(page, result);
    return result;
  }).finally(() => index.pending.delete(page));
  index.pending.set(page, task);
  return task;
}

// Share a bounded number of OCR jobs between all imported lessons, rather
// than launching one ffmpeg/tesseract process per lecture or PDF page.
const queue = [];
let active = 0;
function drain() {
  while (active < 4 && queue.length) {
    const index = queue.shift();
    if (index.stopped || !index.todo.length) continue;
    const page = index.todo.shift();
    if (index.todo.length) queue.push(index);
    active++;
    index.active++;
    ensurePage(index, page).catch(error => {
      index.error = error.message;
      if (++index.failures >= 3 && !index.succeeded) index.todo.length = 0;
    }).then(() => {
      if (index.content.has(page)) index.succeeded++;
      index.active--;
      active--;
      if (!index.active && !index.todo.length) {
        index.state = index.done === index.total ? 'ready' : index.done ? 'partial' : 'error';
        if (index.onIndexed && !index.stopped && index.content.size) {
          try { index.onIndexed(index.item, index.content); } catch {}
        }
      }
      drain();
    });
  }
}
async function prepare(index) {
  const { item, file } = index;
  if (item.kind === 'markdown') {
    index.done = index.total;
    index.state = 'ready';
    return;
  }
  const root = dirname(dirname(file));
  const local = join(root, 'tesseract');
  index.engine = process.env.TESSERACT || (await access(local).then(() => local, () => 'tesseract'));
  const pdf = item.kind === 'pdf';
  if (!pdf) index.rows = segmentRows(item);
  if ((!pdf && ((item.cues?.length ?? 0) > 0 || (item.transcript?.length ?? 0) > 0)) || (pdf && item.pages.every(useful))) {
    index.done = index.total;
    index.state = 'ready';
    return;
  }
  const sha = pdf && (/^[a-f0-9]{64}$/.test(item.sha256) ? item.sha256 : await fingerprint(file));
  index.dir = pdf ? join(root,'ocr',sha) : join(dirname(file),'frames-v2');
  await mkdir(index.dir, {recursive:true,mode:0o700});
  if (pdf) await writeFile(join(index.dir,'source.sha256'), sha+'\n', {flag:'wx',mode:0o600})
    .catch(e => { if (e.code !== 'EEXIST') throw e; });
  for (let page = 1; page <= index.total && !index.stopped; page++) {
    if (pdf && useful(item.pages[page-1])) { index.done++; continue; }
    const cached = await readEvidence(index, page);
    if (cached) {
      index.content.set(page, cached);
      index.done++;
    } else index.todo.push(page);
  }
  if (!index.todo.length) {
    index.state = 'ready';
    if (index.onIndexed && !index.stopped && index.content.size) {
      try { index.onIndexed(index.item, index.content); } catch {}
    }
    return;
  }
  // Cover the entire book before filling in the gaps.
  if (pdf) {
    const starts = new Set(item.outline?.map(entry => entry.page));
    index.todo.sort((a,b) => Number(starts.has(b))-Number(starts.has(a)) || a%8-b%8);
  }
  queue.push(index);
  drain();
}

export function startIndex(item, file, { onIndexed } = {}) {
  if (indexes.has(item)) return indexes.get(item).init;
  const index = { item, file, total: key(item), done: 0, content: new Map(), pending: new Map(),
    state:'indexing', failures:0, succeeded:0, active:0, todo:[], onIndexed };
  indexes.set(item,index);
  index.init = prepare(index).catch(error => { index.state = 'error'; index.error = error.message; });
  return index.init;
}
export async function pageText(item,file,page) {
  const native = item.pages[page-1];
  if (native === undefined) return '';
  if (useful(native)) return native;
  await startIndex(item,file);
  const index = indexes.get(item);
  try { return asText(await ensurePage(index,page)) || native; }
  catch { return native; }
}
export async function frameText(item,file,time) {
  await startIndex(item,file);
  try {
    const image = await frameImage(file,item.stream,time);
    return asText(parseOCR(await recognize(indexes.get(item),image),1));
  } catch { return ''; }
}

// Native text, subtitle windows and bookmark titles can share the same CJK
// matching model as OCR, but have no real spatial boxes. Strip those on output.
function textPage(page, text) {
  const rows = text.split(/\r?\n/).flatMap(line => line.match(/.{1,96}/gu) ?? []);
  return { page, width:1, height:1, lines:rows.map(text => ({ text, bbox:[0,0,1,1] })) };
}
function buildSearch(index, rows) {
  const {item,content} = index;
  const pages = [];
  if (rows) {
    rows.forEach(({text},i) => { if (text) pages.push(textPage(i+1,text)); });
  } else {
    item.pages.forEach((text,i) => {
      const page = i+1;
      if (content.get(page)?.lines.length) pages.push(content.get(page));
      else if (text) pages.push(textPage(page,text));
    });
  }
  return createEvidenceSearch({ version: INDEX_VERSION, pages });
}

function spread(rows, limit) {
  if (rows.length <= limit) return rows;
  return Array.from({length:limit}, (_,i) => rows[Math.floor(i*rows.length/limit)]);
}

export async function searchMedia(item, file, query, limit=8) {
  await startIndex(item,file);
  const index = indexes.get(item);
  if (!index) return [];
  if (item.kind === 'markdown') {
    const sections = item.sections ?? [];
    if (!sections.length) return [];
    if (query?.trim()) {
      const q = query.trim().slice(0, 500);
      index.search ??= createEvidenceSearch({
        version: INDEX_VERSION,
        pages: sections.map((sec, i) => textPage(i + 1, `${sec.headingPath}\n${sec.text}`))
      });
      const hits = index.search(q, { limit: Math.min(limit, 50) });
      if (hits.length) {
        return hits.map(hit => {
          const sec = sections[hit.page - 1];
          return { section: sec.section, title: sec.headingPath, text: sec.text.slice(0, 850), score: hit.score };
        });
      }
    }
    return spread(sections, limit).map(sec => ({
      section: sec.section, title: sec.headingPath, text: sec.text.slice(0, 850), score: 0
    }));
  }
  const pdf = item.kind === 'pdf';
  const rows = pdf ? null : segments(item);
  const outline = item.outline ?? [];
  const section = page => outline.findLast(entry => entry.page <= page)?.title ?? '';
  const result = new Map();
  const add = entry => {
    const key = pdf ? entry.page : entry.start;
    if (!result.has(key) || result.get(key).score < entry.score) result.set(key,entry);
  };
  const pageEntry = (page, title=section(page)) => {
    const ocr = index.content.get(page);
    return { page,title,text: (ocr ? asText(ocr) : item.pages[page-1]).slice(0,850),score:0 };
  };
  if (query?.trim()) {
    const q = query.trim().slice(0,500);
    if (!index.search || index.searchCount !== index.done) {
      index.search = buildSearch(index,rows);
      index.searchCount = index.done;
    }
    const count = Math.min(limit,50);
    for (const hit of index.search(q,{limit:count})) {
      const { page, text, score } = hit;
      if (pdf) {
        const geometry = index.content.get(page)?.lines.length ? { bbox:hit.bbox,ocrConfidence:hit.ocrConfidence } : {};
        add({page,title:section(page),text:clean(text),score,...geometry});
      } else add({...rows[page-1],score});
    }
    if (outline.length) {
      index.toc ??= createEvidenceSearch({version:INDEX_VERSION,pages:outline.map(({title},i) => textPage(i+1,title))});
      for (const hit of index.toc(q,{limit:count})) {
        const {page,title} = outline[hit.page-1];
        add({...pageEntry(page,title),score:hit.score});
      }
    }
  }
  if (!result.size) {
    if (rows) {
      for (const row of spread(rows,limit)) add({...row,score:0});
    } else if (outline.length) {
      const parts = outline.filter(e => e.level===1 && !/^(封面|书名|目录|版权|前言|扉页)$/.test(e.title));
      for (const {page,title} of spread(parts.length ? parts : outline,limit)) add(pageEntry(page,title));
    } else {
      for (const page of spread(item.pages.map((_,i) => i+1),limit)) add(pageEntry(page));
    }
  }
  return [...result.values()].sort((a,b)=>b.score-a.score).slice(0,limit);
}

function detectPdfHeading(pageText) {
  if (!pageText) return '';
  for (const line of pageText.split('\n').slice(0, 6)) {
    const t = line.trim();
    if (t.length < 2 || t.length > 60) continue;
    if (/^(?:第\s*[零〇一二两三四五六七八九十百\d]+\s*[章节讲课单元]|chapter\s+\d+|\d+(?:\.\d+){0,2}\s+\S)/i.test(t)) {
      return t;
    }
  }
  return '';
}

export function buildMaterialIndex(item, ocrMap = null) {
  const chunks = [];
  const existingOutline = Array.isArray(item.outline) ? item.outline : [];
  const outline = existingOutline.length ? [...existingOutline] : [];

  if (item.kind === 'pdf') {
    const pages = item.pages ?? [];
    let currentHeading = '';
    for (let i = 0; i < pages.length; i++) {
      const page = i + 1;
      const ocrPage = ocrMap?.get(page);
      const rawText = ocrPage?.lines?.length ? asText(ocrPage) : (pages[i] ?? '');
      const cleaned = cleanExtractedText(rawText);
      const bookmark = existingOutline.findLast(entry => entry.page <= page)?.title ?? '';
      const detected = bookmark || detectPdfHeading(cleaned);
      if (detected) {
        currentHeading = detected;
        if (!existingOutline.length && !outline.some(e => e.page === page && e.title === detected)) {
          outline.push({ title: detected, page, level: 1 });
        }
      }
      chunks.push({
        id: `${item.id}:p${page}`,
        headingPath: currentHeading,
        text: cleaned,
        locatorType: 'pdf_page',
        page,
        hasImage: !useful(cleaned)
      });
    }
  } else if (item.kind === 'video') {
    const segs = videoSegments(item.duration);
    for (let i = 0; i < segs.length; i++) {
      const { start, end } = segs[i];
      const spoken = spokenText(item, start, end, 4000);
      const ocrPage = ocrMap?.get(i + 1);
      const ocrText = ocrPage?.lines?.length ? asText(ocrPage) : '';
      const text = spoken.text
        ? (ocrText && !spoken.text.includes(ocrText.slice(0, 20)) ? `${spoken.text}\n画面 OCR：${ocrText}` : spoken.text)
        : ocrText;
      const label = `${Math.floor(start / 60)}:${String(Math.floor(start % 60)).padStart(2, '0')}–${Math.floor(end / 60)}:${String(Math.floor(end % 60)).padStart(2, '0')}`;
      chunks.push({
        id: `${item.id}:v${i + 1}`,
        headingPath: `${item.name} ${label}`,
        text,
        locatorType: 'video_segment',
        startSec: start,
        endSec: end,
        hasImage: true
      });
    }
  } else if (item.kind === 'markdown') {
    const sections = item.sections ?? [];
    for (let i = 0; i < sections.length; i++) {
      const sec = sections[i];
      chunks.push({
        id: `${item.id}:s${i + 1}`,
        headingPath: sec.headingPath,
        text: cleanExtractedText(sec.text),
        locatorType: 'markdown_section',
        sectionAnchor: sec.section,
        hasImage: false
      });
    }
  }

  return { chunks, outline };
}
