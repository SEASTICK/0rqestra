import { describe, expect, it } from "vitest";
import { advisorMessages, advisorModel, parseAdvice } from "./complexity-advisor";

describe("complexity advisor", () => {
  it("reads only a level from 1 to 5", () => {
    expect(parseAdvice('{"level":3,"why":"some steps"}')).toEqual({ level: 3, why: "some steps" });
    expect(parseAdvice('{"level":4.6}')).toEqual({ level: 5, why: "" });
    for (const bad of ["", "level 3", '{"level":0}', '{"level":6}', '{"level":"hard"}', "{broken"]) expect(parseAdvice(bad)).toBeNull();
  });

  it("reads a level from a reply cut off after it", () => {
    expect(parseAdvice('{"level": 2, "why": "Routine counting with simple ar')).toEqual({ level: 2, why: "" });
    expect(parseAdvice('{"level": 2.')).toBeNull();
    expect(parseAdvice('{"why": "x", "level": 3')).toBeNull();
  });

  it("picks the cheapest offered model, by output and then input price, with reasoning off where it can be", () => {
    expect(advisorModel([{ id: "b", inputPrice: 3, outputPrice: 15 }, { id: "a", inputPrice: 2, outputPrice: 5 }, { id: "c", inputPrice: 1, outputPrice: 5 }])).toEqual({ id: "c", effort: null });
    // Equally cheap: the one whose reasoning can be switched off, asked with reasoning off.
    expect(advisorModel([{ id: "claude-haiku", inputPrice: 0.1, outputPrice: 0.5 }, { id: "gpt-luna", inputPrice: 0.1, outputPrice: 0.5, efforts: ["none", "low"] }])).toEqual({ id: "gpt-luna", effort: "none" });
    expect(advisorModel([{ id: "claude-haiku", inputPrice: 0.1, outputPrice: 0.5 }, { id: "gpt-sol", inputPrice: 2, outputPrice: 10, efforts: ["none"] }])).toEqual({ id: "claude-haiku", effort: null });
    // Unpriced models only when nothing has a price.
    expect(advisorModel([{ id: "x", inputPrice: null, outputPrice: null }, { id: "y", inputPrice: 1, outputPrice: 9 }])?.id).toBe("y");
    expect(advisorModel([{ id: "x", inputPrice: null, outputPrice: null }])?.id).toBe("x");
    expect(advisorModel([])).toBeNull();
  });

  it("sends the message as data inside markers, cut to a sensible length", () => {
    const [system, user] = advisorMessages("x".repeat(10_000));
    expect(system!.content).toMatch(/do not answer/i);
    expect(user!.content.length).toBeLessThan(4_100);
    expect(user!.content).toMatch(/^Request:\n<<</);
  });
});
