import { describe, expect, it } from "vitest";
import { MATH_FORMAT } from "./math-format";
import { buildPrompt } from "./history";
import { workPrompt } from "./claude-code";
import { instructionsText } from "../team/prompts";

describe("every model is told to write math in LaTeX", () => {
  it("says how, with the delimiters the app reads and an example of what not to do", () => {
    expect(MATH_FORMAT).toMatch(/LaTeX/);
    expect(MATH_FORMAT).toContain("$E = mc^2$");
    expect(MATH_FORMAT).toContain("$$");
    expect(MATH_FORMAT).toContain("\\frac{\\pi^2 EI}{L^2}");
    for (const word of ["\\frac", "\\sqrt", "\\int", "\\partial", "\\sum", "\\lim", "pmatrix", "cases", "aligned", "\\pi", "a_{ij}", "x^{2}"]) expect(MATH_FORMAT).toContain(word);
  });

  it("is in the chat (Ask anything, a project, a team Manager), Work directly and the team's agents", () => {
    const team = [{ name: "Bob", role: "Builder", ready: true }, { name: "Ada", role: "Manager", ready: true }];
    expect(buildPrompt([], "Härled formeln")).toContain(MATH_FORMAT);
    expect(buildPrompt([], "Härled formeln", [{ name: "Bob", role: "Builder", ready: true }])).toContain(MATH_FORMAT);
    expect(buildPrompt([], "Härled formeln", team, null, "auto", [], undefined, true)).toContain(MATH_FORMAT);
    expect(workPrompt([], "Skriv rapporten", [])).toContain(MATH_FORMAT);
    expect(instructionsText({ id: "a", name: "Ada", role: "Researcher" })).toContain(MATH_FORMAT);
    expect(instructionsText({ id: "a", name: "Ada", role: "Researcher", instructions: "Var kort." })).toEqual([expect.stringContaining("Var kort."), MATH_FORMAT]);
  });
});
