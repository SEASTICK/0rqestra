// What each model is expected to do well, per kind of task: the router's starting point before it has outcomes of its
// own (intelligent-routing.ts). Quality is on a 1-5 scale at the model's medium reasoning level: 2.5 is enough for a
// quick question or a small edit, 3.5 for ordinary work, 4.3 and up for hard, high-impact work.
//
// These are Orqestra's own first estimates, from the AI companies' descriptions (OpenAI: Sol is the everyday model
// for coding and agents, Luna the small fast one, Terra the earlier generation; Anthropic: Sonnet the balanced model,
// Haiku the fast one) and from Orqestra's own runs. They are not benchmarks. Verified outcomes (tests that pass,
// reviews that approve) move them up or down per model and kind of task as the app is used.
//
// Price is never quality: GPT-5.6 Terra costs the most per output token of the five and is not rated the strongest.

import type { RoutingTaskType } from "./intelligent-routing";

export interface ModelProfile {
  // Display name, for the reason shown with a choice.
  name: string;
  quality: Record<RoutingTaskType, number>;
  // Rough time to a first answer at medium reasoning: used only to break near-ties.
  speed: "fast" | "medium" | "slow";
  // How well it keeps going on its own with tools over many steps (agent work).
  agentic: number;
}

const all = (v: number): Record<RoutingTaskType, number> => ({ chat: v, writing: v, research: v, analysis: v, code: v, test: v, security: v, data: v, design: v, other: v });

export const MODEL_PROFILES: Record<string, ModelProfile> = {
  "gpt-6.2-sol": {
    name: "GPT-6.2 Sol",
    quality: { ...all(4.3), chat: 4.2, writing: 4.0, research: 4.2, analysis: 4.6, code: 4.6, test: 4.5, security: 4.4, data: 4.4, design: 3.8 },
    speed: "medium", agentic: 4.6,
  },
  "gpt-6-luna": {
    name: "GPT-6 Luna",
    quality: { ...all(3.0), chat: 3.4, writing: 3.1, research: 2.9, analysis: 3.5, code: 3.2, test: 3.1, security: 2.6, data: 2.9, design: 2.7 },
    speed: "fast", agentic: 3.0,
  },
  "gpt-5.6-terra": {
    name: "GPT-5.6 Terra",
    quality: { ...all(3.9), chat: 3.8, writing: 3.6, research: 3.8, analysis: 4.1, code: 4.1, test: 4.0, security: 4.0, data: 4.0, design: 3.4 },
    speed: "medium", agentic: 3.9,
  },
  // The rest of the GPT family (gateway opt-in GATEWAY_GPT_FAMILY_ENABLED). Estimates from OpenAI's line-up until the
  // router has verified runs: each older model sits below the newer one at the same or a higher price, so Auto keeps
  // to the newest of each size and the older ones are there for a person who chooses them.
  "gpt-6.2-astra": {
    name: "GPT-6.2 Astra",
    quality: { ...all(4.7), chat: 4.5, writing: 4.5, research: 4.8, analysis: 4.9, code: 4.9, test: 4.8, security: 4.8, data: 4.7, design: 4.3 },
    speed: "slow", agentic: 4.9,
  },
  "gpt-6.1-terra": {
    name: "GPT-6.1 Terra",
    quality: { ...all(4.0), chat: 3.9, writing: 3.7, research: 3.9, analysis: 4.2, code: 4.2, test: 4.1, security: 4.0, data: 4.1, design: 3.5 },
    speed: "medium", agentic: 4.0,
  },
  "gpt-6.1-sol": {
    name: "GPT-6.1 Sol",
    quality: { ...all(4.2), chat: 4.1, writing: 3.9, research: 4.1, analysis: 4.5, code: 4.5, test: 4.4, security: 4.3, data: 4.3, design: 3.7 },
    speed: "medium", agentic: 4.5,
  },
  "gpt-6-astra": {
    name: "GPT-6 Astra",
    quality: { ...all(4.5), chat: 4.3, writing: 4.3, research: 4.6, analysis: 4.7, code: 4.7, test: 4.6, security: 4.6, data: 4.5, design: 4.1 },
    speed: "slow", agentic: 4.7,
  },
  "gpt-6-sol": {
    name: "GPT-6 Sol",
    quality: { ...all(4.1), chat: 4.0, writing: 3.8, research: 4.0, analysis: 4.4, code: 4.4, test: 4.3, security: 4.2, data: 4.2, design: 3.6 },
    speed: "medium", agentic: 4.4,
  },
  "gpt-5.6-luna": {
    name: "GPT-5.6 Luna",
    quality: { ...all(2.8), chat: 3.2, writing: 2.9, research: 2.7, analysis: 3.2, code: 3.0, test: 2.9, security: 2.4, data: 2.7, design: 2.5 },
    speed: "fast", agentic: 2.8,
  },
  // Anthropic's most capable model at twice Sonnet's price: rated above Sonnet only where depth pays (hard analysis,
  // code, security), so the cheapest-sufficient router takes it for strong work or after Sonnet falls short.
  "claude-opus-5-5": {
    name: "Claude Opus 5.5",
    quality: { ...all(4.6), chat: 4.5, writing: 4.7, research: 4.7, analysis: 4.8, code: 4.8, test: 4.6, security: 4.8, data: 4.6, design: 4.6 },
    speed: "slow", agentic: 4.8,
  },
  // Anthropic's most capable model at twice Opus's price (four times Sonnet's). The router offers it only for
  // exceptionally complex work (FRONTIER_ONLY in intelligent-routing.ts), where it stands above Opus; a person can
  // always choose it.
  "claude-fable-5-2": {
    name: "Claude Fable 5.2",
    quality: { ...all(4.8), chat: 4.6, writing: 4.8, research: 4.9, analysis: 4.95, code: 4.95, test: 4.8, security: 4.9, data: 4.8, design: 4.7 },
    speed: "slow", agentic: 4.95,
  },
  "claude-sonnet-5-5": {
    name: "Claude Sonnet 5.5",
    quality: { ...all(4.3), chat: 4.4, writing: 4.6, research: 4.4, analysis: 4.2, code: 4.5, test: 4.3, security: 4.4, data: 4.2, design: 4.5 },
    speed: "medium", agentic: 4.5,
  },
  // Initial conservative estimates; verified outcomes adjust these rather than treating prices as quality.
  "gemini-3.5-flash-lite": {
    name: "Gemini 3.5 Flash-Lite",
    quality: { ...all(3.0), chat: 3.3, writing: 3.2, analysis: 3.0, code: 3.1, data: 3.2 },
    speed: "fast", agentic: 2.9,
  },
  "gemini-3.8-flash": {
    name: "Gemini 3.8 Flash",
    quality: { ...all(4.0), chat: 4.1, research: 4.0, analysis: 4.2, code: 4.3, test: 4.0, design: 4.1 },
    speed: "fast", agentic: 4.0,
  },
  "gemini-3.1-pro-preview": {
    name: "Gemini 3.1 Pro (Preview)",
    quality: { ...all(4.2), analysis: 4.5, code: 4.3, research: 4.3, data: 4.3, design: 4.2 },
    speed: "medium", agentic: 4.2,
  },
  // Provisional quality estimates until measured by Orqestra.
  // The actual upstream model varies; do not assume frontier quality or tool support.
  // Preliminary estimates, not measured performance.
  // Provisional estimates; these models have not yet been benchmarked in Orqestra.
  "cloudflare-gemma-4-26b": {
    name: "Gemma 4 26B (Cloudflare)",
    quality: { ...all(3.0), chat: 3.2, writing: 3.2 },
    speed: "fast", agentic: 2.4,
  },
  "cloudflare-glm-4.7-flash": {
    name: "GLM 4.7 Flash (Cloudflare)",
    quality: { ...all(3.1), code: 3.4, analysis: 3.2 },
    speed: "fast", agentic: 2.5,
  },
  // Conservative starting estimates, not measured benchmark scores.
  "cloudflare-llama-3.3-70b": {
    name: "Llama 3.3 70B (Cloudflare)",
    quality: { ...all(3.2), writing: 3.5, chat: 3.5, analysis: 3.1 },
    speed: "medium", agentic: 2.4,
  },
  "cloudflare-mistral-small-3.1": {
    name: "Mistral Small 3.1 (Cloudflare)",
    quality: { ...all(3.0), writing: 3.3, chat: 3.3, code: 3.0 },
    speed: "fast", agentic: 2.4,
  },
  // Retain the retired model profile for historical replies.
  "cloudflare-nemotron-3-120b": {
    name: "Nemotron 3 Super 120B (Cloudflare)",
    quality: { ...all(3.3), analysis: 3.5, code: 3.5 },
    speed: "medium", agentic: 2.6,
  },
  "groq-gpt-oss-20b": {
    name: "GPT-OSS 20B (Groq)",
    quality: { ...all(2.6), chat: 3.0, writing: 2.8, analysis: 2.9 },
    speed: "fast", agentic: 2.0,
  },
  "groq-gpt-oss-120b": {
    name: "GPT-OSS 120B (Groq)",
    quality: { ...all(3.4), analysis: 3.7, code: 3.5, chat: 3.5 },
    speed: "fast", agentic: 2.5,
  },
  // Provisional quality estimates; update using independently checked outcomes.
  "command-a-plus-05-2026": {
    name: "Cohere Command A+ (Trial)",
    quality: { ...all(3.4), writing: 3.8, analysis: 3.5, research: 3.5 },
    speed: "medium", agentic: 2.4,
  },
  "kimi-k3.1-pro": {
    name: "Kimi K3.1 Pro",
    quality: { ...all(4.1), analysis: 4.4, code: 4.5, research: 4.3, writing: 4.2 },
    speed: "medium", agentic: 3.8,
  },
  "grok-4.7": {
    name: "Grok 4.7",
    quality: { ...all(4.0), analysis: 4.3, code: 4.3, research: 4.1 },
    speed: "medium", agentic: 4.0,
  },
  "grok-4.3": {
    name: "Grok 4.3",
    quality: { ...all(3.6), chat: 3.8, analysis: 3.9, code: 3.8 },
    speed: "medium", agentic: 3.5,
  },
  "openrouter-free": {
    name: "OpenRouter Free",
    quality: { ...all(2.7), chat: 3.0, writing: 3.0 },
    speed: "medium", agentic: 2.0,
  },
  "deepseek-flash": {
    name: "DeepSeek V4.1 Flash",
    quality: { ...all(3.5), chat: 3.6, analysis: 3.8, code: 3.9, test: 3.7 },
    speed: "fast", agentic: 3.4,
  },
  "deepseek-v4-pro": {
    name: "DeepSeek V4 Pro",
    quality: { ...all(4.1), analysis: 4.5, code: 4.4, test: 4.3, data: 4.3 },
    speed: "medium", agentic: 3.9,
  },
  "claude-haiku-5-5": {
    name: "Claude Haiku 5.5",
    quality: { ...all(3.0), chat: 3.4, writing: 3.3, research: 2.9, analysis: 2.8, code: 2.9, test: 2.8, security: 2.5, data: 2.7, design: 3.0 },
    speed: "fast", agentic: 2.9,
  },
};

export function profileOf(model: string): ModelProfile | null {
  return MODEL_PROFILES[model] ?? null;
}
