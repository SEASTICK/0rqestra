import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { Product } from "../preview/products";
import { sharedProductsFor } from "./shared-products";

const S = "30000000-0000-4000-8000-000000000002";
const local: Product[] = [{ id: "p1", folder: "a", entry: "a/index.html", name: "A", kind: "web", files: ["a/index.html"], updatedAt: 1 }];

describe("the tree's products for a local project", () => {
  it("keeps exactly the products of the folder for a project that is not shared, and never asks the shared list", async () => {
    let asked = 0;
    const f = sharedProductsFor({ products: () => (asked++, Promise.resolve([])) }, () => null);
    expect(await f("local-1", local)).toBe(local);
    expect(asked).toBe(0);
  });

  it("asks the shared list, for the shared project this one is linked to, when it is shared", async () => {
    const seen: [string, Product[]][] = [];
    const merged = [...local, { ...local[0]!, id: "artifact:x" }];
    const f = sharedProductsFor({ products: (id, l) => (seen.push([id as string, l]), Promise.resolve(merged)) }, (id) => (id === "local-1" ? { sharedProjectId: S } : null));
    expect(await f("local-1", local)).toBe(merged);
    expect(seen).toEqual([[S, local]]);
    expect(await f("local-2", local)).toBe(local);
  });
});

// A cloud project's files live in its cloud workspace, not in the app's own folder, where local apps are looked for.
describe("a server app in a cloud project's workspace", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-cloud-copy-"));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, "public"));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "lobby", scripts: { start: "node server.mjs" } }));
  fs.writeFileSync(path.join(dir, "server.mjs"), "");
  fs.writeFileSync(path.join(dir, "public", "index.html"), "<title>Lobby</title>");

  const listed = async (folder: Product[], cloud: string | null = dir, kind: "managed" | "remote" = "managed") => {
    let sent: Product[] = [];
    const f = sharedProductsFor({ products: (_id, l) => ((sent = l), Promise.resolve(l)) }, () => ({ sharedProjectId: S }), () => (cloud ? { kind, path: cloud } : null));
    const got = await f("local-1", folder);
    expect(got).toEqual(sent); // what is listed is what gets published for the other members
    return got;
  };

  it("is listed, and marked as not runnable on this computer", async () => {
    expect((await listed([])).map((p) => [p.id, p.kind, p.name, p.entry, p.cloudOnly])).toEqual([["root", "app", "lobby", "package.json", true]]);
  });

  it("gives way to the same app in the app's own folder, which can run here", async () => {
    const own: Product = { id: "root", folder: "", entry: "package.json", name: "lobby", kind: "app", files: [], updatedAt: 1 };
    expect(await listed([own])).toEqual([own]);
  });

  it("takes the place of a plain page built in the same folder, and leaves other products alone", async () => {
    const page: Product = { id: "root", folder: "", entry: "index.html", name: "Draft", kind: "web", files: [], updatedAt: 1 };
    expect((await listed([page, ...local])).map((p) => [p.id, p.kind])).toEqual([["p1", "web"], ["root", "app"]]);
  });

  it("reads only an Orqestra Cloud workspace, not the owner's own workspace server", async () => {
    expect(await listed(local, dir, "remote")).toEqual(local);
  });

  it("changes nothing when there is no cloud copy to read", async () => {
    expect(await listed(local, null)).toEqual(local);
    expect(await listed(local, path.join(dir, "missing"))).toEqual(local);
  });
});
