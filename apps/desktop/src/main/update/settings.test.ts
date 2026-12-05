import { describe, expect, it } from "vitest";
import { parseUpdateSettings, serializeUpdateSettings } from "./settings.js";

describe("automatic updates setting", () => {
  it("is on by default, also when the file is missing, damaged or from another version", () => {
    for (const raw of [null, "", "{", "null", "[]", "{}", JSON.stringify({ automatic: "no" })]) expect(parseUpdateSettings(raw)).toEqual({ automatic: true });
  });
  it("keeps the person's choice", () => {
    expect(parseUpdateSettings(serializeUpdateSettings({ automatic: false }))).toEqual({ automatic: false });
    expect(parseUpdateSettings(serializeUpdateSettings({ automatic: true }))).toEqual({ automatic: true });
  });
});
