import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';

const exec = promisify(execFile);
export async function run(tool, args, input) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.endsWith("_API_KEY")));
  try {
    const result = exec(tool, args, { env: { ...env, OMP_THREAD_LIMIT: '1', LC_ALL: 'C' }, encoding: 'buffer',
      timeout: 60_000, maxBuffer: 12 * 1024 * 1024 });
    if (input) { result.child.stdin.on("error", () => {}); result.child.stdin.end(input); }
    return (await result).stdout;
  } catch (e) {
    if (e.code === 'ENOENT') throw new Error(`缺少本地命令：${basename(tool)}`);
    throw new Error(`${basename(tool)} 无法处理这份资料（文件损坏、受密码保护或处理超时）。`);
  }
}

export function parseCaptions(raw) {
  const cues = [];
  const timestamp = x => x.replace(',', '.').split(':').reduce((n, v) => n * 60 + Number(v), 0);
  for (const block of raw.replace(/^\uFEFF/, '').replace(/\r/g, '').split(/\n[ \t]*\n/)) {
    if (/^(NOTE|STYLE|REGION)\b/.test(block)) continue;
    const lines = block.split('\n');
    const i = lines.findIndex(line => line.includes('-->'));
    if (i < 0) continue;
    const match = lines[i].match(/^\s*((?:\d+:)?\d{2}:\d{2}[.,]\d{3})\s+-->\s+((?:\d+:)?\d{2}:\d{2}[.,]\d{3})(?:\s|$)/);
    if (!match) continue;
    const start = timestamp(match[1]), end = timestamp(match[2]);
    const text = lines.slice(i + 1).join(' ').replace(/<[^>]*>/g, '').trim();
    if (end > start && text) cues.push({ start, end, text });
  }
  return cues.sort((a, b) => a.start - b.start);
}

export async function fingerprint(file) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest('hex');
}

// Poppler emits the entire bookmark tree even if only page 1 is rendered.
export function parseOutline(xml, count) {
  const outline = [];
  let level = 0;
  const entities = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' };
  for (const [tag, number, raw] of xml.matchAll(/<\/?outline>|<item page="(\d+)">([\s\S]*?)<\/item>/g)) {
    if (tag === '<outline>') level++;
    else if (tag === '</outline>') level--;
    else if (+number > 0 && +number <= count) {
      const title = raw.replace(/&(quot|amp|lt|gt|apos);/g, (_, k) => entities[k]).trim().slice(0, 240);
      if (title) outline.push({ title, page: +number, level: Math.max(1, level) });
    }
  }
  return outline.sort((a,b) => a.page - b.page);
}

export function parseMarkdownSections(raw, fallbackTitle = '正文') {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  const sections = [];
  const headingStack = [];
  let inCodeFence = false;
  let startLine = 1;
  let buf = [];
  let currentPath = '';

  const flush = endLine => {
    const body = buf.join('\n').trim();
    if (!body && !currentPath) return;
    if (!body && sections.length) return;
    sections.push({
      section: `L${startLine}-L${Math.max(startLine, endLine)}`,
      headingPath: currentPath || fallbackTitle,
      level: headingStack.length || 1,
      startLine,
      endLine: Math.max(startLine, endLine),
      text: body || currentPath
    });
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      inCodeFence = !inCodeFence;
      buf.push(line);
      continue;
    }
    const heading = !inCodeFence && line.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (heading) {
      flush(i);
      const level = heading[1].length;
      const title = heading[2].trim();
      while (headingStack.length && headingStack[headingStack.length - 1].level >= level) {
        headingStack.pop();
      }
      headingStack.push({ level, title });
      currentPath = headingStack.map(h => h.title).join(' > ');
      startLine = i + 1;
      buf = [line];
    } else {
      buf.push(line);
    }
  }
  flush(lines.length);

  if (!sections.length) {
    const trimmed = text.trim();
    if (trimmed) {
      sections.push({
        section: `L1-L${lines.length}`,
        headingPath: fallbackTitle,
        level: 1,
        startLine: 1,
        endLine: lines.length,
        text: trimmed
      });
    }
  }
  return sections;
}

export async function inspect(file, ext) {
  if (ext === '.md' || ext === '.txt') {
    const raw = await readFile(file, 'utf8');
    if (!raw.trim()) throw new Error('文本资料不能为空。');
    if (raw.length > 4 * 1024 * 1024) throw new Error('文本资料不能超过 4 MiB。');
    const sha256 = await fingerprint(file);
    const sections = parseMarkdownSections(raw);
    const outline = sections.map((sec, idx) => ({
      title: sec.headingPath,
      section: sec.section,
      page: idx + 1,
      level: sec.level
    }));
    return { kind: 'markdown', sections, sha256, outline };
  }
  if (ext === '.pdf') {
    const info = (await run('pdfinfo', [file])).toString();
    const count = Number(info.match(/^Pages:\s+(\d+)/m)?.[1]);
    if (!count || count > 5000) throw new Error('每份 PDF 须在 1–5000 页之间。');
    const [sha256, xml] = await Promise.all([fingerprint(file),
      run('pdftohtml', ['-i', '-q', '-xml', '-stdout', '-l', '1', file]).catch(() => '')]);
    const pages = [];
    for (let first = 1; first <= count; first += 200) {
      const last = Math.min(count, first + 199);
      const raw = await run('pdftotext', ['-enc', 'UTF-8', '-layout', '-f', String(first), '-l', String(last), file, '-']);
      const texts = raw.toString().split('\f');
      for (let i = first; i <= last; i++) pages.push((texts[i-first] ?? '').trim().slice(0, 16000));
    }
    return { kind: 'pdf', pages, sha256, outline: parseOutline(xml.toString(), count) };
  }
  const info = JSON.parse(await run('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file', '-show_streams', '-show_format', '-of', 'json', file]));
  const video = info.streams.find(x => x.codec_type === 'video' && !x.disposition?.attached_pic);
  const duration = Number(info.format?.duration ?? video?.duration);
  const sample = ext === '.webm' ? ['vp8', 'vp9', 'av1'] : ['h264'];
  const formats = info.format?.format_name?.split(',') ?? [];
  if (!sample.includes(video?.codec_name) || !formats.includes(ext === '.webm' ? 'webm' : 'mp4') ||
      !Number.isFinite(duration) || duration <= 0 || duration > 86400) {
    throw new Error('需要 24 小时以内的 MP4 / MOV / M4V（H.264）或 WebM（VP8/VP9/AV1）。');
  }
  const tracks = info.streams.filter(s => s.codec_type === 'subtitle' &&
    ['mov_text', 'webvtt', 'subrip', 'ass', 'ssa'].includes(s.codec_name));
  const subtitle = tracks.find(s => /^(chi|zh|zho)/i.test(s.tags?.language)) ?? tracks[0];
  const captions = subtitle && await run('ffmpeg', ['-v', 'error', '-protocol_whitelist', 'file', '-i', file,
    '-map', '0:' + subtitle.index, '-f', 'webvtt', '-']).catch(() => '');
  const cues = captions ? parseCaptions(captions.toString()).filter(c => c.start < duration) : [];
  const sha256 = await fingerprint(file);
  return { kind: 'video', duration, stream: video.index, cues, sha256 };
}

export async function pageImage(file, page, size = 1400) {
  return run('pdftoppm', ['-f', String(page), '-l', String(page), '-scale-to', String(size), '-jpeg', file]);
}
export async function frameImage(file, stream, time) {
  return run('ffmpeg', ['-v', 'error', '-protocol_whitelist', 'file', '-ss', String(time), '-i', file,
    '-map', `0:${stream}`, '-frames:v', '1', '-vf', "scale='min(960,iw)':-2", '-f', 'image2pipe', '-c:v', 'mjpeg', '-threads', '1', '-']);
}

export function videoSegments(duration) {
  const stride = Math.min(90, Math.max(30, Math.ceil(duration / 12)));
  return Array.from({ length: Math.ceil(duration / stride) }, (_, i) =>
    ({ start: i * stride, end: Math.min(duration, (i + 1) * stride) }));
}
export function transcript(cues, start, end, limit) {
  return cues.filter(c => c.start < end && c.end > start)
    .map(c => `[${c.start.toFixed(1)} 秒] ${c.text}`).join('\n').slice(0, limit);
}
