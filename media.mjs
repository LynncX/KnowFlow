import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
async function run(tool, args) {
  const { DEEPSEEK_API_KEY: _, ...env } = process.env;
  try {
    return (await exec(tool, args, { env: { ...env, LC_ALL: 'C' }, encoding: 'buffer',
      timeout: 60_000, maxBuffer: 12 * 1024 * 1024 })).stdout;
  } catch (e) {
    if (e.code === 'ENOENT') throw new Error(`缺少本地命令：${tool}`);
    throw new Error(`${tool} 无法处理这份资料（文件损坏、受密码保护或处理超时）。`);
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

export async function inspect(file, ext) {
  if (ext === '.pdf') {
    const info = (await run('pdfinfo', [file])).toString();
    const count = Number(info.match(/^Pages:\s+(\d+)/m)?.[1]);
    if (!count || count > 250) throw new Error('每份 PDF 须在 1–250 页之间。');
    const pages = (await run('pdftotext', ['-enc', 'UTF-8', '-layout', file, '-'])).toString().split('\f');
    return { kind: 'pdf', pages: Array.from({ length: count }, (_, i) => (pages[i] ?? '').trim().slice(0, 16000)) };
  }
  const info = JSON.parse(await run('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file', '-show_streams', '-show_format', '-of', 'json', file]));
  const video = info.streams.find(x => x.codec_type === 'video' && !x.disposition?.attached_pic);
  const duration = Number(info.format?.duration ?? video?.duration);
  const sample = ext === '.mp4' ? ['h264'] : ['vp8', 'vp9', 'av1'];
  const formats = info.format?.format_name?.split(',') ?? [];
  if (!sample.includes(video?.codec_name) || !formats.includes(ext.slice(1)) ||
      !Number.isFinite(duration) || duration <= 0) {
    throw new Error('需要浏览器可播放且可定位的 MP4（H.264）或 WebM（VP8/VP9/AV1）。');
  }
  return { kind: 'video', duration, stream: video.index, cues: [] };
}

export async function pageImage(file, page, size = 1400) {
  return run('pdftoppm', ['-f', String(page), '-l', String(page), '-scale-to', String(size), '-jpeg', file]);
}
export async function frameImage(file, stream, time) {
  return run('ffmpeg', ['-v', 'error', '-protocol_whitelist', 'file', '-ss', String(time), '-i', file,
    '-map', `0:${stream}`, '-frames:v', '1', '-vf', "scale='min(960,iw)':-2", '-f', 'image2pipe', '-c:v', 'mjpeg', '-threads', '1', '-']);
}

export function videoSegments(duration) {
  const stride = Math.max(1, Math.ceil(duration / 12), 30);
  return Array.from({ length: Math.ceil(duration / stride) }, (_, i) =>
    ({ start: i * stride, end: Math.min(duration, (i + 1) * stride) }));
}
export function transcript(cues, start, end, limit) {
  return cues.filter(c => c.start < end && c.end > start)
    .map(c => `[${c.start.toFixed(1)} 秒] ${c.text}`).join('\n').slice(0, limit);
}
