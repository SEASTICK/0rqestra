import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CanvasClient, canvasBase, htmlToText, nextLink, safeName, validToken, type Fetch } from "./canvas";

const BASE = "https://chalmers.instructure.com";
const TOKEN = "1234~abcdefghijklmnopqrstuvwxyz";
let dir = "";
afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

// A small Canvas: one course whose Files page is closed, so one file is found through its modules.
function fakeCanvas(opts: { filesForbidden?: boolean } = {}) {
  const seen: { url: string; auth: string | null }[] = [];
  const json = (data: unknown, link: string | null = null) => ({ status: 200, ok: true, headers: { get: (h: string) => (h.toLowerCase() === "link" ? link : null) }, json: async () => data, text: async () => JSON.stringify(data), arrayBuffer: async () => new ArrayBuffer(0) });
  const fetchFn: Fetch = async (url, init) => {
    seen.push({ url, auth: init?.headers?.Authorization ?? null });
    const u = url.replace(BASE, "");
    if (u.startsWith("/api/v1/users/self")) return json({ name: "Philip S", short_name: "Philip" });
    if (u.startsWith("/api/v1/courses?")) return json([{ id: 7, name: "Tillverkningsteknik", course_code: "MTS", term: { name: "HT26" } }]);
    if (u.startsWith("/api/v1/courses/7/folders")) return opts.filesForbidden ? { ...json({}), status: 403, ok: false } : json([{ id: 1, full_name: "course files/Föreläsningar" }]);
    if (u === "/api/v1/courses/7/files/13") return json({ id: 13, display_name: "Lab-PM.pdf", size: 4 });
    if (u === "/api/v1/courses/7/files?page=2") return json([{ id: 12, display_name: "../../evil.pdf", size: 3, folder_id: 1 }]);
    if (u.startsWith("/api/v1/courses/7/files")) return opts.filesForbidden ? { ...json({}), status: 403, ok: false } : json([{ id: 11, display_name: "F1.pdf", size: 5, folder_id: 1 }], `<${BASE}/api/v1/courses/7/files?page=2>; rel="next"`);
    if (u === "/api/v1/courses/7/files?page=2") return json([{ id: 12, display_name: "../../evil.pdf", size: 3, folder_id: 1 }]);
    if (u.startsWith("/api/v1/courses/7/modules")) return json([{ name: "Vecka 1", items: [{ type: "File", content_id: 13, url: `${BASE}/api/v1/courses/7/files/13` }, { type: "Page", content_id: 99 }] }]);
    if (u === "/api/v1/courses/7/files/13") return json({ id: 13, display_name: "Lab-PM.pdf", size: 4 });
    if (u.startsWith("/api/v1/courses/7/assignments?")) return json([{ id: 21, name: "Rapport 1", description: "<p>Skriv</p>" }]);
    if (u === "/api/v1/courses/7/assignments/21") return json({ name: "Rapport 1", due_at: "2026-12-10T22:59:00Z", points_possible: 10, description: "<h2>Uppgift</h2><p>Skriv en rapport &amp; lämna in.</p><ul><li>Max 10 sidor</li></ul>" });
    const m = /^\/api\/v1\/files\/(\d+)$/.exec(u);
    if (m) return json({ id: Number(m[1]), url: `${BASE}/files/${m[1]}/download?verifier=x` });
    if (u.startsWith("/files/")) return { status: 302, ok: false, headers: { get: (h: string) => (h.toLowerCase() === "location" ? "https://inst-fs-eu.inscloudgate.net/blob?token=signed" : null) }, json: async () => ({}), text: async () => "", arrayBuffer: async () => new ArrayBuffer(0) };
    if (url.startsWith("https://inst-fs-eu.inscloudgate.net/")) return { status: 200, ok: true, headers: { get: () => "4" }, json: async () => ({}), text: async () => "", arrayBuffer: async () => new TextEncoder().encode("%PDF").buffer as ArrayBuffer };
    return { ...json({}), status: 404, ok: false };
  };
  return { fetchFn, seen };
}

describe("Canvas", () => {
  it("normalises the address and checks the token's shape", () => {
    expect(canvasBase("chalmers.instructure.com/")).toBe(BASE);
    expect(canvasBase("https://Chalmers.Instructure.com/courses/1")).toBe(BASE);
    expect(() => canvasBase("http://chalmers.instructure.com")).toThrow(/https/);
    expect(() => canvasBase("https://a:b@x.com")).toThrow();
    expect(validToken(` ${TOKEN} `)).toBe(TOKEN);
    expect(() => validToken("short")).toThrow(/access token/);
  });

  it("follows Canvas' pages only on the same Canvas, and makes safe names and readable text", () => {
    expect(nextLink(`<${BASE}/x?page=2>; rel="next", <${BASE}/x?page=9>; rel="last"`, BASE)).toBe(`${BASE}/x?page=2`);
    expect(nextLink(`<https://evil.com/x>; rel="next"`, BASE)).toBeNull();
    expect(safeName("../../evil.pdf")).toBe(".._.._evil.pdf".replace(/^\.+/, ""));
    expect(safeName("CON")).toBe("file");
    expect(htmlToText("<h2>Uppgift</h2><p>A &amp; B</p><ul><li>Ett</li></ul>")).toBe("## Uppgift\nA & B\n\n- Ett");
  });

  it("lists a course's files, pages and all, plus files only in modules and the assignments", async () => {
    const { fetchFn } = fakeCanvas();
    const c = new CanvasClient(BASE, TOKEN, fetchFn);
    expect(await c.me()).toEqual({ name: "Philip" });
    expect(await c.courses()).toEqual([{ id: 7, name: "Tillverkningsteknik", code: "MTS", term: "HT26" }]);
    const items = await c.items(7);
    expect(items.map((i) => [i.key, i.name, i.folder])).toEqual([
      ["file:11", "F1.pdf", "Föreläsningar"], ["file:12", "../../evil.pdf", "Föreläsningar"], ["file:13", "Lab-PM.pdf", "Vecka 1"], ["assignment:21", "Rapport 1", "Assignments"],
    ]);
  });

  it("still finds module files when the Files page is closed to students", async () => {
    const { fetchFn } = fakeCanvas({ filesForbidden: true });
    expect((await new CanvasClient(BASE, TOKEN, fetchFn).items(7)).map((i) => i.key)).toEqual(["file:13", "assignment:21"]);
  });

  it("saves the chosen files and assignments inside the project, and never sends the token to the file storage", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-canvas-"));
    const { fetchFn, seen } = fakeCanvas();
    const r = await new CanvasClient(BASE, TOKEN, fetchFn).download(7, "Tillverkningsteknik", ["file:11", "file:12", "assignment:21"], dir);
    expect(r.failed).toEqual([]);
    expect(r.saved.sort()).toEqual(["canvas/Tillverkningsteknik/Assignments/Rapport 1.md", "canvas/Tillverkningsteknik/Föreläsningar/.._.._evil.pdf".replace("/.._", "/_"), "canvas/Tillverkningsteknik/Föreläsningar/F1.pdf"].sort());
    expect(fs.readFileSync(path.join(dir, "canvas/Tillverkningsteknik/Föreläsningar/F1.pdf"), "utf8")).toBe("%PDF");
    const md = fs.readFileSync(path.join(dir, "canvas/Tillverkningsteknik/Assignments/Rapport 1.md"), "utf8");
    expect(md).toContain("# Rapport 1\nDue: 2026-12-10T22:59:00Z\nPoints: 10");
    expect(md).toContain("## Uppgift\nSkriv en rapport & lämna in.\n\n- Max 10 sidor");
    const storage = seen.filter((s) => !s.url.startsWith(BASE));
    expect(storage.length).toBeGreaterThan(0);
    expect(storage.every((s) => s.auth === null)).toBe(true);
    expect(seen.filter((s) => s.url.startsWith(BASE)).every((s) => s.auth === `Bearer ${TOKEN}`)).toBe(true);
  });
});
