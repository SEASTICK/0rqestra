import { describe, expect, it } from "vitest";
import { isInlineVisualRequest, presentationLabel, presentationNeed, visualFormat } from "./visual-format";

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


describe("inline visual intent", () => {
  it("uses the native 3D renderer for a mathematical surface", () => {
    const text = "Skapa en interaktiv roterbar 3D-yta för z = sin(x) · cos(y)";
    expect(isInlineVisualRequest(text)).toBe(true);
    expect(presentationNeed(text)).toEqual(["plot3d"]);
  });
  it("uses a graph for a parameterized savings illustration", () => {
    const text = "Skapa en interaktiv graf för ränta på ränta med reglage";
    expect(isInlineVisualRequest(text)).toBe(true);
    expect(presentationNeed(text)).toContain("plot");
  });
  it("does not override explicit software, file or team work", () => {
    for (const text of ["Bygg en app med en 3D-graf", "Skapa en webbsida med en graf", "Create a graph in a file", "Bygg en 3D-yta med teamet", "Uppdatera projektet och skapa en graf"]) {
      expect(isInlineVisualRequest(text)).toBe(false);
    }
  });
});
