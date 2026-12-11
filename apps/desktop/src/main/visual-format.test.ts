import { describe, expect, it } from "vitest";
import { hasInlineVisual, inlineVisualRequest, presentationLabel, presentationNeed, visualFormat, visualProblem, withoutVisualPlan } from "./visual-format";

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

// Regression: Llama 3.3 70B said interactive graphs were unsupported and wrote an internal plan block instead.
describe("visual intent without the word graph", () => {
  const PROMPT = "Visa hur 100 000 kr växer med ränta på ränta under 30 år. Lägg till interaktiva reglage för avkastning och månadssparande.";
  it("reads the compound interest prompt as an inline interactive graph", () => {
    expect(inlineVisualRequest(PROMPT)).toBe(true);
    expect(presentationNeed(PROMPT)).toEqual(["plot"]);
    expect(visualFormat(presentationNeed(PROMPT))).toMatch(/Sliders and interactive graphs ARE supported/);
  });
  it("is general: other quantities that change, sliders or controls", () => {
    expect(presentationNeed("Show how a population grows over 50 years with a slider for the birth rate.")).toContain("plot");
    expect(presentationNeed("Gör en interaktiv modell av hur ett lån betalas av, med reglage för räntan.")).toContain("plot");
    expect(presentationNeed("Visa hur temperaturen förändras under dygnet.")).toContain("plot");
    expect(inlineVisualRequest("Show me how to change my password")).toBe(false);
    expect(presentationNeed("Vad är ränta på ränta?")).toEqual([]);
  });
});

describe("a visual that can actually be drawn", () => {
  const block = (lang: string, body: unknown) => `Text.\n\n\`\`\`${lang}\n${typeof body === "string" ? body : JSON.stringify(body)}\n\`\`\``;
  const good = { x: [0, 30], functions: [{ expr: "100000*(1+r/100)^x + m*12*((1+r/100)^x-1)/(r/100)" }], params: [{ name: "r", min: 1, max: 15 }, { name: "m", min: 0, max: 10000 }] };
  it("accepts a plot whose formulas use only x and its sliders", () => {
    expect(visualProblem(block("plot", good), ["plot"])).toBeNull();
  });
  it("rejects broken JSON, unknown names, plan tags and the wrong kind", () => {
    expect(visualProblem(block("plot", '{"functions": [{"expr": "x"}'), ["plot"])).toMatch(/not valid JSON/);
    expect(visualProblem(block("plot", { ...good, params: [{ name: "r", min: 1, max: 15 }] }), ["plot"])).toMatch(/"m"/);
    expect(visualProblem(block("plot", { functions: [{ expr: "sin(x" }] }), ["plot"])).toMatch(/parentheses/);
    expect(visualProblem(block("plot", { functions: [{ expr: "eval(x)" }] }), ["plot"])).toMatch(/"eval"/);
    expect(visualProblem("<escape><orqestra-plan>{\"tasks\": [}</orqestra-plan></escape>", ["plot"])).toMatch(/plan/);
    expect(visualProblem(block("chart", { x: ["a"], series: [{ y: [1] }] }), ["plot"])).toMatch(/plot/);
    expect(visualProblem("Interactive graphs are not supported in chat.", ["plot"])).toMatch(/no visual block/);
  });
  it("never shows plan tags, escape wrappers or broken blocks to the person", () => {
    const shown = withoutVisualPlan("Här är svaret.\n<escape><orqestra-plan>{\"goal\": \"x\", }</orqestra-plan></escape>\n```plot\n{\"functions\": [\n```");
    expect(shown).toBe("Här är svaret.");
    expect(withoutVisualPlan(block("plot", good))).toContain("```plot");
  });
});

describe("motion in time is drawn as curves", () => {
  it("the damped pendulum's three cases get a plot as well as a figure", async () => {
    const { presentationNeed } = await import("./visual-format.js");
    const kinds = presentationNeed("Härled differentialekvationen för en dämpad pendel och förklara skillnaden mellan underkritisk, kritisk och överkritisk dämpning. Visualisera samtliga tre fall.");
    expect(kinds).toContain("plot");
    expect(kinds).toContain("figure");
    expect(presentationNeed("Förklara vad en pendel är")).not.toContain("plot");
  });
});
