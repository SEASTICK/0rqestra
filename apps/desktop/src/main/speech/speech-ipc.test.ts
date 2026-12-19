import { describe, expect, it, vi } from "vitest";
import { MAX_SPEECH_BYTES, speechStatus, transcribeSpeech, type Transcriber } from "./speech-ipc.js";

vi.mock("electron", () => ({ ipcMain: { handle: vi.fn() } }));

// A fake transcriber in place of Orqestra AI: no network, no real audio.
function fake(over: Partial<Transcriber> = {}) {
  const calls: { bytes: number; mimeType: string; opts: unknown }[] = [];
  const ai: Transcriber = {
    transcriptionReady: () => true,
    refresh: async () => undefined,
    transcribe: async (audio, mimeType, opts) => { calls.push({ bytes: audio.length, mimeType, opts }); return { text: "hello" }; },
    ...over,
  };
  return { ai, calls };
}

describe("speech status", () => {
  it("is ready only with Orqestra AI that has voice input switched on", async () => {
    expect(await speechStatus(null)).toEqual({ ready: false });
    expect(await speechStatus(fake({ transcriptionReady: () => false }).ai)).toEqual({ ready: false });
    expect(await speechStatus(fake().ai)).toEqual({ ready: true });
    expect(await speechStatus(fake({ refresh: async () => { throw new Error("offline"); } }).ai)).toEqual({ ready: true });
  });
});

describe("transcribeSpeech", () => {
  it("passes the recording on and returns the text", async () => {
    const f = fake();
    expect(await transcribeSpeech(f.ai, { audio: new Uint8Array([1, 2, 3]), mimeType: "audio/webm;codecs=opus", language: "sv" })).toEqual({ text: "hello" });
    expect(f.calls).toEqual([{ bytes: 3, mimeType: "audio/webm;codecs=opus", opts: { language: "sv" } }]);
  });

  it("refuses what is not a recording, before anything is sent", async () => {
    const f = fake();
    for (const bad of [null, {}, { audio: "abc", mimeType: "audio/webm" }, { audio: new Uint8Array(), mimeType: "audio/webm" }, { audio: new Uint8Array([1]), mimeType: "text/html" }]) {
      await expect(transcribeSpeech(f.ai, bad)).rejects.toThrow("could not be read");
    }
    await expect(transcribeSpeech(f.ai, { audio: new Uint8Array(MAX_SPEECH_BYTES + 1), mimeType: "audio/webm" })).rejects.toThrow("too long");
    expect(f.calls).toHaveLength(0);
  });

  it("passes on the gateway's own message when it refuses", async () => {
    const f = fake({ transcribe: async () => ({ error: "Not enough Orqestra AI left to turn speech into text.", code: "no_credits" }) });
    await expect(transcribeSpeech(f.ai, { audio: new Uint8Array([1]), mimeType: "audio/webm" })).rejects.toThrow("Not enough Orqestra AI left");
    await expect(transcribeSpeech(null, { audio: new Uint8Array([1]), mimeType: "audio/webm" })).rejects.toThrow("needs Orqestra AI");
  });
});
