import { createHash as nodeHash } from "node:crypto";
import nodePath from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

// A localStorage for the virtual file system, installed before it loads.
class MemoryStorage {
  private readonly map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  key(i: number): string | null {
    return [...this.map.keys()][i] ?? null;
  }
  getItem(k: string): string | null {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.map.set(k, String(v));
  }
  removeItem(k: string): void {
    this.map.delete(k);
  }
}

async function fresh(storage = new MemoryStorage()) {
  vi.resetModules();
  vi.stubGlobal("localStorage", storage);
  const fs = (await import("./fs")).default;
  return { fs, storage };
}

describe("virtual file system", () => {
  beforeEach(() => vi.unstubAllGlobals());

  it("writes, reads, lists, renames and removes files", async () => {
    const { fs } = await fresh();
    fs.mkdirSync("/web/userData/chats", { recursive: true });
    fs.writeFileSync("/web/userData/chats/a.json", JSON.stringify({ hello: "world" }));
    expect(JSON.parse(fs.readFileSync("/web/userData/chats/a.json", "utf8") as string)).toEqual({ hello: "world" });
    expect(fs.readdirSync("/web/userData/chats")).toEqual(["a.json"]);
    fs.renameSync("/web/userData/chats/a.json", "/web/userData/chats/b.json");
    expect(fs.existsSync("/web/userData/chats/a.json")).toBe(false);
    expect(fs.statSync("/web/userData/chats/b.json")!.isFile()).toBe(true);
    fs.rmSync("/web/userData/chats", { recursive: true });
    expect(fs.existsSync("/web/userData/chats/b.json")).toBe(false);
  });

  it("refuses what Node refuses", async () => {
    const { fs } = await fresh();
    expect(() => fs.readFileSync("/nope.txt")).toThrow(/ENOENT/);
    expect(() => fs.writeFileSync("/no/such/dir/file.txt", "x")).toThrow(/ENOENT/);
    fs.mkdirSync("/d");
    fs.writeFileSync("/d/f", "x");
    expect(() => fs.rmSync("/d")).toThrow(/ENOTEMPTY/);
    expect(() => fs.writeFileSync("/d/f", "y", { flag: "wx" })).toThrow(/EEXIST/);
    expect(() => fs.symlinkSync()).toThrow(/desktop only/);
  });

  it("keeps files across a reload of the page", async () => {
    const storage = new MemoryStorage();
    const first = await fresh(storage);
    first.fs.mkdirSync("/web/userData/teams", { recursive: true });
    first.fs.writeFileSync("/web/userData/teams/session.bin", new Uint8Array([1, 2, 3, 250]));
    const second = await fresh(storage);
    expect([...(second.fs.readFileSync("/web/userData/teams/session.bin") as Uint8Array)]).toEqual([1, 2, 3, 250]);
    expect(second.fs.readdirSync("/web/userData")).toContain("teams");
  });
});

describe("path", () => {
  it("follows Node's POSIX rules", async () => {
    const path = (await import("./path")).default as unknown as typeof nodePath.posix;
    for (const args of [["/a", "b", "../c"], ["a", "", "b/"], ["/a/./b", ".."]]) expect(path.join(...args)).toBe(nodePath.posix.join(...args));
    expect(path.resolve("/a/b", "../c", "d")).toBe(nodePath.posix.resolve("/a/b", "../c", "d"));
    expect(path.relative("/a/b/c", "/a/d")).toBe(nodePath.posix.relative("/a/b/c", "/a/d"));
    expect(path.dirname("/a/b/c.txt")).toBe("/a/b");
    expect(path.basename("/a/b/c.txt", ".txt")).toBe("c");
    expect(path.extname("/a/b/c.tar.gz")).toBe(".gz");
  });
});

describe("Buffer and crypto", () => {
  it("encodes like Node's Buffer", async () => {
    const { Buffer: WebBuffer } = await import("./buffer");
    const text = "Orqestra ✓ åäö";
    for (const enc of ["base64", "base64url", "hex", "utf8"] as const) {
      expect(WebBuffer.from(text).toString(enc)).toBe(Buffer.from(text).toString(enc));
      expect(WebBuffer.from(Buffer.from(text).toString(enc), enc).toString()).toBe(text);
    }
    expect(WebBuffer.concat([WebBuffer.from("ab"), WebBuffer.from("cd")]).toString()).toBe("abcd");
    expect(WebBuffer.byteLength("åäö")).toBe(Buffer.byteLength("åäö"));
  });

  it("hashes like node:crypto", async () => {
    const crypto = await import("./crypto");
    expect(crypto.createHash("sha256").update("abc").digest("hex")).toBe(nodeHash("sha256").update("abc").digest("hex"));
    expect(crypto.createHash("sha512").update("abc").digest("base64")).toBe(nodeHash("sha512").update("abc").digest("base64"));
    expect(crypto.randomBytes(16)).toHaveLength(16);
  });
});

describe("Electron in the page", () => {
  it("answers invoke through the handler and reaches the window's listeners", async () => {
    vi.resetModules();
    vi.stubGlobal("localStorage", new MemoryStorage());
    const electron = await import("./electron");
    const seen: unknown[] = [];
    electron.ipcRenderer.on("chat:event", (_e, message) => seen.push(message));
    electron.ipcMain.handle("chat:send", (event, payload) => {
      // Main-process code sends only to the window that asked (chat-ipc.ts compares these two).
      const window = electron.BrowserWindow.getAllWindows()[0]!;
      expect(window.webContents).toBe(event.sender);
      event.sender.send("chat:event", { got: payload });
      return { ok: true };
    });
    const input = { text: "hi" };
    await expect(electron.ipcRenderer.invoke("chat:send", input)).resolves.toEqual({ ok: true });
    await new Promise((r) => setTimeout(r, 0));
    expect(seen).toEqual([{ got: { text: "hi" } }]);
    // A copy crosses, as in Electron: the window's object is never shared with "main".
    expect((seen[0] as { got: unknown }).got).not.toBe(input);
  });

  it("says that a feature without a handler needs the desktop app", async () => {
    vi.resetModules();
    vi.stubGlobal("localStorage", new MemoryStorage());
    const electron = await import("./electron");
    await expect(electron.ipcRenderer.invoke("folders:choose")).rejects.toThrow(/desktop app/);
  });
});
