// A shared upstream identity (not the model name or the Orqestra connection).
// OpenRouter's upstream is variable; treat it as its own route, not a verified independent author.
export function upstreamFamily(model: string | null): string {
  const name = (model ?? "").toLowerCase();
  if (/^(claude|anthropic[/:])/.test(name)) return "anthropic";
  if (/^(gpt-|openai[/:]|o[1-9](?:-|$))/.test(name)) return "openai";
  if (/^(gemini|google[/:])/.test(name)) return "google";
  if (/^deepseek(?:[-/:]|$)/.test(name)) return "deepseek";
  if (/^openrouter(?:[-/:]|$)/.test(name)) return "openrouter";
  if (/^(grok|xai)(?:[-/:]|$)/.test(name)) return "xai";
  if (/^groq(?:[-/:]|$)/.test(name)) return "groq";
  if (/^cloudflare(?:[-/:]|$)/.test(name)) return "cloudflare";
  if (/^(kimi|moonshot)(?:[-/:]|$)/.test(name)) return "kimi";
  if (/^(cohere|command|aya)(?:[-/:]|$)/.test(name)) return "cohere";
  return name;
}

// A small, deterministic arithmetic request is not an expert analysis merely because it says "calculate".
export function routineArithmetic(message: string): boolean {
  const m = message.trim();
  if (m.length > 150 || /[\n;]|\b(bevisa|prove|härled|derive|förklara|explain|optimera|optimize)\b/i.test(m)) return false;
  return /\d[\d., ]*\s*%\s*(av|of)\s*\d/i.test(m) || /\d\s*[+×÷·*/−-]\s*\d/.test(m);
}

// Proportional collaboration: one bounded peer pass on complex in-chat work, never a swarm.
export function needsPeerReview(score: number, quality: number): boolean {
  return score >= 2.5 || quality >= 4.5;
}
