import { describe, expect, it } from "vitest";
import { autoModelChoice } from "../chat-service";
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
