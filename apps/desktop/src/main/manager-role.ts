import { isConnectionId, type TeamMember, type ToolId } from "./providers/types";
import { qualified } from "./team/assignment";

// Strict Manager role (Lightweight Manager, phase 2). When the person has an agent team, the model they chose as
// Manager only plans, delegates, coordinates and talks: it never writes or changes project code, analyses the code
// base, does specialist research or reviews code, not even as text in the chat. Everything here is deterministic:
// no model call checks the role.
//
// Where the rule is enforced (see docs/manager-fas1-granskning.md for the paths):
// - ChatService (chat-service.ts): which path a message may take (direct work goes to a specialist, never to the
//   Manager's own target), which tools may answer as Manager, and what of the Manager's reply is shown.
// - The adapters: a Manager request carries `coordinatorOnly`, and any tool step the provider still tries is ended
//   at once (claude-code.ts, codex.ts; gemini.ts already ends every tool step; Copilot's tools are switched off).
// - The team runner: a Manager is never a worker, reviewer or backup (plan.ts parsePlan, runner.ts TeamRun).

// A team is configured when the project's tree has at least one agent besides the Manager, whether or not that agent
// can work right now: busy, offline, signed out or out of usage, it is still a team. Ask anything has no tree; the
// window says whether the person has a team (`teamConfigured`).
export function isTeamConfigured(team: TeamMember[] | undefined, flag = false): boolean {
  if (team) return team.some((m) => m.role !== "Manager");
  return flag;
}

// Tools that can be held to coordination when they answer as Manager. Kimi Code has tools and no switch to turn them
// off, and its plain-text output does not show a tool step, so it cannot be held to the role (text-cli.ts).
const UNRESTRICTABLE = new Set<ToolId>(["kimi"]);
export const canCoordinateOnly = (tool: ToolId): boolean => !UNRESTRICTABLE.has(tool);

export const KIMI_BLOCKER = "Kimi cannot be held to the Manager's role (its tools cannot be turned off), and your project has an agent team. Choose Claude Code, Codex, Gemini, Copilot or an API connection as the Manager, or give Kimi to an agent in the tree.";
export const ASK_ANYTHING_BLOCKER = "This is specialist work (code, code analysis, a review or research). You have an agent team, so the Manager does not do it here: ask in a project, where the Manager hands it to the team.";
export const NO_SPECIALIST_BLOCKER = "Working directly is done by a Developer in your team (an agent that can do code work and may change files), not by the Manager, and none can do it now.";

// Specialist work, from the words of the message (no model call). Code in the message, a request for code, or a
// review, an analysis, debugging or research. Plain writing (an email, a summary) and questions about the project's
// status are not specialist work.
const HAS_CODE = /```|<orqestra-(?:file|edit)\b/;
const CODE_REQUEST = /(?<![\p{L}\p{N}_])(skriv|write|gör|make|skapa|create|generera|generate|ge mig|give me|visa|show|fixa|fix|ändra|change|lägg till|add|implementera|implement)(?![\p{L}\p{N}_])[^.?!\n]{0,50}(?<![\p{L}\p{N}_])(kod|koden|code|funktion\w*|functions?|skript\w*|scripts?|program\w*|klass\w*|class(es)?|komponent\w*|components?|regex\w*|sql|quer(y|ies)|tester|tests?|endpoints?|algoritm\w*|algorithms?)(?![\p{L}\p{N}_])/iu;
// A change to a named code file ("ändra färgen i index.html").
const CODE_FILE_WORK = /(?<![\p{L}\p{N}_])(skriv|write|gör|make|skapa|create|fixa|fix|ändra|change|lägg till|add|ta bort|remove|uppdatera|update|refaktorera|refactor)(?![\p{L}\p{N}_])[^\n]{0,80}[\w./-]+\.(js|mjs|cjs|ts|tsx|jsx|py|html?|css|scss|sql|json|java|kt|go|rs|cs|php|rb|swift|c|cpp|h|sh|ps1|ya?ml)(?![\p{L}\p{N}_])/iu;
const SPECIALIST = /(?<![\p{L}\p{N}_])(granska|granska koden|kodgranskning|code review|review (the|this|my|our)|analysera|kodanalys|analy[sz]e (the|this|my|our)|förklara (koden|funktionen|hur koden|vad koden)|explain (the|this|my) code|debugga|felsök|debug|research|researcha|undersök|investigate|ta reda på|kartlägg|look into|sök upp|look up|jämför (bibliotek|ramverk|verktyg|libraries|frameworks))(?![\p{L}\p{N}_])/iu;

export function isSpecialistWork(text: string): boolean {
  return HAS_CODE.test(text) || CODE_REQUEST.test(text) || CODE_FILE_WORK.test(text) || SPECIALIST.test(text);
}

// The specialist who does the work when the person works directly in a project that has a team: the first Builder in
// the tree (the tree's order) that can work directly now, with its own tool and model. Claude Code always can;
// Codex only with Run commands on (it works through its shell); an API connection through the Tool Engine.
// Phase 3 brings real role-based selection; this keeps the existing order (role, then the tree's order).
export interface DirectSpecialist { name: string; role: string; tool: ToolId; model: string | null }
// Phase 3: qualified by capability ("code") and permission (read and change files), in the order of the team's
// priority (assignment.ts), whatever the role is called.
export function directSpecialists(team: TeamMember[], ready: (tool: ToolId) => boolean, commands: boolean): DirectSpecialist[] {
  const members = team.map((m, i) => ({ ...m, id: `m${i}`, priority: m.priority ?? i }));
  return qualified(members, { capabilities: ["code"], permissions: ["read", "write"], role: "Developer" })
    .filter((m) => m.ready && m.tool)
    .filter((m) => {
      const tool = m.tool as ToolId;
      if (!ready(tool)) return false;
      if (tool === "claude") return true;
      if (tool === "codex") return commands;
      return isConnectionId(tool);
    })
    .map((m) => ({ name: m.name, role: m.role, tool: m.tool as ToolId, model: m.model ?? null }));
}

// What of the Manager's reply is shown with a team: fenced code blocks and file markup are left out, so the chat can
// never carry code the Manager wrote. Visual blocks (a chart, graph, 3D surface, figure or diagram) stay: they are data
// the window draws itself (ui/visuals.mjs VISUAL_LANGS), never run, and the Manager is asked to write them
// (visual-format.ts). A streaming filter (deltas) and the same rule for the finished text.
export const CODE_LEFT_OUT = "\n[Code left out: with an agent team the Manager does not write code. Ask for it, and the Manager hands it to the team.]\n";
export const VISUAL_BLOCKS: ReadonlySet<string> = new Set(["plot", "plot3d", "chart", "figure", "mermaid"]);
const visualFence = (info: string) => VISUAL_BLOCKS.has(info.trim().split(/\s+/)[0]!.toLowerCase());

export function withoutSpecialistOutput(text: string): string {
  return text
    .replace(/```([^\n`]*)[\s\S]*?(```|$)/g, (block, info: string) => (visualFence(info) ? block : CODE_LEFT_OUT))
    .replace(/<orqestra-(file|edit)\b[^>]*>[\s\S]*?(<\/orqestra-\1>|$)/g, CODE_LEFT_OUT)
    .replace(new RegExp(`(${CODE_LEFT_OUT.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*)+`, "g"), CODE_LEFT_OUT);
}

export class CoordinatorFilter {
  private pending = "";
  private mode: "text" | "code" | "visual" = "text";
  // A delta in, the part that may be shown out (possibly empty). Text that could be the start of a fence is held, and
  // an opening fence is held until its first line says whether it is a visual block.
  push(delta: string): string {
    this.pending += delta;
    let out = "";
    for (;;) {
      const at = this.pending.indexOf("```");
      if (at < 0) break;
      if (this.mode === "text") {
        const lineEnd = this.pending.indexOf("\n", at + 3);
        if (lineEnd < 0) {
          out += this.pending.slice(0, at);
          this.pending = this.pending.slice(at);
          return out;
        }
        if (visualFence(this.pending.slice(at + 3, lineEnd))) {
          out += this.pending.slice(0, lineEnd + 1);
          this.mode = "visual";
        } else {
          out += this.pending.slice(0, at) + CODE_LEFT_OUT;
          this.mode = "code";
        }
        this.pending = this.pending.slice(lineEnd + 1);
      } else {
        if (this.mode === "visual") out += this.pending.slice(0, at + 3);
        this.mode = "text";
        this.pending = this.pending.slice(at + 3);
      }
    }
    const keep = this.pending.endsWith("``") ? 2 : this.pending.endsWith("`") ? 1 : 0;
    if (this.mode !== "code") out += this.pending.slice(0, this.pending.length - keep);
    this.pending = this.pending.slice(this.pending.length - keep);
    return out;
  }
}
