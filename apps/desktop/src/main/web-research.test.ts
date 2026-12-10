import { describe, expect, it } from "vitest";
import { needsWebSearch, NO_SEARCH_RULE, webContext, withPermit, type WebResearch } from "./web-research";

// Regression: asked about Enity Holding's latest quarterly report, a model without search said the company did not
// exist and recommended Unity Software. The prompt as Philip described it.
const ENITY = "Analysera Enity Holding utifrån den senaste kvartalsrapporten.";

describe("when Orqestra searches the web", () => {
  it("searches for current facts and for named organisations, products and people", () => {
    expect(needsWebSearch(ENITY)).toBe(true);
    expect(needsWebSearch("What is Nvidia's latest quarterly revenue?")).toBe(true);
    expect(needsWebSearch("Vem är vd för Volvo Cars?")).toBe(true);
    expect(needsWebSearch("Berätta om Klarna")).toBe(true);
    expect(needsWebSearch("Vad kostar en Tesla Model 3 i Sverige?")).toBe(true);
  });
  it("does not search for small talk, maths, definitions or the person's own code", () => {
    expect(needsWebSearch("hej")).toBe(false);
    expect(needsWebSearch("Bevisa att roten ur 2 är irrationell")).toBe(false);
    expect(needsWebSearch("Förklara vad alternativkostnad är")).toBe(false);
    expect(needsWebSearch("Fixa buggen i den här koden")).toBe(false);
  });
});

describe("what the model is given", () => {
  const found: WebResearch = { found: true, notes: "Enity Holding published its Q3 2026 interim report on 5 November [1].", sources: [{ url: "https://ir.example-enity.se/q3", title: "Enity Holding – Delårsrapport Q3", age: "2026-11-05" }], queries: ["Enity Holding kvartalsrapport"], costMicros: 21000, model: "claude-haiku-5-5" };
  it("numbers the real sources and forbids swapping the entity", () => {
    const text = webContext(found, new Date("2026-12-09"));
    expect(text).toContain("[1] Enity Holding – Delårsrapport Q3 — https://ir.example-enity.se/q3 (2026-11-05)");
    expect(text).toMatch(/Never replace the person's entity with another that only has a similar name/);
    expect(text).toContain("2026-12-09");
    expect(text).not.toMatch(/did NOT clearly find/);
  });
  it("when nothing is found: no claim that it does not exist, the searches made, one question", () => {
    const text = webContext({ ...found, found: false, sources: [{ url: "https://www.example-unity.com", title: "Unity Software", age: null }] });
    expect(text).toMatch(/did NOT clearly find/);
    expect(text).toMatch(/Do not claim it does not exist/);
    expect(text).toContain('"Enity Holding kvartalsrapport"');
  });
  it("without a search, says so instead of guessing", () => {
    expect(NO_SEARCH_RULE).toMatch(/could not check current\s+sources/);
    expect(NO_SEARCH_RULE).toMatch(/never suggest a different one with a similar name/);
  });
});

describe("a search only after the person allows it", () => {
  it("sends nothing when the answer is no, and searches when it is yes", async () => {
    const sent: string[] = [];
    const search = async (q: string) => { sent.push(q); return { found: false, notes: "", sources: [], queries: [], costMicros: null, model: null }; };
    expect(await withPermit(search, async () => false)("Enity CET1", "")).toMatchObject({ code: "declined" });
    expect(sent).toEqual([]);
    await withPermit(search, async () => true)("Enity CET1", "");
    expect(sent).toEqual(["Enity CET1"]);
    // Without a permit (tests, or no window) the search is used as it is.
    expect(withPermit(search, null)).toBe(search);
  });
});
