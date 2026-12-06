// The instruction the models get (main/visual-format.ts) and the reader in the window (ui/visuals.mjs) must agree:
// every example a model is shown has to be drawable.
import { describe, expect, it } from "vitest";
import { visualFormat } from "../main/visual-format.ts";
import { parseVisual, VISUAL_LANGS } from "./visuals.mjs";
import { VISUAL_BLOCKS } from "../main/manager-role.ts";

describe("visual instruction and reader", () => {
  it("lets the same block types through the Manager's code filter as the window draws", () => {
    expect([...VISUAL_BLOCKS].sort()).toEqual([...VISUAL_LANGS].sort());
  });
  it("can read every example block the models are shown", () => {
    const text = visualFormat(["plot", "plot3d", "chart", "figure", "diagram"]);
    const blocks = [...text.matchAll(/```(\w+)\n([\s\S]*?)\n```/g)];
    expect(blocks.map((b) => b[1])).toEqual(["plot", "plot3d", "chart", "figure", "mermaid"]);
    for (const [, lang, body] of blocks) expect(parseVisual(lang, body), lang).toMatchObject({ ok: true });
  });
});
