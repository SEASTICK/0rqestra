import { ipcMain, type IpcMainInvokeEvent } from "electron";

// Voice input in the chat (ui/VoiceInput.jsx): whether speech can be turned into text, and doing it. The window
// cannot reach the network itself (its CSP has connect-src 'none'), so the recording comes here and goes on to
// Orqestra AI's gateway. Nothing is kept: the audio exists only for the one request.
export interface Transcriber {
  transcriptionReady(): boolean;
  refresh(): Promise<void>;
  transcribe(audio: Uint8Array, mimeType: string, opts?: { language?: string }): Promise<{ text: string } | { error: string; code: string }>;
}

export const MAX_SPEECH_BYTES = 4 * 1024 * 1024;
const MIME = /^audio\/[a-z0-9.+-]{1,40}(;\s*codecs=[a-z0-9.,+-]{1,40})?$/i;
const LANGUAGE = /^[a-z]{2}$/;

export async function speechStatus(ai: Transcriber | null): Promise<{ ready: boolean }> {
  if (!ai) return { ready: false };
  await ai.refresh().catch(() => undefined);
  return { ready: ai.transcriptionReady() };
}

export async function transcribeSpeech(ai: Transcriber | null, request: unknown): Promise<{ text: string }> {
  if (!ai) throw new Error("Voice input needs Orqestra AI.");
  const r = (request ?? {}) as Record<string, unknown>;
  const audio = r.audio instanceof Uint8Array ? r.audio : null;
  const mimeType = typeof r.mimeType === "string" && MIME.test(r.mimeType) ? r.mimeType : null;
  if (!audio || !audio.length || !mimeType) throw new Error("The recording could not be read.");
  if (audio.length > MAX_SPEECH_BYTES) throw new Error("The recording is too long to turn into text.");
  const language = typeof r.language === "string" && LANGUAGE.test(r.language) ? r.language : undefined;
  const result = await ai.transcribe(audio, mimeType, language ? { language } : {});
  if ("error" in result) throw new Error(result.error);
  return { text: result.text };
}

export function registerSpeechIpc(isTrusted: (event: IpcMainInvokeEvent) => boolean, ai: Transcriber | null): void {
  const guard = (event: IpcMainInvokeEvent) => { if (!isTrusted(event)) throw new Error("Rejected IPC from an untrusted sender."); };
  ipcMain.handle("speech:status", (event) => { guard(event); return speechStatus(ai); });
  ipcMain.handle("speech:transcribe", (event, request: unknown) => { guard(event); return transcribeSpeech(ai, request); });
}
