// Voice input in the chat, like ChatGPT, Claude and Gemini: record with the microphone, then the speech is turned
// into text in the message box, where it can be edited before sending. This file holds the parts without React:
// the recorder (getUserMedia + MediaRecorder, with a level meter), the error messages, and the step that hands the
// recording to the transcriber. The transcriber is `window.orqestra.speech.transcribe`; until the app offers one,
// the microphone button is not shown (VoiceInput.jsx).

export const MAX_RECORDING_MS = 2 * 60 * 1000;
export const MIN_RECORDING_MS = 400;
// Two minutes of Opus is about 1 MB; 4 MB matches the speech-to-text gateway and IPC limit.
export const MAX_AUDIO_BYTES = 4 * 1024 * 1024;
export const TRANSCRIBE_TIMEOUT_MS = 60 * 1000;
// Holding the button at least this long records only while it is held (push to talk); a shorter press toggles.
export const HOLD_MS = 450;

const MESSAGES = {
  unsupported: 'Voice input does not work here.',
  denied: 'Microphone access is blocked. Allow it for Orqestra in your system or browser settings, then try again.',
  denied_mac: 'Microphone access is off for Orqestra. Turn it on in System Settings → Privacy & Security → Microphone, then try again.',
  denied_windows: 'Microphone access is off. Turn on "Let desktop apps access your microphone" in Windows Settings → Privacy & security → Microphone, then try again.',
  no_mic: 'No microphone was found. Connect one and try again.',
  busy: 'The microphone could not be started. Another app may be using it.',
  short: 'The recording was too short. Hold the button a little longer, or tap once to start and again to stop.',
  too_large: 'The recording is too long to turn into text.',
  empty: 'No speech was heard. Try again.',
  timeout: 'Turning the recording into text took too long.',
  transcribe: 'Could not turn the recording into text.',
};
// The recording is kept for these, so Retry sends it again instead of asking the person to speak again.
const RETRYABLE = new Set(['timeout', 'transcribe']);

export function voiceError(code, cause) {
  const reason = code === 'transcribe' ? cleanReason(cause) : '';
  const error = new Error(reason ? `${MESSAGES[code]} ${reason}` : (MESSAGES[code] || MESSAGES.transcribe));
  return Object.assign(error, { code, retry: RETRYABLE.has(code) });
}

function cleanReason(cause) {
  const text = String(cause?.message || cause || '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '').trim();
  if (!text) return '';
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

// getUserMedia's errors, by their DOMException name.
export function micError(error) {
  switch (error?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
    case 'PermissionDeniedError':
      return voiceError('denied', error);
    case 'NotFoundError':
    case 'OverconstrainedError':
    case 'DevicesNotFoundError':
      return voiceError('no_mic', error);
    default:
      return voiceError('busy', error);
  }
}

const TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
export function pickMimeType(isSupported) {
  for (const type of TYPES) {
    try { if (isSupported(type)) return type; } catch { /* try the next one */ }
  }
  return '';
}

// 0 (silence) to 1 (loud speech), from one frame of samples between -1 and 1.
export function levelOf(samples) {
  if (!samples?.length) return 0;
  let sum = 0;
  for (const s of samples) sum += s * s;
  return Math.min(1, Math.sqrt(Math.sqrt(sum / samples.length)) * 1.6);
}

export function formatElapsed(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

// The text goes where the cursor is (replacing a selection), with a space on either side when the words would
// otherwise run together. Returns the new value and where the cursor goes: right after the inserted text.
export function insertAtCursor(value, start, end, text) {
  const v = String(value ?? '');
  const from = Math.max(0, Math.min(Number.isInteger(start) ? start : v.length, v.length));
  const to = Math.max(from, Math.min(Number.isInteger(end) ? end : from, v.length));
  const before = v.slice(0, from);
  const after = v.slice(to);
  const lead = before && !/\s$/.test(before) ? ' ' : '';
  const trail = after && !/^[\s.,!?;:]/.test(after) ? ' ' : '';
  const head = before + lead + text;
  return { value: head + trail + after, caret: head.length };
}

export const releaseStops = (heldMs) => heldMs >= HOLD_MS;

// The transcriber the app offers, or null when there is none (the button is then hidden).
export function transcriberFrom(api) {
  const transcribe = api?.speech?.transcribe;
  return typeof transcribe === 'function' ? (request) => transcribe(request) : null;
}

// Whether the button is shown: a transcriber that says it is ready (Orqestra AI with voice input switched on).
export async function speechReady(api) {
  if (!transcriberFrom(api)) return false;
  if (typeof api.speech.status !== 'function') return true;
  try {
    return (await api.speech.status())?.ready === true;
  } catch {
    return false;
  }
}

// The system's own microphone setting (main/speech/microphone.ts), asked before recording so the message can say
// where to turn it on. The web version and Linux answer "unknown" or nothing; recording is then simply tried.
export async function systemAccessError(api, platform) {
  const ask = api?.speech?.microphoneAccess;
  if (typeof ask !== 'function') return null;
  let access;
  try { access = await ask(); } catch { return null; }
  if (access !== 'denied' && access !== 'restricted') return null;
  return voiceError(/Mac/i.test(platform || '') ? 'denied_mac' : /Win/i.test(platform || '') ? 'denied_windows' : 'denied');
}

export function createRecorder({ mediaDevices, MediaRecorderImpl, AudioContextImpl, now = () => Date.now(), checkAccess = async () => null }) {
  let stream = null;
  let recorder = null;
  let context = null;
  let analyser = null;
  let frame = null;
  let chunks = [];
  let startedAt = 0;
  let mimeType = '';

  const release = () => {
    for (const track of stream?.getTracks?.() || []) {
      try { track.stop(); } catch { /* already stopped */ }
    }
    stream = null;
    const ctx = context;
    context = null;
    if (ctx) Promise.resolve().then(() => ctx.close?.()).catch(() => {});
    analyser = null;
  };

  return {
    async start() {
      if (!mediaDevices?.getUserMedia || !MediaRecorderImpl) throw voiceError('unsupported');
      const blocked = await checkAccess();
      if (blocked) throw blocked;
      try {
        stream = await mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      } catch (error) {
        throw micError(error);
      }
      try {
        mimeType = pickMimeType((type) => MediaRecorderImpl.isTypeSupported?.(type));
        recorder = new MediaRecorderImpl(stream, mimeType ? { mimeType } : undefined);
        chunks = [];
        recorder.ondataavailable = (event) => { if (event.data?.size) chunks.push(event.data); };
        recorder.start(250);
        startedAt = now();
      } catch (error) {
        recorder = null;
        release();
        throw voiceError('busy', error);
      }
      // The level meter is a nicety: recording goes on without it.
      if (AudioContextImpl) {
        try {
          const ctx = new AudioContextImpl();
          context = ctx;
          analyser = ctx.createAnalyser();
          analyser.fftSize = 512;
          ctx.createMediaStreamSource(stream).connect(analyser);
          frame = new Float32Array(analyser.fftSize);
        } catch {
          analyser = null;
        }
      }
    },
    level() {
      if (!analyser || !frame) return 0;
      analyser.getFloatTimeDomainData(frame);
      return levelOf(frame);
    },
    elapsed() {
      return startedAt ? now() - startedAt : 0;
    },
    stop() {
      return new Promise((resolve, reject) => {
        const rec = recorder;
        if (!rec) { reject(voiceError('busy')); return; }
        const durationMs = now() - startedAt;
        const type = rec.mimeType || mimeType || 'audio/webm';
        rec.onstop = () => {
          const blob = new Blob(chunks, { type });
          recorder = null;
          chunks = [];
          release();
          resolve({ blob, mimeType: type, durationMs });
        };
        try {
          rec.stop();
        } catch (error) {
          recorder = null;
          release();
          reject(voiceError('busy', error));
        }
      });
    },
    // Stops without keeping anything.
    cancel() {
      const rec = recorder;
      recorder = null;
      chunks = [];
      if (rec) {
        rec.ondataavailable = null;
        rec.onstop = null;
        try { if (rec.state !== 'inactive') rec.stop(); } catch { /* stopping anyway */ }
      }
      release();
    },
  };
}

// Hands a finished recording to the transcriber and returns the text. Errors carry a `code` (voiceError).
export async function transcribeRecording(transcribe, recording, { timeoutMs = TRANSCRIBE_TIMEOUT_MS, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  if (recording.durationMs < MIN_RECORDING_MS) throw voiceError('short');
  if (!recording.blob.size) throw voiceError('empty');
  if (recording.blob.size > MAX_AUDIO_BYTES) throw voiceError('too_large');
  const audio = new Uint8Array(await recording.blob.arrayBuffer());
  let timer = null;
  const timeout = new Promise((_, reject) => { timer = setTimer(() => reject(voiceError('timeout')), timeoutMs); });
  try {
    const result = await Promise.race([transcribe({ audio, mimeType: recording.mimeType, durationMs: recording.durationMs }), timeout]);
    const text = String((typeof result === 'string' ? result : result?.text) ?? '').trim();
    if (!text) throw voiceError('empty');
    return text;
  } catch (error) {
    if (error?.code && MESSAGES[error.code]) throw error;
    throw voiceError('transcribe', error);
  } finally {
    clearTimer(timer);
  }
}
