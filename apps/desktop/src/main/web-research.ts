// Central web research: Orqestra searches the web itself (the Orqestra AI gateway's /search) whenever a question needs
// current or specific facts about the world, and hands every model the same real sources. A model's own tools or
// training cut-off then no longer decide whether "the latest quarterly report of company X" is answered from facts.
// Decided in code from the words of the message (no model call); the search model itself tries other phrasings.

export interface WebSource { url: string; title: string; age: string | null }
export interface WebResearch { found: boolean; notes: string; sources: WebSource[]; queries: string[]; costMicros: number | null; model: string | null }
export type WebSearch = (query: string, context: string, opts?: { projectId?: string; signal?: AbortSignal }) => Promise<WebResearch | { error: string; code: string }>;
// Asks the person whether this search may leave the computer (access/direct-approvals.ts). Yes or no.
export type WebPermit = (query: string) => Promise<boolean>;

// A search the person did not allow: nothing is sent, and the model is told why there are no sources.
export const DECLINED = { error: "You chose not to allow web search for this message.", code: "declined" } as const;
export function withPermit(search: WebSearch, permit?: WebPermit | null): WebSearch {
  if (!permit) return search;
  return async (query, context, opts) => (await permit(query)) ? search(query, context, opts) : { ...DECLINED };
}

// Current or dated facts: news, prices, reports, people in roles, "latest", years from now on.
const CURRENT = /\b(senaste|latest|aktuell\w*|current\w*|just nu|right now|idag|today|i år|this year|nyhet\w*|news|kvartalsrapport\w*|delårsrapport\w*|årsredovisning\w*|bokslutskommuniké\w*|quarterly|interim report|annual report|earnings|resultat(?:et)? för|aktie\w*|stock\w*|share price|börs\w*|kurs(?:en)?|marknadsvärde|market cap|värdering|valuation|utdelning\w*|dividend\w*|prognos\w*|forecast|guidance|pris(?:et|er)? på|price of|kostar|vd|ceo|grundare|founder|ägare|owner|förvärv\w*|acquisition|uppköp|lansera\w*|launch\w*|släpp\w*|release date|version|uppdatering|update[sd]?|väder|weather|valet|election|20(2[5-9]|[3-9]\d))\b/i;
// Asking about a named organisation, product or person: "analysera Enity Holding", "vad gör Klarna", "who is …".
const ENTITY_ASK = /\b(analysera|analyse|analyze|research|undersök|granska|jämför|compare|berätta om|tell me about|vad gör|what does|vem är|who is|vilka är|who are|hur går det för|how is .{1,40} doing|fakta om|facts about|information om|information about|sök|search|leta upp|look up|hitta|find)\b/i;
const PROPER_NAME = /\b[A-ZÅÄÖ][\p{L}&.-]{2,}(?:\s+(?:[A-ZÅÄÖ][\p{L}&.-]+|AB|ASA|Inc\.?|Ltd|Holding|Group|Bank|plc|SE|AG))*\b/u;
// Not about the world: their own code, a file, maths, a definition, a translation, small talk.
const OFFLINE = /^(hej|hi|hello|tack|thanks|ok)\b|\b(min kod|my code|this code|den här koden|filen|the file|översätt|translate|bevisa|prove|derivera|integrera|räkna ut|calculate|förklara (?:begreppet|vad)|what is the definition)\b/i;

// Whether a message needs a web search before it is answered.
export function needsWebSearch(text: string): boolean {
  const t = text.trim();
  if (t.length < 8 || OFFLINE.test(t)) return false;
  if (CURRENT.test(t)) return true;
  // A named entity asked about (skip the first word, which is capitalised anyway).
  const rest = t.replace(/^\S+\s*/, "");
  return ENTITY_ASK.test(t) && PROPER_NAME.test(rest);
}

// The search itself: the message, shortened; the search model rewrites it into queries.
export function searchQuery(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, 300);
}

// What every model is given: the sources by number, what they say, and the rules for using them.
export function webContext(r: WebResearch, today = new Date()): string {
  const date = today.toISOString().slice(0, 10);
  const sources = r.sources.map((s, i) => `[${i + 1}] ${s.title} — ${s.url}${s.age ? ` (${s.age})` : ""}`).join("\n");
  const searched = r.queries.length ? `Searches made: ${r.queries.map((q) => `"${q}"`).join(", ")}.` : "";
  const rules = [
    "Use these results for every current or specific fact, and cite them inline as [n](url). Do not add facts about the",
    "entity from memory that the sources do not support; say what is missing instead.",
    "Never replace the person's entity with another that only has a similar name, and never recommend one. If a result",
    "is about a similarly named entity, say it is a different one.",
  ];
  if (!r.found) rules.push(
    "The searches did NOT clearly find what was asked about. Do not claim it does not exist. Say which searches were made,",
    "what was found instead (if anything, clearly as a different thing), and ask the person for the exact name, a link or",
    "the country, in one short question.",
  );
  return [`Web search by Orqestra (${date}). ${searched}`, sources ? `Sources:\n${sources}` : "Sources: none found.", r.notes ? `What the sources say:\n${r.notes}` : "", rules.join("\n")].filter(Boolean).join("\n\n");
}

// The answer when no search could be made (search off or failed): the model may not pretend to know.
export const DECLINED_SEARCH_RULE = [
  "This question needs current facts, but the person chose not to allow a web search for this message. Answer from what",
  "you reliably know, say plainly that current sources were not checked, and date what you give. Never invent figures",
  "or sources. Say they can allow web search and ask again for a checked answer.",
].join("\n");

export const NO_SEARCH_RULE = [
  "This question needs current facts, but no web search could be made. Say plainly that you could not check current",
  "sources and that your knowledge may be out of date. Never claim a company, person or product does not exist because",
  "you do not know it, and never suggest a different one with a similar name. Give what you reliably know, dated.",
].join("\n");
