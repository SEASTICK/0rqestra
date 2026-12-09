import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchVia, systemFetch, type NetFetch } from "./system-fetch";

const ok = (text: string) => new Response(text, { status: 200 });

describe("systemFetch", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("uses Electron's net.fetch when the app has one, so the computer's proxy settings apply", async () => {
    const net = vi.fn<NetFetch>(async () => ok("via net"));
    const node = vi.fn(async () => ok("via node"));
    vi.stubGlobal("fetch", node);
    const res = await fetchVia(() => net)("https://gateway.example/models", { method: "GET", headers: { authorization: "Bearer t" } });
    expect(await res.text()).toBe("via net");
    expect(net).toHaveBeenCalledWith("https://gateway.example/models", { method: "GET", headers: { authorization: "Bearer t" } });
    expect(node).not.toHaveBeenCalled();
  });

  it("falls back to Node's fetch outside Electron or before the app is ready", async () => {
    const node = vi.fn(async () => ok("via node"));
    vi.stubGlobal("fetch", node);
    expect(await (await fetchVia(() => null)("https://gateway.example/models", { method: "GET", headers: {} })).text()).toBe("via node");
    // In the test runner there is no Electron, so the app's own fetch falls back too.
    expect(await (await systemFetch("https://gateway.example/x", { method: "POST", headers: {}, body: "{}" })).text()).toBe("via node");
  });

  it("looks net up on every call, so a client made before the app was ready switches over", async () => {
    let net: NetFetch | null = null;
    vi.stubGlobal("fetch", vi.fn(async () => ok("node")));
    const f = fetchVia(() => net);
    expect(await (await f("https://a", { method: "GET", headers: {} })).text()).toBe("node");
    net = async () => ok("net");
    expect(await (await f("https://a", { method: "GET", headers: {} })).text()).toBe("net");
  });

  it("keeps a streamed body readable", async () => {
    const stream = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode("data: 1\n\n")); c.close(); } });
    const res = await fetchVia(() => async () => new Response(stream))("https://a", { method: "POST", headers: {} });
    const reader = res.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("data: 1\n\n");
  });
});
