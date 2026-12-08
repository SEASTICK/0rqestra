// Visual answers (docs/orchestra-plan.md, "The right way to explain"): the router reads what the person wants to see,
// and only then does a model get the instruction for the fitting block types. Orqestra draws every block with
// established libraries in the window (ui/visuals.mjs), the same whichever model wrote it. Nothing a model writes is
// run as code: each block is data, checked before it is drawn.

export type VisualKind = "plot" | "plot3d" | "chart" | "figure" | "diagram";

// What the person asks to see, read from the message itself (not the subject): a function or curve, a surface or 3D
// shape, data to compare, a process with steps, or a figure of a situation. Swedish and English.
const ASK_TO_SEE = /\b(visualisera\w*|visualisering\w*|visualiser\w*|visualiz\w*|visualis\w*|illustrera\w*|illustrate|åskådliggör\w*|visa (det |detta |hur )?(grafiskt|visuellt|med en bild)|rita\w*|skissa\w*|sketch|draw|plotta\w*|plot|graf\w*|graph\w*|diagram\w*|chart|figur\w*|figure|bild(?:er|en|erna)?|bidler|picture(?:s)?|images?)\b/i;
const SURFACE = /\b(3d|3-d|tredimensionell\w*|three-dimensional|yta|ytan|ytor|surface|f\s*\(\s*x\s*,\s*y\s*\)|z\s*=)/i;
const FUNCTION = /\b(funktion\w*|function|kurva\w*|curve|y\s*=|f\s*\(\s*x\s*\)|sinus\w*|cosinus\w*|sin\s*\(|cos\s*\(|exponential\w*|exponentiell\w*|parabel\w*|parabola|derivata\w*|derivative|lutning|slope|asymptot\w*|nollställe\w*|ekvation\w*|equation)\b/i;
const PARAMETER = /\b(parameter\w*|reglage|slider|hur (ändras|påverkar|förändras)|how does .{1,40} (change|affect)|när .{1,30} (ökar|minskar|ändras))\b/i;
const DATA = /\b(stapeldiagram|cirkeldiagram|linjediagram|bar chart|pie chart|line chart|histogram|statistik\w*|statistics|jämför\w* (siffror|data|värden|priser|resultat)|compare (the )?(numbers|data|values|prices|results)|över tid|over time|trend\w*|andel\w*|procent per|per år|per month|per månad)\b/i;
const NUMBERS = /(\d[\d\s.,]*\s*(%|kr|sek|usd|st|år|kg|m|°)?[,;\s]+){4,}/i;
const PROCESS = /\b(flödesschema\w*|flowchart|flow chart|processen?|process|arbetsflöde\w*|workflow|tidslinje\w*|timeline|beslutsträd\w*|decision tree|sekvensdiagram\w*|sequence diagram|livscykel\w*|lifecycle|steg för steg hur|the steps of)\b/i;
const SITUATION = /\b(frikroppsdiagram\w*|free[- ]body|kraftdiagram\w*|krafter\w* på|forces on|balk\w*|beam|fackverk\w*|truss|triangel\w*|triangle|vektor\w*|vector|vinkel\w*|angle|geometri\w*|geometry|krets\w*|circuit|lutande plan\w*|inclined plane|pendel\w*|pendulum|utbud och efterfrågan|supply and demand)\b/i;

// An explicit visual explanation is an inline answer, not a request for a separate app or files.
// "Skapa en roterbar 3D-yta för z = …" asks to see a surface without a word like "visualisera".
const MAKE = /\b(skapa|gör|bygg|rita|visa|create|make|build|draw|show|generate|generera)\b/i;
const asksToSee = (text: string) => ASK_TO_SEE.test(text) || (MAKE.test(text) && SURFACE.test(text) && /\b(3d|3-d|yta|ytan|surface|z\s*=)/i.test(text));
// Work on the project or by the team is never an inline answer, whatever it also asks to see.
const PROJECT_WORK = /\b(med teamet|with the team|teamet ska|agenterna|the agents|(?:uppdatera|ändra|update|change|edit|bygg|build) .{0,30}(?:projekt|project)\w*)\b/i;
export function inlineVisualRequest(message: string): boolean {
  return asksToSee(message) && !PROJECT_WORK.test(message) && !/\b(website|web page|webpage|web app|application|app|webbsida|hemsida|webbapp|applikation|(?:save|export|download|spara|exportera|ladda ner) .{0,30}(?:file|fil|png|pdf|svg)|(?:write|create|build|edit|update|add|skriv|skapa|bygg|ändra|uppdatera|lägg till) .{0,45}(?:report|document|rapport|dokument|presentation|repo|repository|codebase|kodbas|file|fil)(?:s|en|et|er|erna)?)\b/i.test(message);
}

export function presentationNeed(message: string): VisualKind[] {
  const text = message.slice(0, 4000);
  const asks = asksToSee(text);
  const kinds = new Set<VisualKind>();
  if (SURFACE.test(text) && (asks || FUNCTION.test(text))) kinds.add("plot3d");
  // A surface's own formula (z = sin(x)·cos(y)) is not also a 2D graph.
  if (!kinds.has("plot3d") && FUNCTION.test(text) && (asks || PARAMETER.test(text))) kinds.add("plot");
  // "En interaktiv graf … med reglage": a graph with sliders is a plot of x, even when no formula is named.
  if (!kinds.has("plot3d") && asks && PARAMETER.test(text) && /\b(graf\w*|graph\w*|plot\w*|kurva\w*|curve)\b/i.test(text)) kinds.add("plot");
  if (DATA.test(text) || (asks && NUMBERS.test(text))) kinds.add("chart");
  if (PROCESS.test(text) && (asks || /\b(förklara|explain|beskriv|describe|hur går|how does)\b/i.test(text))) kinds.add("diagram");
  if (SITUATION.test(text) && (asks || /\b(förklara|explain|beräkna|calculate|bestäm|determine)\b/i.test(text))) kinds.add("figure");
  // Asked to see something, with nothing more specific: the model picks between a figure and a chart.
  if (asks && !kinds.size) { kinds.add("figure"); if (NUMBERS.test(text)) kinds.add("chart"); }
  return [...kinds];
}

const INTRO = [
  "Visuals: the app can draw a few kinds of fenced blocks in your reply. Add one only when it makes the answer clearly",
  "easier to understand, never as decoration, and at most two per reply. Write the explanation as usual around it; the",
  "block does not replace the text. If the user asks for an image, diagram or visualization of an explanation, actually",
  "emit at least one matching block in this reply. Do not merely describe how to draw it, claim you cannot draw it, ask",
  "whether they want one, or delegate to a website. These blocks render directly in chat. For a proof, draw the geometry",
  "and explain how each visual element corresponds to the equations. Only plan a separate product when explicitly requested.",
  "Each block holds data only in the exact form below (JSON with double quotes, no",
  "comments). Math inside a block is plain formula text, not LaTeX.",
].join("\n");

const FORMS: Record<VisualKind, string> = {
  plot: [
    "A graph of functions of x, with optional sliders for parameters:",
    "```plot",
    '{"title": "y = a·sin(b·x)", "x": [-6.28, 6.28], "y": [-3, 3], "functions": [{"expr": "a*sin(b*x)", "label": "a·sin(bx)"}], "params": [{"name": "a", "min": 0, "max": 3, "value": 1, "step": 0.1, "label": "amplitude"}, {"name": "b", "min": 0.5, "max": 4, "value": 1, "step": 0.5}]}',
    "```",
    "expr uses x, the params' names, numbers, + - * / ^, parentheses and sin cos tan asin acos atan sinh cosh tanh exp log",
    "log10 sqrt abs floor ceil round min max sign, with the constants pi and e. \"y\" (the visible range) and \"params\" are",
    "optional; at most 4 functions and 4 params.",
  ].join("\n"),
  plot3d: [
    "A rotatable surface z = f(x, y), with optional sliders:",
    "```plot3d",
    '{"title": "z = sin(x)·cos(y)", "x": [-3.14, 3.14], "y": [-3.14, 3.14], "z": "a*sin(x)*cos(y)", "params": [{"name": "a", "min": 0.5, "max": 2, "value": 1, "step": 0.1}]}',
    "```",
    "z uses x, y, the params' names and the same functions as a graph.",
  ].join("\n"),
  chart: [
    "A chart of data (kind: bar, line, scatter or pie):",
    "```chart",
    '{"title": "Sales per year", "kind": "bar", "x": ["2023", "2024", "2025"], "series": [{"name": "Sweden", "y": [12, 15, 19]}, {"name": "Norway", "y": [8, 9, 13]}], "xLabel": "Year", "yLabel": "MSEK"}',
    "```",
    "Use only numbers the person gave or that are well established; never invent data. A pie has one series.",
  ].join("\n"),
  figure: [
    "A teaching figure in SVG (forces, a beam, a triangle with angles, a circuit, a labelled sketch):",
    "```figure",
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 160"><line x1="20" y1="120" x2="300" y2="120" stroke="black" stroke-width="3"/><text x="160" y="145" text-anchor="middle" font-size="14">L = 4 m</text></svg>',
    "```",
    "Only plain shapes (line, rect, circle, ellipse, polygon, polyline, path, text, g, marker and defs for arrowheads) with",
    "presentation attributes. No style, script, links, images, foreignObject or animation. Dark strokes on a light",
    "background, readable labels, a viewBox and no fixed width or height.",
  ].join("\n"),
  diagram: [
    "A flowchart or process as a Mermaid diagram (flowchart, sequenceDiagram, stateDiagram-v2, timeline or pie):",
    "```mermaid",
    "flowchart LR",
    "  A[Idea] --> B{Feasible?}",
    "  B -- Yes --> C[Build]",
    "  B -- No --> A",
    "```",
    "No click handlers, links or HTML in labels.",
  ].join("\n"),
};

const ORDER: VisualKind[] = ["plot", "plot3d", "chart", "figure", "diagram"];

// The instruction for these kinds only (a plain question gets none: it costs nothing and draws nothing).
export function visualFormat(kinds: readonly VisualKind[]): string {
  const wanted = ORDER.filter((k) => kinds.includes(k));
  if (!wanted.length) return "";
  return [INTRO, ...wanted.map((k) => FORMS[k])].join("\n\n");
}

// The words shown in a reply's details: "text + interactive graph".
export function presentationLabel(kinds: readonly VisualKind[]): string | null {
  if (!kinds.length) return null;
  const names: Record<VisualKind, string> = { plot: "interactive graph", plot3d: "rotatable 3D surface", chart: "chart", figure: "figure", diagram: "flowchart" };
  return `text + ${ORDER.filter((k) => kinds.includes(k)).map((k) => names[k]).join(" or ")}`;
}


// The service can detect a missing requested visual before completing the reply. The UI still validates
// and sanitizes every block before drawing it; presence here is not a guarantee of renderability.
export function hasInlineVisual(text: string, kinds: readonly VisualKind[]): boolean {
  if (/<orqestra-plan(?:-needed|-request)?[>\s/]/i.test(text)) return false;
  const allowed = new Set(kinds.map(kind => kind === "diagram" ? "mermaid" : kind));
  for (const match of text.matchAll(/```(plot3d|plot|chart|figure|mermaid)[ \t]*\r?\n([\s\S]*?)\r?\n```/gi)) {
    const kind = match[1]!.toLowerCase();
    const body = match[2]!.trim();
    if (!allowed.has(kind as "plot" | "plot3d" | "chart" | "figure" | "mermaid") || !body) continue;
    if (kind === "figure") { if (/<svg\b[^>]*>[\s\S]+<\/svg>/i.test(body)) return true; }
    else if (kind === "mermaid") return true;
    else { try { const data: unknown = JSON.parse(body); if (data && typeof data === "object" && !Array.isArray(data)) return true; } catch { /* malformed block */ } }
  }
  return false;
}

export function withoutVisualPlan(text: string): string {
  return text.replace(/<orqestra-plan(?:-needed|-request)?(?:\s[^>]*)?\/>/gi, "")
    .replace(/<orqestra-plan(?:-request)?\b[^>]*>[\s\S]*?(?:<\/orqestra-plan(?:-request)?>|$)/gi, "").trim();
}
