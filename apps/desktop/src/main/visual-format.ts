// Visual answers (docs/orchestra-plan.md, "The right way to explain"): the router reads what the person wants to see,
// and only then does a model get the instruction for the fitting block types. Orqestra draws every block with
// established libraries in the window (ui/visuals.mjs), the same whichever model wrote it. Nothing a model writes is
// run as code: each block is data, checked before it is drawn.

export type VisualKind = "plot" | "plot3d" | "chart" | "figure" | "diagram";

// What the person asks to see, read from the message itself (not the subject): a function or curve, a surface or 3D
// shape, data to compare, a process with steps, or a figure of a situation. Swedish and English.
const ASK_TO_SEE = /\b(visualisera\w*|visualize|visualise|illustrera\w*|illustrate|åskådliggör\w*|visa (det |detta |hur )?(grafiskt|visuellt|med en bild)|rita\w*|skissa\w*|sketch|draw|plotta\w*|plot|graf\w*|graph\w*|diagram\w*|chart|figur\w*|figure|bild som visar|picture of)\b/i;
const SURFACE = /\b(3d|3-d|tredimensionell\w*|three-dimensional|yta|ytan|ytor|surface|f\s*\(\s*x\s*,\s*y\s*\)|z\s*=)/i;
const FUNCTION = /\b(funktion\w*|function|kurva\w*|curve|y\s*=|f\s*\(\s*x\s*\)|sinus\w*|cosinus\w*|sin\s*\(|cos\s*\(|exponential\w*|exponentiell\w*|parabel\w*|parabola|derivata\w*|derivative|lutning|slope|asymptot\w*|nollställe\w*|ekvation\w*|equation)\b/i;
const PARAMETER = /\b(parameter\w*|reglage|slider|hur (ändras|påverkar|förändras)|how does .{1,40} (change|affect)|när .{1,30} (ökar|minskar|ändras))\b/i;
const DATA = /\b(stapeldiagram|cirkeldiagram|linjediagram|bar chart|pie chart|line chart|histogram|statistik\w*|statistics|jämför\w* (siffror|data|värden|priser|resultat)|compare (the )?(numbers|data|values|prices|results)|över tid|over time|trend\w*|andel\w*|procent per|per år|per month|per månad)\b/i;
const NUMBERS = /(\d[\d\s.,]*\s*(%|kr|sek|usd|st|år|kg|m|°)?[,;\s]+){4,}/i;
const PROCESS = /\b(flödesschema\w*|flowchart|flow chart|processen?|process|arbetsflöde\w*|workflow|tidslinje\w*|timeline|beslutsträd\w*|decision tree|sekvensdiagram\w*|sequence diagram|livscykel\w*|lifecycle|steg för steg hur|the steps of)\b/i;
const SITUATION = /\b(frikroppsdiagram\w*|free[- ]body|kraftdiagram\w*|krafter\w* på|forces on|balk\w*|beam|fackverk\w*|truss|triangel\w*|triangle|vektor\w*|vector|vinkel\w*|angle|geometri\w*|geometry|krets\w*|circuit|lutande plan\w*|inclined plane|pendel\w*|pendulum|utbud och efterfrågan|supply and demand)\b/i;

// Distinguish an in-chat illustration from a software deliverable. Be conservative when the
// user asks for an app, a file, an existing project's changes or explicit team work.
const VISUAL_OBJECT = /(?:^|[^\p{L}])(3d(?:[- ]?(?:yta|graf|visualisering|surface|plot|view|visualization))?|3-d|tredimensionell\p{L}*|rotaterbar\p{L}*|roterbar\p{L}*|plot3d|surface|graf\p{L}*|graph\p{L}*|plot\p{L}*|diagram\p{L}*|chart\p{L}*|figur\p{L}*|figure|frikroppsdiagram\p{L}*|flowchart|reglage|sliders?)(?![\p{L}])/iu;
const EXPLICIT_WORK = /(?:^|[^\p{L}])(app(?:en|ar|lication)?|webbapp\p{L}*|webbsid\p{L}*|webbplats\p{L}*|hemsid\p{L}*|website|web\s?page|html|css|javascript|repository|repo|github|fil(?:en|er|erna)?|files?|projekt\p{L}*|project|team(?:et)?|agents?|agenter|exportera|export|download|ladda ner|implementera|implement|koda|programmera)(?![\p{L}])/iu;
const VISUAL_ACTION = /(?:^|[^\p{L}])(skapa|gör|bygg|rita|visa|visualisera|illustrera|plotta|create|make|build|draw|show|visualize|visualise|illustrate|plot|generate|generera)(?![\p{L}])/iu;
export function isInlineVisualRequest(message: string): boolean {
  const text = message.slice(0, 4000);
  return VISUAL_ACTION.test(text) && VISUAL_OBJECT.test(text) && !EXPLICIT_WORK.test(text);
}

export function presentationNeed(message: string): VisualKind[] {
  const text = message.slice(0, 4000);
  const asks = ASK_TO_SEE.test(text) || isInlineVisualRequest(text);
  const kinds = new Set<VisualKind>();
  if (SURFACE.test(text) && (asks || FUNCTION.test(text))) kinds.add("plot3d");
  if (!kinds.has("plot3d") && FUNCTION.test(text) && (asks || PARAMETER.test(text))) kinds.add("plot");
  if (DATA.test(text) || (asks && NUMBERS.test(text))) kinds.add("chart");
  if (PROCESS.test(text) && (asks || /\b(förklara|explain|beskriv|describe|hur går|how does)\b/i.test(text))) kinds.add("diagram");
  if (SITUATION.test(text) && (asks || /\b(förklara|explain|beräkna|calculate|bestäm|determine)\b/i.test(text))) kinds.add("figure");
  // Interactive savings and similar parameterized graphs can be represented as a function of x.
  if (isInlineVisualRequest(text) && PARAMETER.test(text) && !kinds.has("plot3d") && /\b(graf\w*|graph\w*|plot\w*)\b/i.test(text)) kinds.add("plot");
  // Asked to see something, with nothing more specific: the model picks between a figure and a chart.
  if (asks && !kinds.size) { kinds.add("figure"); if (NUMBERS.test(text)) kinds.add("chart"); }
  return [...kinds];
}

const INTRO = [
  "Visuals: the app can draw a few kinds of fenced blocks in your reply. Add one only when it makes the answer clearly",
  "easier to understand, never as decoration, and at most two per reply. Write the explanation as usual around it; the",
  "block does not replace the text. Each block holds data only, exactly in the form below (JSON with double quotes, no",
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
