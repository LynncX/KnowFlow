// Lightweight voice input controller for desktop Chrome & Android browsers (Issue #7).
// Uses standard Web Speech API (zero external dependencies) with graceful fallback to typing
// when unsupported, offline, or microphone permission is denied.

const ERROR_MESSAGES = {
  'not-allowed': '未授予麦克风权限，请继续使用文字输入。',
  'service-not-allowed': '浏览器阻止了语音识别服务，请使用文字输入。',
  'audio-capture': '未检测到可用麦克风，请检查设备权限或改用文字输入。',
  'network': '当前网络不可用，语音转写需联网，已切换为文字输入。',
  'no-speech': '未检测到说话声音，请按住重试或直接打字。',
  'aborted': ''
};

export function getSpeechRecognitionCtor(win = globalThis) {
  return win?.SpeechRecognition || win?.webkitSpeechRecognition || null;
}

export function isVoiceSupported(win = globalThis) {
  return Boolean(getSpeechRecognitionCtor(win));
}

export function formatVoiceError(code) {
  if (Object.hasOwn(ERROR_MESSAGES, code)) return ERROR_MESSAGES[code];
  return '语音转写暂不可用，请直接使用文字输入。';
}

/**
 * Create a reusable voice recognizer session.
 * Returns { supported, isListening, start, stop, toggle }.
 */
export function createVoiceInput({
  lang = 'zh-CN',
  win = globalThis,
  onStart = () => {},
  onInterim = () => {},
  onResult = () => {},
  onEnd = () => {},
  onError = () => {}
} = {}) {
  const Ctor = getSpeechRecognitionCtor(win);
  let rec = null;
  let active = false;
  let finalText = '';

  function start() {
    if (!Ctor) {
      onError('当前浏览器不支持语音输入，请直接打字。');
      return false;
    }
    if (win?.navigator && win.navigator.onLine === false) {
      onError(ERROR_MESSAGES.network);
      return false;
    }
    if (active) return true;

    finalText = '';
    rec = new Ctor();
    rec.lang = lang;
    rec.continuous = false;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onstart = () => {
      active = true;
      onStart();
    };
    rec.onresult = event => {
      let interim = '';
      let finalized = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const chunk = event.results[i]?.[0]?.transcript ?? '';
        if (event.results[i].isFinal) finalized += chunk;
        else interim += chunk;
      }
      if (finalized) finalText += finalized;
      const preview = (finalText + interim).trim();
      if (preview) onInterim(preview);
    };
    rec.onerror = event => {
      const msg = formatVoiceError(event?.error || '');
      if (msg) onError(msg);
    };
    rec.onend = () => {
      active = false;
      const transcript = finalText.trim();
      finalText = '';
      rec = null;
      if (transcript) {
        onResult({ transcript, rawTranscript: transcript, source: 'voice' });
      }
      onEnd();
    };

    try {
      rec.start();
      return true;
    } catch {
      active = false;
      rec = null;
      onError('无法启动语音识别，请改用文字输入。');
      return false;
    }
  }

  function stop() {
    if (rec && active) {
      try { rec.stop(); } catch {}
    }
  }

  function toggle() {
    if (active) { stop(); return false; }
    return start();
  }

  return {
    supported: Boolean(Ctor),
    isListening: () => active,
    start,
    stop,
    toggle
  };
}

/**
 * Bind a button for both "hold to speak" (pointerdown -> pointerup) and quick click toggle.
 */
export function bindHoldToSpeak(button, options) {
  if (!button) return null;
  const controller = createVoiceInput({
    ...options,
    onStart() {
      button.classList.add('recording');
      button.setAttribute('aria-pressed', 'true');
      options.onStart?.();
    },
    onEnd() {
      button.classList.remove('recording');
      button.setAttribute('aria-pressed', 'false');
      options.onEnd?.();
    }
  });

  if (!controller.supported) {
    button.title = '当前浏览器不支持语音输入，请直接打字';
    button.dataset.voiceUnsupported = '1';
  }

  let downAt = 0;
  button.addEventListener('pointerdown', e => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    downAt = Date.now();
    if (!controller.isListening()) controller.start();
  });
  const release = () => {
    if (!downAt) return;
    const heldMs = Date.now() - downAt;
    downAt = 0;
    // If held >= 350ms, treat as hold-to-speak and stop on release; short tap stays open until speech ends or tapped again.
    if (heldMs >= 350 && controller.isListening()) {
      controller.stop();
    }
  };
  button.addEventListener('pointerup', release);
  button.addEventListener('pointercancel', release);
  return controller;
}
