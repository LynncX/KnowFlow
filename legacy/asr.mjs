// Pluggable ASR (Automatic Speech Recognition) engine for captionless videos (Issue #1).
// Supports three execution modes without locking into a single vendor:
//   1. Injected transcriber (tests / custom runners)
//   2. OpenAI-compatible /audio/transcriptions API (Whisper, Groq, SiliconFlow, local faster-whisper-server / whisper.cpp server)
//   3. Local Whisper CLI (ASR_CLI env or whisper-cli / whisper on PATH)
// Also accepts direct structured JSON segments or SRT/VTT payloads so offline/external
// transcripts can be imported into the exact same timestamped evidence pipeline.

import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, join } from 'node:path';
import { promisify } from 'node:util';
import { parseCaptions } from './media-tools.mjs';

const execFileAsync = promisify(execFile);
const MAX_DIRECT_AUDIO_BYTES = 24 * 1024 * 1024;

export function formatTimestampZh(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const min = Math.floor(s / 60);
  const sec = s % 60;
  return min > 0 ? `第 ${min} 分 ${sec} 秒` : `第 ${sec} 秒`;
}

export function normalizeSegments(rawSegments, duration = Infinity) {
  if (!Array.isArray(rawSegments)) return [];
  const cap = Number.isFinite(duration) && duration > 0 ? duration : Infinity;
  const out = [];
  for (const seg of rawSegments) {
    if (!seg || typeof seg !== 'object') continue;
    const text = String(seg.text ?? '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const startRaw = Number(seg.start);
    const endRaw = Number(seg.end);
    if (!Number.isFinite(startRaw) || startRaw < 0) continue;
    const start = Number(Math.min(cap, Math.max(0, startRaw)).toFixed(2));
    const endCandidate = Number.isFinite(endRaw) && endRaw > start ? endRaw : start + Math.max(2, Math.min(15, text.length * 0.25));
    const end = Number(Math.min(cap, Math.max(start + 0.2, endCandidate)).toFixed(2));
    if (start >= cap && Number.isFinite(cap)) continue;
    out.push({ start, end, text: text.slice(0, 600), source: 'asr' });
  }
  out.sort((a, b) => a.start - b.start || a.end - b.end);
  return out;
}

export function parseTranscriptPayload(payload, duration = Infinity) {
  if (typeof payload === 'string') {
    const trimmed = payload.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        return parseTranscriptPayload(JSON.parse(trimmed), duration);
      } catch {
        // Fall through to SRT/VTT caption parser.
      }
    }
    const cues = parseCaptions(trimmed);
    return normalizeSegments(cues, duration);
  }
  if (Array.isArray(payload)) {
    return normalizeSegments(payload, duration);
  }
  if (payload && typeof payload === 'object') {
    if (Array.isArray(payload.segments)) {
      return normalizeSegments(payload.segments, duration);
    }
    if (Array.isArray(payload.chunks)) {
      // HuggingFace / whisper-transformers style { timestamp: [s, e], text }
      const mapped = payload.chunks.map(c => ({
        start: Array.isArray(c.timestamp) ? c.timestamp[0] : c.start,
        end: Array.isArray(c.timestamp) ? c.timestamp[1] : c.end,
        text: c.text
      }));
      return normalizeSegments(mapped, duration);
    }
    if (typeof payload.text === 'string' && payload.text.trim()) {
      const cap = Number.isFinite(duration) && duration > 0 ? duration : 30;
      return normalizeSegments([{ start: 0, end: cap, text: payload.text }], duration);
    }
  }
  return [];
}

export function asrConfig(env = process.env) {
  const baseUrl = (env.ASR_BASE_URL || env.WHISPER_BASE_URL || (env.OPENAI_API_KEY ? 'https://api.openai.com/v1' : '')).trim().replace(/\/+$/, '');
  const apiKey = (env.ASR_API_KEY || env.WHISPER_API_KEY || env.OPENAI_API_KEY || '').trim();
  const model = (env.ASR_MODEL || env.WHISPER_MODEL || 'whisper-1').trim();
  const cli = (env.ASR_CLI || '').trim();
  const language = (env.ASR_LANGUAGE || 'zh').trim();

  if (baseUrl) {
    return { configured: true, mode: 'openai-compatible', baseUrl, apiKey, model, language, cli: '' };
  }
  if (cli) {
    return { configured: true, mode: 'local-cli', baseUrl: '', apiKey: '', model, language, cli };
  }
  return { configured: false, mode: 'none', baseUrl: '', apiKey: '', model, language, cli: '' };
}

export function asrStatus(env = process.env, customTranscriber = null) {
  if (typeof customTranscriber === 'function') {
    return { configured: true, mode: 'custom', model: 'injected' };
  }
  const cfg = asrConfig(env);
  return { configured: cfg.configured, mode: cfg.mode, model: cfg.configured ? cfg.model : '' };
}

async function extractMonoAudio(videoPath, outPath) {
  await execFileAsync('ffmpeg', [
    '-y', '-v', 'error', '-i', videoPath,
    '-vn', '-ac', '1', '-ar', '16000', '-b:a', '48k', outPath
  ], { timeout: 180_000 });
  return outPath;
}

async function transcribeViaApi(videoPath, item, cfg, options = {}) {
  const baseUrl = (options.baseUrl || cfg.baseUrl || '').trim().replace(/\/+$/, '');
  const apiKey = (options.apiKey ?? cfg.apiKey ?? '').trim();
  const model = (options.model || cfg.model || 'whisper-1').trim();
  const language = (options.language || cfg.language || 'zh').trim();
  if (!baseUrl) {
    throw Object.assign(new Error('尚未配置 ASR 服务（请设置 ASR_BASE_URL 或提供本地 ASR_CLI）。'), { status: 400 });
  }

  let workDir = '';
  let uploadPath = videoPath;
  let mime = 'audio/mpeg';
  try {
    const info = await stat(videoPath);
    if (info.size > MAX_DIRECT_AUDIO_BYTES || !/\.(mp3|wav|m4a|ogg|flac|webm)$/i.test(videoPath)) {
      workDir = await mkdtemp(join(tmpdir(), 'kf-asr-'));
      const mp3Path = join(workDir, 'audio.mp3');
      try {
        uploadPath = await extractMonoAudio(videoPath, mp3Path);
        mime = 'audio/mpeg';
      } catch (ffErr) {
        if (info.size > MAX_DIRECT_AUDIO_BYTES) {
          throw Object.assign(
            new Error('视频体积超过 24 MiB 且本机未安装 ffmpeg，无法抽取音频轨进行云端 ASR 转写。'),
            { status: 422 }
          );
        }
        uploadPath = videoPath;
        mime = extname(videoPath).toLowerCase() === '.webm' ? 'video/webm' : 'video/mp4';
      }
    }

    const bytes = await readFile(uploadPath);
    const form = new FormData();
    form.append('file', new Blob([bytes], { type: mime }), basename(uploadPath));
    form.append('model', model);
    if (language) form.append('language', language);
    form.append('response_format', 'verbose_json');
    form.append('timestamp_granularities[]', 'segment');

    const headers = {};
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const endpoint = baseUrl.endsWith('/audio/transcriptions') ? baseUrl : `${baseUrl}/audio/transcriptions`;
    const res = await fetch(endpoint, { method: 'POST', headers, body: form });
    const text = await res.text();
    if (!res.ok) {
      throw Object.assign(new Error(`ASR 接口返回错误 (${res.status})：${text.slice(0, 200)}`), { status: 502 });
    }
    const segments = parseTranscriptPayload(text, item?.duration);
    return {
      segments,
      meta: { mode: 'openai-compatible', model, language, createdAt: Date.now() }
    };
  } finally {
    if (workDir) await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function transcribeViaCli(videoPath, item, cfg, options = {}) {
  const cli = options.cli || cfg.cli;
  const language = (options.language || cfg.language || 'zh').trim();
  const workDir = await mkdtemp(join(tmpdir(), 'kf-asr-cli-'));
  try {
    let audioPath = videoPath;
    try {
      audioPath = await extractMonoAudio(videoPath, join(workDir, 'audio.wav'));
    } catch {
      audioPath = videoPath;
    }
    const args = [audioPath, '--output_dir', workDir, '--output_format', 'json'];
    if (language) args.push('--language', language);
    if (cfg.model && cfg.model !== 'whisper-1') args.push('--model', cfg.model);
    await execFileAsync(cli, args, { timeout: 600_000 });
    const stem = basename(audioPath, extname(audioPath));
    const jsonRaw = await readFile(join(workDir, `${stem}.json`), 'utf8');
    const segments = parseTranscriptPayload(jsonRaw, item?.duration);
    return {
      segments,
      meta: { mode: 'local-cli', model: cfg.model || cli, language, createdAt: Date.now() }
    };
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

export function createTranscriber(env = process.env) {
  const cfg = asrConfig(env);
  return async function transcribe(videoPath, item, options = {}) {
    if (options.baseUrl || cfg.mode === 'openai-compatible') {
      return transcribeViaApi(videoPath, item, cfg, options);
    }
    if (options.cli || cfg.mode === 'local-cli') {
      return transcribeViaCli(videoPath, item, cfg, options);
    }
    throw Object.assign(
      new Error('尚未配置语音转写服务。请配置 ASR_BASE_URL / ASR_API_KEY（兼容 Whisper / Groq / 本地 faster-whisper-server），或直接上传转写文本/JSON 片段。'),
      { status: 400 }
    );
  };
}
