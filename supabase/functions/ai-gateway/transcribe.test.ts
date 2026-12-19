import { describe, expect, it } from "vitest";
import { configFrom, type Database, type SettleInfo } from "./core.ts";
import { handleTranscribe, holdMicros, MAX_AUDIO_BYTES, MAX_AUDIO_SECONDS, MIN_COMPRESSED_BYTES_PER_SECOND, parseTranscribe, TRANSCRIBE_PRICES, transcribeConfig, transcribeMicros, usageOf, wavDurationSeconds, type TranscribeFetch } from "./transcribe.ts";

// No real requests and no real keys: a fake OpenAI answer and a fake database.
const ENV: Record<string, string> = { GATEWAY_ENABLED: "true", OPENAI_API_KEY: "test-o", GATEWAY_TRANSCRIBE_ENABLED: "true" };
const env = (over: Record<string, string> = {}) => (n: string) => ({ ...ENV, ...over })[n];
const config = configFrom(env());
const on = transcribeConfig(env(), config.keys);
const noSleep = async () => {};

// The first bytes of a WebM file (EBML header), then anything.
const WEBM = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, ...new Array(60).fill(7)]);
function b64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function makePcmWav(seconds: number, sampleRate = 8000, channels = 1, bitsPerSample = 8): Uint8Array {
  const align = channels * (bitsPerSample / 8);
  const byteRate = sampleRate * align;
  const dataBytes = Math.round(seconds * byteRate);
  const buf = new ArrayBuffer(44 + dataBytes);
  const out = new Uint8Array(buf);
  const view = new DataView(buf);
  out.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  view.setUint32(4, 36 + dataBytes, true);
  out.set([0x57, 0x41, 0x56, 0x45], 8); // WAVE
  out.set([0x66, 0x6d, 0x74, 0x20], 12); // fmt chunk
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, align, true);
  view.setUint16(34, bitsPerSample, true);
  out.set([0x64, 0x61, 0x74, 0x61], 36); // data
  view.setUint32(40, dataBytes, true);
  return out;
}
const ANSWER = { text: "  Fix the login bug on the settings page. ", usage: { type: "tokens", input_tokens: 160, output_tokens: 12, input_token_details: { audio_tokens: 150, text_tokens: 10 } } };

function fakes(answer: unknown = ANSWER, status = 200, opts: { refuse?: string; throws?: boolean; settleFailures?: number } = {}) {
  const settled: { hold: string; outcome: string; cost: number; charged: number; input: number; info: SettleInfo }[] = [];
  const reserved: { provider: string; model: string; project: string | null; micros: number; run: unknown }[] = [];
  const sent: { url: string; auth: string; form: FormData }[] = [];
  let settleAttempts = 0;
  let remainingFailures = opts.settleFailures ?? 0;
  const db: Database = {
    reserve: async (_u, provider, model, project, micros, _pm, _a, _t, run) => {
      reserved.push({ provider, model, project, micros, run: run ?? null });
      return opts.refuse ? { ok: false, reason: opts.refuse } : { ok: true, hold_id: "h1" };
    },
    settle: async (hold, outcome, usage, cost, charged, info) => {
      settleAttempts++;
      if (remainingFailures > 0) {
        remainingFailures--;
        throw new Error("db unreachable");
      }
      settled.push({ hold, outcome, cost, charged, input: usage.input, info });
      return { settled: true, balance_micros: 5 };
    },
  };
  const fetch: TranscribeFetch = async (url, init) => {
    if (opts.throws) throw new Error("network down");
    sent.push({ url, auth: init.headers.authorization!, form: init.body });
    return { ok: status < 300, status, json: async () => answer };
  };
  return { db, fetch, settled, reserved, sent, settleAttempts: () => settleAttempts };
}

describe("voice input transcription", () => {
  it("is off unless switched on, with an OpenAI key and a model with known prices", () => {
    expect(transcribeConfig(env({ GATEWAY_TRANSCRIBE_ENABLED: "" }), config.keys)).toBeNull();
    expect(transcribeConfig(env(), {})).toBeNull();
    expect(transcribeConfig(env({ GATEWAY_TRANSCRIBE_MODEL: "whisper-unknown" }), config.keys)).toBeNull();
    expect(on).toEqual({ model: "gpt-4o-mini-transcribe", prices: TRANSCRIBE_PRICES["gpt-4o-mini-transcribe"] });
  });

  it("sends the audio to OpenAI, holds before, charges the real tokens after and returns the text", async () => {
    const f = fakes();
    const reply = await handleTranscribe("u1", { audio: b64(WEBM), mime_type: "audio/webm;codecs=opus", language: "sv", project_id: "p1" }, { config, db: f.db, fetch: f.fetch, transcribe: on });
    expect(reply).toMatchObject({ status: 200, body: { text: "Fix the login bug on the settings page.", model: "gpt-4o-mini-transcribe", balance_micros: 5 } });
    expect(f.sent[0]!.url).toBe("https://api.openai.com/v1/audio/transcriptions");
    expect(f.sent[0]!.auth).toBe("Bearer test-o");
    const file = f.sent[0]!.form.get("file") as File;
    expect(file.name).toBe("voice.webm");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(WEBM);
    expect(f.sent[0]!.form.get("model")).toBe("gpt-4o-mini-transcribe");
    expect(f.sent[0]!.form.get("language")).toBe("sv");
    expect(f.reserved[0]).toMatchObject({ provider: "openai", model: "gpt-4o-mini-transcribe", project: "p1", micros: holdMicros(on!.prices) });
    const cost = Math.ceil(150 * 3 + 10 * 1.25 + 12 * 5);
    expect(f.settled[0]).toEqual({ hold: "h1", outcome: "ok", cost, charged: cost, input: 160, info: { estimated: false, status: 200 } });
    expect((reply as { body: { charged_micros: number } }).body.charged_micros).toBe(cost);
  });

  it("costs about USD 0.003 a minute, and the hold covers the longest recording", () => {
    const prices = TRANSCRIBE_PRICES["gpt-4o-mini-transcribe"]!;
    expect(transcribeMicros(prices, { audio: 1000, text: 0, output: 0 })).toBe(3000);
    expect(holdMicros(prices)).toBeGreaterThan(transcribeMicros(prices, { audio: 2500, text: 50, output: 600 }));
    // Compressed containers without verified PCM byte rate scale the hold with byte length so low-bitrate files stay covered.
    const bigCompressed = holdMicros(prices, { byteLength: MAX_AUDIO_BYTES, durationSeconds: null });
    const maxCompressedSeconds = Math.ceil(MAX_AUDIO_BYTES / MIN_COMPRESSED_BYTES_PER_SECOND);
    expect(bigCompressed).toBeGreaterThanOrEqual(transcribeMicros(prices, { audio: maxCompressedSeconds * 25, text: 200, output: 16_384 }));
  });

  it("a cloud run's transcription counts against that run and its project", async () => {
    const f = fakes();
    const run = { id: "11111111-2222-4333-8444-555555555555", capMicros: 200_000, projectId: "cloudproj" };
    await handleTranscribe("u1", { audio: b64(WEBM), mime_type: "audio/webm", project_id: "other" }, { config, db: f.db, fetch: f.fetch, transcribe: on, run });
    expect(f.reserved[0]).toMatchObject({ project: "cloudproj", run: { id: run.id, capMicros: 200_000 } });
  });

  it("refuses when off, and anything that is not audio, before holding or sending", async () => {
    const f = fakes();
    expect((await handleTranscribe("u1", { audio: b64(WEBM), mime_type: "audio/webm" }, { config, db: f.db, fetch: f.fetch, transcribe: null })).status).toBe(503);
    for (const body of [
      {},
      { audio: b64(WEBM), mime_type: "video/webm" },
      { audio: b64(WEBM), mime_type: "audio/ogg" },
      { audio: "not base64!", mime_type: "audio/webm" },
      { audio: b64(new TextEncoder().encode("<html>hello there, not audio</html>")), mime_type: "audio/webm" },
    ]) {
      expect((await handleTranscribe("u1", body, { config, db: f.db, fetch: f.fetch, transcribe: on })).status).toBe(400);
    }
    expect(f.reserved).toHaveLength(0);
    expect(f.sent).toHaveLength(0);
  });

  it("enforces the exact decoded 4 MB limit, rejecting MAX_AUDIO_BYTES + 1", () => {
    const exact = new Uint8Array(MAX_AUDIO_BYTES);
    exact.set([0x1a, 0x45, 0xdf, 0xa3], 0);
    expect("error" in parseTranscribe({ audio: b64(exact), mime_type: "audio/webm" })).toBe(false);

    const oneOver = new Uint8Array(MAX_AUDIO_BYTES + 1);
    oneOver.set([0x1a, 0x45, 0xdf, 0xa3], 0);
    expect(parseTranscribe({ audio: b64(oneOver), mime_type: "audio/webm" })).toHaveProperty("error");
  });

  it("verifies WAV PCM headers and rejects a 160 s WAV before holding or calling OpenAI", async () => {
    const valid150 = makePcmWav(MAX_AUDIO_SECONDS, 8000, 1, 8);
    expect(wavDurationSeconds(valid150)).toBe(MAX_AUDIO_SECONDS);
    expect("error" in parseTranscribe({ audio: b64(valid150), mime_type: "audio/wav" })).toBe(false);

    // 160 s mono 8 kHz 8-bit PCM = 1,280,044 bytes (< 4 MB), but over the 150 s hold bound.
    const over160 = makePcmWav(160, 8000, 1, 8);
    expect(over160.byteLength).toBe(1_280_044);
    const f = fakes();
    const reply = await handleTranscribe("u1", { audio: b64(over160), mime_type: "audio/wav" }, { config, db: f.db, fetch: f.fetch, transcribe: on });
    expect(reply.status).toBe(400);
    expect(f.reserved).toHaveLength(0);
    expect(f.sent).toHaveLength(0);

    // Non-PCM WAV codec (e.g. GSM 6.10 = 0x31) or header without fmt/data is rejected.
    const nonPcm = makePcmWav(1, 8000, 1, 8);
    new DataView(nonPcm.buffer).setUint16(20, 0x0031, true);
    expect(parseTranscribe({ audio: b64(nonPcm), mime_type: "audio/wav" })).toHaveProperty("error");
    expect(parseTranscribe({ audio: b64(new Uint8Array([0x52, 0x49, 0x46, 0x46, ...new Array(4).fill(0), 0x57, 0x41, 0x56, 0x45, ...new Array(40).fill(0)])), mime_type: "audio/wav" })).toHaveProperty("error");
  });

  it("knows each audio format by its first bytes", () => {
    const ok = (mime: string, bytes: Uint8Array) => !("error" in parseTranscribe({ audio: b64(bytes), mime_type: mime }));
    expect(ok("audio/ogg", new Uint8Array([0x4f, 0x67, 0x67, 0x53, ...new Array(20).fill(0)]))).toBe(true);
    expect(ok("audio/mp4", new Uint8Array([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, ...new Array(20).fill(0)]))).toBe(true);
    expect(ok("audio/wav", makePcmWav(0.01, 8000, 1, 8))).toBe(true);
    expect(ok("audio/mpeg", new Uint8Array([0x49, 0x44, 0x33, ...new Array(20).fill(0)]))).toBe(true);
    expect(ok("audio/mpeg", new Uint8Array(24))).toBe(false);
  });

  it("charges nothing when there are no credits or OpenAI refuses, and marks missing usage as estimated", async () => {
    const broke = fakes(ANSWER, 200, { refuse: "no_credits" });
    expect((await handleTranscribe("u1", { audio: b64(WEBM), mime_type: "audio/webm" }, { config, db: broke.db, fetch: broke.fetch, transcribe: on })).status).toBe(402);
    expect(broke.sent).toHaveLength(0);

    const refused = fakes({ error: { message: "bad audio" } }, 400);
    expect((await handleTranscribe("u1", { audio: b64(WEBM), mime_type: "audio/webm" }, { config, db: refused.db, fetch: refused.fetch, transcribe: on })).status).toBe(502);
    expect(refused.settled[0]).toMatchObject({ outcome: "failed", charged: 0, info: { estimated: false, status: 400 } });

    const down = fakes(ANSWER, 200, { throws: true });
    expect((await handleTranscribe("u1", { audio: b64(WEBM), mime_type: "audio/webm" }, { config, db: down.db, fetch: down.fetch, transcribe: on })).status).toBe(502);
    expect(down.settled[0]).toMatchObject({ outcome: "unknown", charged: 0 });

    const noUsage = fakes({ text: "hej" });
    const reply = await handleTranscribe("u1", { audio: b64(WEBM), mime_type: "audio/webm" }, { config, db: noUsage.db, fetch: noUsage.fetch, transcribe: on });
    expect(reply.status).toBe(200);
    expect(noUsage.settled[0]).toMatchObject({ outcome: "ok", cost: holdMicros(on!.prices), info: { estimated: true, status: 200 } });
  });

  it("retries db.settle up to three times on the same hold", async () => {
    const transient = fakes(ANSWER, 200, { settleFailures: 2 });
    const okReply = await handleTranscribe("u1", { audio: b64(WEBM), mime_type: "audio/webm" }, { config, db: transient.db, fetch: transient.fetch, transcribe: on, sleep: noSleep });
    expect(okReply.status).toBe(200);
    expect(transient.settleAttempts()).toBe(3);
    expect(transient.settled).toHaveLength(1);
    expect(transient.settled[0]!.hold).toBe("h1");

    const permanent = fakes(ANSWER, 200, { settleFailures: 99 });
    const lostReply = await handleTranscribe("u1", { audio: b64(WEBM), mime_type: "audio/webm" }, { config, db: permanent.db, fetch: permanent.fetch, transcribe: on, sleep: noSleep });
    expect(lostReply.status).toBe(200);
    expect(permanent.settleAttempts()).toBe(3);
    expect(permanent.settled).toHaveLength(0);
    expect("balance_micros" in (lostReply.body as Record<string, unknown>)).toBe(false);
  });

  it("never calls OpenAI when the request signal is already aborted or aborts during reservation", async () => {
    const preAborted = new AbortController();
    preAborted.abort();
    const before = fakes();
    const r1 = await handleTranscribe("u1", { audio: b64(WEBM), mime_type: "audio/webm" }, { config, db: before.db, fetch: before.fetch, transcribe: on, signal: preAborted.signal, sleep: noSleep });
    expect(r1.status).toBe(502);
    expect(before.reserved).toHaveLength(0);
    expect(before.sent).toHaveLength(0);

    const duringReserve = new AbortController();
    const mid = fakes();
    const origReserve = mid.db.reserve;
    mid.db.reserve = async (...args) => {
      const hold = await origReserve(...args);
      duringReserve.abort();
      return hold;
    };
    const r2 = await handleTranscribe("u1", { audio: b64(WEBM), mime_type: "audio/webm" }, { config, db: mid.db, fetch: mid.fetch, transcribe: on, signal: duringReserve.signal, sleep: noSleep });
    expect(r2.status).toBe(502);
    expect(mid.sent).toHaveLength(0);
    expect(mid.reserved).toHaveLength(1);
    expect(mid.settled[0]).toMatchObject({ hold: "h1", outcome: "cancelled", cost: 0, charged: 0, info: { estimated: false, status: null } });
  });

  it("reads OpenAI's token counts, and only those", () => {
    expect(usageOf(ANSWER)).toEqual({ audio: 150, text: 10, output: 12 });
    expect(usageOf({ usage: { type: "tokens", input_tokens: 90, output_tokens: 4 } })).toEqual({ audio: 90, text: 0, output: 4 });
    expect(usageOf({ usage: { type: "duration", seconds: 12 } })).toBeNull();
    expect(usageOf({})).toBeNull();
  });
});
