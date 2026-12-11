import { describe, expect, it } from "vitest";
import { autoModelChoice } from "../chat-service";
import { adviseAssessment, assessTask } from "../intelligent-routing";
import type { ProviderStatus } from "../providers/types";
import { ORQESTRA_AI_ID } from "./orqestra-ai";

// The five models as the gateway lists them (prices per million tokens, input/output), with abilities and levels.
const all = ["tools", "vision", "pdf"];
const MODELS = [
  { id: "gpt-6.2-sol", efforts: ["low", "medium", "high", "xhigh", "max"], abilities: all, inputPrice: 2, outputPrice: 10 },
  { id: "gpt-6-luna", efforts: ["none", "low", "medium", "high", "xhigh", "max"], abilities: all, inputPrice: 0.1, outputPrice: 0.5 },
  { id: "gpt-5.6-terra", efforts: [], abilities: ["tools", "vision"], inputPrice: 2, outputPrice: 12 },
  { id: "claude-sonnet-5-5", efforts: [], abilities: all, inputPrice: 2, outputPrice: 10 },
  { id: "claude-haiku-5-5", efforts: [], abilities: all, inputPrice: 0.1, outputPrice: 0.5 },
].map((m, i) => ({ ...m, label: m.id, isDefault: i === 0 }));
const STATUS = { provider: ORQESTRA_AI_ID, name: "Orqestra AI", installed: true, version: null, signedIn: true, plan: null, subscription: true, models: MODELS, limits: [], problem: null } as unknown as ProviderStatus;
const pick = (text: string, files: { kind: string }[] = []) => autoModelChoice(ORQESTRA_AI_ID as never, { text, history: [] }, files, [STATUS]);

describe("automatic model choice for Orqestra AI", () => {
  it("picks the cheapest model expected to be good enough, from the gateway's real prices and levels", () => {
    expect(pick("Hej, vad heter Sveriges huvudstad?").model).toMatch(/haiku|luna/);
    const math = pick("Beräkna hur mycket 17 % av 2 340 kr är.");
    expect(math.model).toBe("gpt-6-luna");
    expect(["low", "medium", "high", "xhigh"]).toContain(math.effort);
    // A proof in several steps needs more than the small model is expected to give, even at its highest level.
    expect(pick("Bevisa steg för steg att summan av två udda tal alltid är jämn.").model).toMatch(/sol|sonnet/);
    const hard = pick("Analysera säkerheten i vår autentisering och databasmigrering, och föreslå en åtgärdsplan med prioriteringar.");
    expect(hard.model).toMatch(/sol|sonnet/);
  });
  it("never picks a model that cannot read the attached PDF, and never assumes the dearest is best", () => {
    expect(pick("Sammanfatta dokumentet.", [{ kind: "pdf" }]).model).not.toBe("gpt-5.6-terra");
    for (const text of ["Hej", "Skriv ett kort mejl", "Fixa buggen i inloggningen", "Analysera säkerheten i databasen"]) expect(pick(text).model).not.toBe("gpt-5.6-terra");
  });
});

describe("Claude Fable 5.2 in automatic routing", () => {
  const FABLE = { id: "claude-fable-5-2", label: "claude-fable-5-2", isDefault: false, efforts: ["low", "medium", "high", "xhigh", "max"], abilities: all, inputPrice: 8, outputPrice: 40, retentionDays: 30 };
  const OPUS = { id: "claude-opus-5-5", label: "claude-opus-5-5", isDefault: false, efforts: [], abilities: all, inputPrice: 4, outputPrice: 20 };
  const withFable = (models = [...MODELS, OPUS, FABLE]) => ({ ...STATUS, models }) as unknown as ProviderStatus;
  const choose = (text: string, models?: typeof MODELS) => autoModelChoice(ORQESTRA_AI_ID as never, { text, history: [] }, [], [withFable(models)]);
  const EVERYDAY = [
    "Hej!",
    "Vad är 7 · 8?",
    "Skriv ett kort mejl till Anna om mötet i morgon.",
    "Fixa buggen i inloggningen",
    "Bevisa steg för steg att summan av två udda tal alltid är jämn.",
    "Analysera säkerheten i vår autentisering och databasmigrering, och föreslå en åtgärdsplan med prioriteringar.",
  ];
  it("is never chosen for ordinary questions or ordinary work, even hard ordinary work", () => {
    for (const text of EVERYDAY) expect(choose(text).model).not.toBe("claude-fable-5-2");
  });
  it("is offered for exceptionally complex work: judged very hard, or after attempts fell short", () => {
    const exceptional = "Härled och bevisa steg för steg korrektheten i vår distribuerade konsensusalgoritm, analysera säkerheten i autentiseringen och databasmigreringen, implementera en ny applikation med flera agenter parallellt och verifiera alla tester.";
    const rules = assessTask({ surface: "chat", text: exceptional, message: exceptional, qualityFirst: true });
    // The rules alone never let it in, however hard the words sound.
    expect(choose(exceptional, [...MODELS.filter((m) => m.id === "gpt-6-luna"), FABLE]).model).toBe("gpt-6-luna");
    const veryHard = adviseAssessment(rules, { level: 5, why: "multi-part expert reasoning" });
    const judged = autoModelChoice(ORQESTRA_AI_ID as never, { text: exceptional, history: [] }, [], [withFable([...MODELS.filter((m) => m.id === "gpt-6-luna"), FABLE])], undefined, "reply", veryHard);
    expect(judged.model).toBe("claude-fable-5-2");
    // An ordinary task judged moderate keeps it out.
    const moderate = adviseAssessment(rules, { level: 3, why: "moderate" });
    expect(autoModelChoice(ORQESTRA_AI_ID as never, { text: exceptional, history: [] }, [], [withFable([...MODELS.filter((m) => m.id === "gpt-6-luna"), FABLE])], undefined, "reply", moderate).model).toBe("gpt-6-luna");
  });
});
