import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEV_FLAVOR, parseFlavor, readFlavor } from "./flavor.js";

describe("app flavor", () => {
  it("is Orqestra Dev, with the app id the app always had, unless the build says commercial", () => {
    expect(DEV_FLAVOR.appUserModelId).toBe("dev.orqestra.desktop");
    for (const raw of [null, {}, { flavor: "dev" }, { flavor: "other" }, "commercial"]) expect(parseFlavor(raw)).toEqual(DEV_FLAVOR);
  });
  it("reads the customer app's name and id, with safe values only", () => {
    expect(parseFlavor({ flavor: "commercial", name: "Orqestra", appUserModelId: "app.orqestra.desktop" })).toEqual({ flavor: "commercial", name: "Orqestra", appUserModelId: "app.orqestra.desktop" });
    expect(parseFlavor({ flavor: "commercial", name: "<b>x</b>", appUserModelId: "../x y" })).toEqual({ flavor: "commercial", name: "Orqestra", appUserModelId: "app.orqestra.desktop" });
  });
  it("is Dev when the file is missing or broken", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-flavor-"));
    expect(readFlavor(dir)).toEqual(DEV_FLAVOR);
    fs.writeFileSync(path.join(dir, "app-flavor.json"), "{not json");
    expect(readFlavor(dir)).toEqual(DEV_FLAVOR);
    fs.writeFileSync(path.join(dir, "app-flavor.json"), JSON.stringify({ flavor: "commercial", name: "Orqestra", appUserModelId: "app.orqestra.desktop" }));
    expect(readFlavor(dir).flavor).toBe("commercial");
    fs.rmSync(dir, { recursive: true, force: true });
  });
  it("ships as Dev from the repository", () => {
    expect(readFlavor(path.join(__dirname, "../..")).flavor).toBe("dev");
  });
});
