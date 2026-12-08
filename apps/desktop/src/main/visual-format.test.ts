import { describe, expect, it } from "vitest";
import { hasInlineVisual, inlineVisualRequest, presentationLabel, presentationNeed, visualFormat, withoutVisualPlan } from "./visual-format";

describe("presentationNeed", () => {
  it("asks for nothing visual in a plain question", () => {
    expect(presentationNeed("Vad är 7 · 8?")).toEqual([]);
    expect(presentationNeed("Skriv ett mejl till min chef om ledighet i juli.")).toEqual([]);
    expect(presentationNeed("What is the capital of France?")).toEqual([]);
  });
  it("reads a function with parameters as an interactive graph", () => {
    expect(presentationNeed("Hur påverkar parametern a funktionen y = a·sin(x)?")).toEqual(["plot"]);
    expect(presentationNeed("Plot the function f(x) = x^2 - 3x")).toContain("plot");
  });
  it("reads a surface as a rotatable 3D plot", () => {
    expect(presentationNeed("Visualisera ytan z = sin(x)·cos(y) i 3D")).toContain("plot3d");
  });
  it("reads data to compare as a chart", () => {
    expect(presentationNeed("Gör ett stapeldiagram över försäljningen per år")).toContain("chart");
    expect(presentationNeed("Rita 12, 15, 19, 23 och 30 som en graf")).toContain("chart");
  });
  it("reads a process as a flowchart and a physical situation as a figure", () => {
    expect(presentationNeed("Förklara processen för en pull request med ett flödesschema")).toContain("diagram");
    expect(presentationNeed("Rita ett frikroppsdiagram för en låda på ett lutande plan")).toContain("figure");
  });
});

describe("visualFormat", () => {
  it("is empty without kinds, and only describes the asked kinds", () => {
    expect(visualFormat([])).toBe("");
    const plot = visualFormat(["plot"]);
    expect(plot).toContain("```plot");
    expect(plot).not.toContain("```mermaid");
    expect(plot).toContain("never as decoration");
    const both = visualFormat(["diagram", "chart"]);
    expect(both.indexOf("```chart")).toBeLessThan(both.indexOf("```mermaid"));
  });
  it("gives examples that are valid JSON", () => {
    const text = visualFormat(["plot", "plot3d", "chart"]);
    const blocks = [...text.matchAll(/```(plot|plot3d|chart)\n(.*)\n```/g)];
    expect(blocks).toHaveLength(3);
    for (const b of blocks) expect(() => JSON.parse(b[2] ?? "")).not.toThrow();
  });
});

describe("presentationLabel", () => {
  it("names what was asked for, or nothing", () => {
    expect(presentationLabel([])).toBeNull();
    expect(presentationLabel(["chart", "plot"])).toBe("text + interactive graph or chart");
  });
});

 describe("inline visual follow-ups",()=>{
  it("recognises Swedish visualisation requests and typos without creating products",()=>{
    for (const text of ["använd visualisering också","alltså generera bidler för att visualiser det","generate images of the proof"]) {
      expect(presentationNeed(text)).toContain("figure");expect(inlineVisualRequest(text)).toBe(true);
    }
    expect(inlineVisualRequest("Build a website with a diagram")).toBe(false);
    expect(inlineVisualRequest("Skapa en rapport med bilder")).toBe(false);
    expect(visualFormat(["figure"])).toContain("emit at least one matching block");
  });
});

 describe("inline visual completion",()=>{
  it("recognises actual closed blocks, not prose, partial markup or plans",()=>{
    const figure="```figure\n<svg viewBox=\"0 0 20 20\"><rect width=\"10\" height=\"10\"/></svg>\n```";
    expect(hasInlineVisual(figure,["figure"])).toBe(true);
    expect(hasInlineVisual("You can draw a square.",["figure"])).toBe(false);
    expect(hasInlineVisual(figure.slice(0,-3),["figure"])).toBe(false);
    expect(hasInlineVisual("<orqestra-plan>{}</orqestra-plan>"+figure,["figure"])).toBe(false);
    expect(withoutVisualPlan("Explanation\n<orqestra-plan>{}</orqestra-plan>")).toBe("Explanation");
    expect(withoutVisualPlan("<orqestra-plan-needed/>")).toBe("");
  });
});

describe("inline visual intent", () => {
  it("draws a mathematical surface natively in 3D", () => {
    const text = "Skapa en interaktiv roterbar 3D-yta för z = sin(x) · cos(y)";
    expect(inlineVisualRequest(text)).toBe(true);
    expect(presentationNeed(text)).toEqual(["plot3d"]);
  });
  it("draws a graph with sliders as a plot", () => {
    const text = "Skapa en interaktiv graf för ränta på ränta med reglage";
    expect(inlineVisualRequest(text)).toBe(true);
    expect(presentationNeed(text)).toContain("plot");
  });
  it("leaves software, files and team or project work alone", () => {
    for (const text of ["Bygg en app med en 3D-graf", "Skapa en webbsida med en graf", "Create a graph in a file", "Bygg en 3D-yta med teamet", "Uppdatera projektet och skapa en graf"]) {
      expect(inlineVisualRequest(text), text).toBe(false);
    }
  });
});
