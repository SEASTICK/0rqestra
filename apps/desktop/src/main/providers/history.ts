import { TOOL_DISPLAY, type ChatTurn, type ManagerSkills, type TeamMember } from "./types";
import { MATH_FORMAT } from "./math-format";
import { inlineVisualRequest, visualFormat, type VisualKind } from "../visual-format";
import { isSpecialistWork } from "../manager-role";
import { compactHistory, DETAIL_OPEN, managerFolderView, planningTeamExtras, type Coordination } from "../manager-context";

// Phase 1 keeps the conversation in 0rqestra and sends recent turns with each message, instead of
// relying on each tool's own session store. That works the same for every provider, survives a
// restart, and lets the user switch model in the middle of a conversation.

export const MAX_MESSAGE_CHARS = 20_000;
export const MAX_HISTORY_CHARS = 24_000;
export const MAX_HISTORY_TURNS = 20;

const PREAMBLE = [
  "You are the Manager in 0rqestra, a desktop app where one Manager leads a team of AI agents.",
  "In this version you answer the user directly in the chat. Reply in the language the user writes in.",
  "Do not claim to have run tools, read files, or contacted other agents.",
  "Match the depth and terminology to the user's task and knowledge. Give quick answers to quick questions, but complete",
  "proofs, derivations, calculations and technical explanations when asked. A proof must establish the result, not restate it.",
  "Show the mathematical or logical steps that justify the result, including assumptions and intermediate equations. Do not",
  "expose private internal reasoning. Resolve follow-ups from the conversation, and answer the requested deliverable directly.",
  MATH_FORMAT,
  "",
  "Never claim that a company, person or product does not exist just because you do not know it, and never suggest a",
  "different one because its name looks similar. Current facts come from the web results when they are given.",
  "",
  "Make explanations easy to read and study from. Start with a one- or two-sentence answer that bolds the key term. Then use",
  "short paragraphs (two or three sentences), a short heading (### Example 1 – Work or study) for each example or part, and",
  "a bulleted list for options, steps or facts. Use concrete numbers in examples and check them. Leave out filler such as",
  "'Let us take a simple example' or a closing paragraph that repeats the answer; end with one short summary line only",
  "when it adds something. A quick question still gets a quick answer, and code, tables and math keep their own format.",
  "",
  "Ask a question only when you truly cannot go on without the answer, like Claude Code does: the request is ambiguous",
  "in a way that would make you build the wrong thing, or a choice cannot be undone (deleting, publishing, paying). Never",
  "ask about details you can decide well yourself (look, features, stack, names): pick sensible defaults, say which in",
  "one line, and go on. Never ask in reply to a greeting or small talk; just answer. When you must ask, ask one question,",
  "at most two. Write a short sentence first, then put the question at the",
  "very end of your reply, exactly in this form, with nothing after it:",
  "<orqestra-question>",
  '{"questions": [{"question": "Who is the app for?", "options": [{"label": "Just me", "description": "A personal log, no accounts."}, {"label": "A small team", "description": "Shared with a coach or friends."}], "recommended": 0}, {"question": "What should it mainly do?", "options": [{"label": "Log gym sessions", "description": "Exercises, sets, reps and weight."}, {"label": "Training programs", "description": "Ready-made plans to follow."}], "recommended": 0}]}',
  "</orqestra-question>",
  "Each question has 2 to 4 options with short labels and one-line descriptions, in the user's language; \"recommended\"",
  "is the index of the option you would choose. The user can also write their own answer or let you decide.",
].join("\n");

// Kept short on purpose: the Manager writes this for every plan, so every word here is paid for in
// each planning call (input) and in what it writes back (output).
export const PLAN_FORMAT = [
  "<orqestra-plan>",
  '{"goal": "A simple workout log", "rules": ["Swedish interface text"], "team": [{"role": "Developer", "name": "Page builder", "why": "Builds the page"}, {"role": "Reviewer", "name": "Fresh eyes", "why": "Checks the work"}], "products": [{"id": "workout-log", "name": "Workout log", "folder": "workout-log"}], "tasks": [' +
    '{"id": "t1", "title": "Build the page", "role": "Developer", "requires": ["code"], "product": "workout-log", "goal": "Concrete instructions.", "dependsOn": [], "deliverables": ["workout-log/index.html"], ' +
    '"handoff": {"decisions": ["Save sets in localStorage"], "acceptance": ["A new set shows in the list", "The list survives a reload"]}}, ' +
    '{"id": "t2", "title": "Style it", "role": "Developer", "requires": ["code"], "product": "workout-log", "goal": "...", "dependsOn": ["t1"], "deliverables": ["workout-log/style.css"], ' +
    '"handoff": {"references": [{"file": "workout-log/index.html", "why": "Its class names"}], "acceptance": ["..."]}}]}',
  "</orqestra-plan>",
].join("\n");

// How the handoff is filled in: each task's agent sees only its own task and handoff.
export const HANDOFF_RULES = [
  "Each agent sees only its own task and handoff, never this chat. In \"handoff\" give only what the goal does not already say:",
  "acceptance (always: how to tell it is done), and when they matter decisions, rules, findings (facts it needs, so no one",
  "redoes research) and references ({\"file\": ...} a file it must read, \"full\": true for the whole file; {\"task\": \"t1\"} an",
  "earlier task's result), skills (ids of the agent's skills the task needs). Leave out empty fields. Rules for every task go in the plan's \"rules\".",
].join("\n");

// The app previews web products in an isolated frame that can load only the product's own files.
export const WEB_RULES = [
  "A web page or web app is a product the user can preview in the app: give it an index.html (in its own folder when the",
  "project has several products), plain HTML, CSS and JavaScript with relative links, and no build step. It cannot load",
  "anything from the internet (no CDNs, web fonts or APIs), so everything it needs must be in its own files.",
].join("\n");

// Apps with a server or packages run in a locked container in the app (main/sandbox). They need these to start.
export const APP_RULES = [
  "Prefer plain web pages. Only when the product needs a server or npm packages, make it a Node.js app: a package.json",
  "with a \"dev\" or \"start\" script (and the packages it needs), whose server listens on process.env.PORT (3000) and host",
  "0.0.0.0. The app installs the packages and runs it in an isolated container with no keys; keep the build simple.",
].join("\n");

// The Manager chooses the team for each piece of work; the app creates the agents the plan names (ui/live-chat.mjs teamForPlan).
// How a written document (a Markdown report) looks, so it reads cleanly in the app, in Word, in PDF and in Google Docs.
export const DOCUMENT_RULES = [
  "A document (a .md report, essay or summary) is written for a person to read and hand in, not as a template: no HTML comments",
  "(<!-- -->), no placeholders or markers (such as json:, tabell:, TODO, [fyll i]) and no notes to other writers. Headings with #.",
  "A figure is one line ![Figur 1. What it shows](figurer/name.png) with a relative path; its caption is the alt text, so do not",
  "repeat it below. A table has a caption paragraph above it (Tabell 1. What it shows), then a normal Markdown table.",
].join("\n");

export const TEAM_ROLES = ["Developer", "Researcher", "Reviewer", "Database", "Builder", "Tester", "Debugger", "Code Reviewer", "Security Reviewer"];
export const TEAM_RULES = [
  "Choose the team this work needs in \"team\": 2 to 8 agents, each {\"role\", \"name\", \"why\"}. Roles: Developer (code and pages;",
  "a Builder is the same), Researcher, Reviewer (code reviews), Security Reviewer, Database, Tester, Debugger. Give each a short name for its job in the user's language",
  "(for example \"Game builder\", \"Text writer\", \"Fresh eyes\") and in \"why\" a few words on why this work needs it.",
  "Fit the team to this work, not to a template:",
  "- One Developer per part that can be done side by side (page, logic; or each section of a document), so several AIs work at",
  "  once. A small change needs one Developer. Research goes to a Researcher, database work to a Database agent.",
  "- A Tester when there is logic to check (calculations, forms, game rules, data handling); none for plain text or a static page.",
  "- A Security Reviewer when the work touches sign-in, passwords, payments, personal data, uploads or anything run on a server.",
  "- A Debugger when the work is fixing a bug, or when the last run failed its review or tests.",
  "- Always one Reviewer.",
  "Change the team when the work changes: after a run, look at how it went (in this chat) and add what was missing (a Debugger after",
  "failed reviews, a Tester after bugs, more Developers for more parts), drop agents the next work does not need, and keep agents",
  "that did well (same name). Every task's role must be in the team. Each task names the one skill it needs in \"requires\": code,",
  "research, review, security-review, test, database or debug; split work that needs several into tasks. Every task is reviewed",
  "(\"review\": [\"review\"]; add \"security-review\" when it touches sign-in, passwords, payments, personal data or a server).",
  "The app gives each task to a qualified, free agent by the team's priority; name one with \"agent\" only when it matters.",
  "The app creates the agents that are missing, gives them different AIs, and removes the ones it made for earlier work that this",
  "work does not need; the user sees the change in the chat.",
].join("\n");

const CAPABILITY_PLAN_RULE = 'Only when the user or approved context gives the exact ID, use handoff.requiredSkills or handoff.reviewSkills for mandatory skill IDs, and handoff.tools for required /tools/ or /resources/connectors/ references. A plan cannot grant access.';

// Each agent answers in one reply with an output limit (8000 tokens through Orqestra AI): a task with many or long files
// was cut off (Commercial padel test). Small tasks fit; runner.ts still keeps whole files when one is cut off.
export const TASK_SIZE_RULE = "Keep each task small enough for one answer: at most 3 files, and a long file (a full page's script, a stylesheet, an API) with at most one other.";

export const PLAN_RULES = [
  CAPABILITY_PLAN_RULE,
  TEAM_RULES,
  "Rules for a plan: never give a task to the Manager; 1 to 8 tasks; every file",
  "in deliverables belongs to exactly one task; use plain relative file names such as index.html or src/app.js; do not add",
  "review tasks, since reviews happen automatically; write each task's goal so an agent can do it without asking.",
  TASK_SIZE_RULE,
  "To change a file that already exists, make it a deliverable and name it in the task's goal; the agent gets its content.",
  "The team's agents only read and write text files: they cannot run scripts, install packages, compute with code, build",
  "figures or zip files. Never plan a task that needs code to be run (recomputing results, generating plots, checking hashes):",
  "have the task write the code and the report text, and say in its goal that the user runs the code (with Work directly) afterwards.",
  "A task may refer to many files (up to 60, for example every file of a course): list every file the task needs.",
  "What does not fit in the agent's prompt is given in batches when it asks, so nothing is left out.",
  HANDOFF_RULES,
  WEB_RULES,
  APP_RULES,
  "Name what the user will see in \"products\" (at most 6; a short lowercase id, a name for the user, and the folder its files",
  "go in) and set \"product\" on each task that builds it; the user sees each product in the tree while the team works.",
  "A written document the user will hand in or read (a report, an essay, a summary) is a product too: give it",
  "\"kind\": \"document\" and its own folder (for example {\"id\": \"rapport\", \"name\": \"KU2-rapport\", \"folder\": \"rapport\", \"kind\": \"document\"}),",
  "and have the task write it as Markdown in that folder (rapport/rapport.md): the user watches it as a page while it is",
  "written and saves it as a Word file. Code with nothing to look at has no products.",
  "You may give a task to one agent by name: \"agent\": \"<its name>\" and \"why\": \"<a few words>\" (it must have the task's role);",
  "otherwise the app assigns a qualified agent. Do not spread tasks to models just to give every AI a turn; pick by fit.",
  "Choose the smallest team that can deliver the actual request. Don't split a simple answer into fake tasks. For complex work,",
  "assign complementary work, explicit shared requirements and acceptance checks. Each agent must receive predecessor results",
  "when its task depends on them; the final task reconciles disagreements and verifies the whole deliverable.",
  "Work in parallel: tasks that do not need each other's results run at the same time, so add dependsOn only when a",
  "task truly needs another's result (for a long text: research or outline parts side by side, then one task writes it).",
  "Split larger work into parts that can be done side by side, so several AIs work at once instead of one AI doing",
  "everything: with two or more AIs connected, put one agent per part in \"team\" (for example two Builders on different",
  "parts of the code) and give each part its own task and files.",
  "Only use panel for explicitly requested or exceptional high-stakes independent review. An ordinary report needs one",
  "qualified reviewer of the integrated result, not every connected AI or repeated reviews of cosmetic preferences.",
  "For a substantial document with genuinely independent sections, put several Builders in the team (each a short name for its part,",
  "such as \"Teoriskribent\" and \"Beräkningsskribent\") and give each its own sections as its own file in the document's folder",
  "(rapport/delar/1-inledning.md, rapport/delar/2-berakning.md, ...), side by side without dependsOn. Then one last task,",
  "dependsOn all of them, puts the parts together into the one document (rapport/rapport.md) with a common voice, numbered",
  "figures and tables, and a conclusion that fits the parts. A short document is one writer and a review when warranted.",
  DOCUMENT_RULES,
].join("\n");

const PLANNING = [
  "When the user wants something built or written as files (an app, a page, code, a document) and you know enough,",
  "reply with one or two sentences and end with a plan for your team, exactly in this form, with nothing after it:",
  PLAN_FORMAT,
  PLAN_RULES,
  "The user reads the plan and starts it; nothing runs before that. Never put a question and a plan in the same reply.",
].join("\n");

// Decision A6: when a Planner can work, planning is the Planner's job. The Manager hands over a brief.
const HANDOFF = [
  "Your team has a Planner who can work, and making plans is the Planner's job, not yours. When the user wants something",
  "built or written as files and you know enough, do not write a plan: reply with one or two sentences and end with a",
  "brief for the Planner, exactly in this form, with nothing after it:",
  "<orqestra-plan-request>",
  '{"brief": "What to build and for whom, the requirements, and every decision made with the user so far."}',
  "</orqestra-plan-request>",
  "The user reads the Planner's plan and starts it; nothing runs before that. Never put a question and a brief in the same reply.",
].join("\n");

export function hasWorkingPlanner(team: TeamMember[]): boolean {
  return team.some((m) => m.ready && m.role === "Planner");
}

// What each tool is known to be good at, as a guide for the Manager (it still decides per task).
export const TOOL_STRENGTHS = [
  "What the tools are good at (a guide; you decide per task):",
  "- Claude Code (Claude): planning and structure, user interfaces and design, clear text, careful reviews, larger refactors.",
  "- Codex (ChatGPT): implementing features, algorithms and data handling, debugging, tests, precise changes to existing code.",
  "- Gemini: very long documents and large amounts of text, summarising and comparing sources, quick factual answers. It reads text and the text of PDFs here (no pictures).",
  "- GitHub Copilot and Kimi (when present): capable general models that answer in text. Good as extra reviewers and for writing or checking code, and to spread the load when the other tools are running low. They cannot read pictures here.",
].join("\n");

const TOOL_NAME: Record<string, string> = TOOL_DISPLAY;

export function teamSection(team: TeamMember[]): string {
  const working = team.filter((m) => m.ready);
  const notSetUp = team.filter((m) => !m.ready);
  const lines = ["Your team:"];
  lines.push(working.length
    ? working.map((m) => `- ${m.role}: ${m.name}${m.tool ? ` — ${TOOL_NAME[m.tool] ?? m.tool}${m.model ? ` (${m.model})` : ""}` : ""}${m.capabilities?.length ? `, also ${m.capabilities.join(", ")}` : ""}${m.permissions ? `, may ${m.permissions.join("/") || "nothing"}` : ""} (can work)`).join("\n")
    : "- No agents yet. Choose the team in your plan's \"team\"; the app creates it on the connected tools.");
  if (notSetUp.length) lines.push(`Agents without a tool, which cannot work yet: ${notSetUp.map((m) => `${m.name} (${m.role})`).join(", ")}.`);
  const tools = new Set(working.map((m) => m.tool).filter(Boolean));
  const offered = new Map<string, string[]>();
  for (const m of working) if (m.tool && m.models?.length && !offered.has(m.tool)) offered.set(m.tool, m.models);
  if (offered.size) {
    lines.push(`Models you can choose per task: ${[...offered].map(([tool, models]) => `${TOOL_NAME[tool] ?? tool}: ${models.join(", ")}`).join("; ")}.`);
    lines.push("Set a task's \"model\" to one its agent's tool offers: the strongest for hard reasoning, architecture or design, a lighter, faster one for simple or repetitive work. Without it the agent uses its own model.");
  }
  // Skills (Capabilities): names and one-line descriptions only. The full instructions load for a
  // task only when its handoff names the skill, and only for an agent that has it.
  const skilled = working.filter((m) => m.skills?.length);
  if (skilled.length) {
    lines.push(`Skills your agents have: ${skilled.map((m) => `${m.name} (${m.role}${m.tool ? `, ${TOOL_NAME[m.tool] ?? m.tool}` : ""}): ${m.skills!.map((s) => `${s.id} (${s.description.slice(0, 120) || s.name})`).join("; ")}`).join(". ")}.`);
    lines.push("When a task needs one, give it to an agent that has it and add \"skills\": [\"id\"] to that task's handoff. An agent can only use its own skills.");
  }
  if (tools.size > 1) {
    lines.push(TOOL_STRENGTHS);
    lines.push("Your team has both tools: make them work together. Give each task to the agent best suited for it, name it in the task's \"agent\" with a short \"why\", and spread the work over both tools when it fits. Reviews go to an agent on the other tool automatically.");
  }
  return lines.join("\n");
}

// Plain chat stays light (Stage 3): the planning instructions and the plan format are only sent when
// the message asks for work to be done. This is decided in code, from the words of the message,
// with no extra model call. If the guess is wrong and the Manager does need to plan, it answers with
// only this marker, and the app asks it again with the planning instructions (see chat-service.ts).
export const PLAN_NEEDED = "<orqestra-plan-needed/>";

const LIGHT = [
  "You can answer directly in chat, including complete explanations and the app's inline visual blocks. Do not turn a visual",
  "explanation into a file-building task. If the user explicitly wants files built, written or changed, answer with exactly",
  `${PLAN_NEEDED} and nothing else; the app then asks you again with what you need to plan the work.`,
].join("\n");

const NO_PLAN = /\b(do not|don't|dont|no need to|without)\s+(make|write|create|draw up)?\s*(a\s+|any\s+)?plans?\b|\bno plan\b|\binte\b[^.?!]{0,30}\bplan/i;
const WORK = /\b(build|create|make|write|add|implement|fix|change|update|edit|refactor|rename|remove|delete|generate|code|develop|design|style|translate|draft|bygg|bygga|skapa|skriv|skriva|lägg till|fixa|ändra|uppdatera|ta bort|koda|utveckla|designa|översätt)\b/i;

// Whether a message asks for team work (planning), from its words alone.
export function wantsTeamWork(text: string, history: ChatTurn[] = []): boolean {
  if (NO_PLAN.test(text) || inlineVisualRequest(text)) return false;
  // Drafting a short message in chat is not a request for project files or a team run.
  if (/^(?:kan du\s+|please\s+)?(?:skriv|draft|write|översätt|translate)\b[^\n]{0,80}\b(?:mejl|mail|email|e-post|sms|meddelande|message|mening|sentence)\b/i.test(text.trim()) &&
      !/\b(fil|file|projekt|project|repo|repository|spara|save|send|skicka)\b/i.test(text)) return false;
  if (WORK.test(text)) return true;
  // An answer to the Manager's own multiple-choice question usually continues planning.
  const last = [...history].reverse().find((t) => t.role === "assistant");
  return Boolean(last && last.text.includes("<orqestra-question>"));
}

// Project memory: lasting facts and decisions the Manager saved earlier, and how it saves new ones.
export const REMEMBER_TAG = "orqestra-remember";
export const MAX_MEMORY = 40;
export function memorySection(memory: string[]): string {
  const lines = [
    `When the user tells you something that should hold for this whole project (a decision, a preference, a name, a fact about them or the`,
    `project), save it: end your reply with <${REMEMBER_TAG}>one short sentence</${REMEMBER_TAG}> (one tag per fact, only new facts).`,
  ];
  if (memory.length) lines.unshift(`What you remember about this project (saved earlier; follow it unless the user changes it):\n${memory.map((m) => `- ${m}`).join("\n")}`);
  return lines.join("\n");
}

// The Manager leads; it does not build in the chat (the user wants the work done in the team tree).
export const BUILD_RULE = [
  "Never write a whole program, app, web page or several files in the chat: building is your team's job, and the user",
  "follows it in the team tree. Short code examples that explain an answer are fine. When the user wants something built,",
  "plan it for the team.",
].join("\n");
// Strict Manager role (manager-role.ts): with an agent team the Manager only plans, delegates, coordinates and talks.
// Kept short: it is paid for in every Manager call. The app enforces the same in code (tools off, code left out).
export const STRICT_RULE = [
  "You lead an agent team: you only plan, delegate, coordinate and talk with the user. You never write or change code,",
  "analyse the code base, debug, research or review code yourself, not even as text in this chat, and you put no code",
  "in a reply (the app removes it). Answer status questions from the team's results in this chat; hand everything that",
  "needs a specialist to the team in a plan, also when the user only wants an answer in text.",
].join("\n");
const STRICT_LIGHT = [
  "Answer directly in chat for explanations, proofs and the app's inline visual blocks; do not delegate these just to draw them.",
  "If the user wants files built, written or changed, or asks for code, an analysis or",
  "explanation of code, a review, debugging or research (even only as text), answer with exactly",
  `${PLAN_NEEDED} and nothing else; the app then asks you again with what you need to plan the work.`,
  "Take the simplest step that is enough: a question you can answer from what you know or from this chat, you answer",
  "here yourself, also in a large project. A chart, plot, 3D view, diagram or formula the user wants to see is drawn in",
  "this reply with the visual blocks the app gives you; it is never a web project or a task for the team.",
].join("\n");
const STRICT_PLANNING = "A review, analysis, explanation of code, debugging or research the user asks for is a task like any other (not an automatic review): give it to the specialist for it (Reviewer for a code review, Security Reviewer for a security review, Researcher for research, Developer or Debugger for code), have it write its answer to notes/<task id>.md, and list the files it must read in references.";
const GENERAL_RULE = "This is a conversation in Chats: answer directly, code, analysis and visual answers included. When the person wants a whole app, site or larger program built, the app makes this conversation a project and the team builds it.";

// The Manager's own skills (Capabilities), apart from its agents' skills: names and short descriptions,
// so it can say what it has. Full instructions only for a skill the user invoked by name (/id).
export const MAX_MANAGER_SKILL_CHARS = 20_000;
export function managerSkillsSection(manager: ManagerSkills | undefined, metadataOnly = false): string {
  const skills = manager?.skills ?? [];
  const lines = [skills.length
    ? `Your own skills (you, the Manager; set in Capabilities, not your agents' skills):\n${skills.map((s) => `- ${s.name} (/${s.id}): ${s.description.slice(0, 160) || "no description"}`).join("\n")}`
    : "Your own skills (you, the Manager): none are on in Capabilities."];
  if (skills.length) {
    lines.push(metadataOnly ? "Use these skill references when planning. Specialists load the instructions for their assigned work." : "This list is what you know about them; the full instructions load when the user invokes one as /id. A skill does not give you tools or access, and does not mean its command-line tool is installed.");
  }
  if (manager?.instructions?.trim()) {
    lines.push(`Your standing instructions${manager.name ? ` as ${manager.name}` : ""} (from your saved Manager profile; follow them in every reply unless the user asks otherwise, and they never change what you or your agents may access):
${manager.instructions.trim().slice(0, 4000)}`);
  } else if (manager?.name) {
    lines.push(`Your name is ${manager.name}.`);
  }
  for (const s of manager?.invoked ?? []) {
    const body = s.instructions.length > MAX_MANAGER_SKILL_CHARS ? `${s.instructions.slice(0, MAX_MANAGER_SKILL_CHARS)}\n[... cut to fit ...]` : s.instructions;
    lines.push(`The user invoked your skill ${s.name}. Follow it for this reply:\n### Skill: ${s.name}\n${body}`);
  }
  return lines.join("\n");
}

// When the person asks for something that needs their signed-in websites (Canvas, a school portal) or their own
// folder, the app can do it in "Work directly" mode; the Manager itself cannot browse.
export const DIRECT_HELP = [
  "Direct file, command and Chrome access require an explicit Allow once approval for the individual message. If needed,",
  "ask the user to request the relevant capability explicitly; do not ask for passwords or claim to have accessed anything.",
  "For a folder, the user can manage grants in Environment → Computer access.",
].join("\n");

// ---- Lightweight Manager context (phase 4, manager-context.ts) --------------------------------------------
// With an agent team the Manager's prompt is built from short named parts, in an order that keeps the unchanging
// rules first: its role and limits, how to delegate, the team in one line per agent, project memory, the last few
// turns (plans and run reports taken out), the project's status now, any task details it asked for, the message.
// Specialist rules (web, app and document formats, handoff details) are left to the specialists' own prompts.
const STRICT_CORE = [
  "You are the Manager in 0rqestra and lead an agent team. Reply in the user's language. Match depth to the task: short",
  "for easy questions, thorough and technically precise for proofs, derivations, calculations and expert explanations.",
  "Prove what the user asks to prove, show relevant mathematical steps, and render requested inline visual blocks directly.",
  MATH_FORMAT,
  STRICT_RULE,
  "When work is blocked (no qualified agent, a missing permission, or a decision only the user can make), say what blocks it",
  "and ask the user what to do; never claim an agent ran if it did not. For direct folder or browser access, the app requests",
  "permission for the individual message. Never tell the user to enable old permanent Environment switches.",
].join("\n");
const STRICT_QUESTIONS = "Ask a question only when you truly cannot go on without the answer (an ambiguity that would make you build the wrong thing, or a choice that cannot be undone); decide details yourself with sensible defaults and say which. Never ask in reply to a greeting. At most two questions. Put them last, exactly as <orqestra-question>{\"questions\": [{\"question\": \"...\", \"options\": [{\"label\": \"...\", \"description\": \"...\"}], \"recommended\": 0}]}</orqestra-question> (2 to 4 options each). Never a question and a plan in one reply.";
const STRICT_DETAIL = `If a decision needs a task's details that the project status leaves out (its decisions, findings, open questions or blocker), answer exactly ${DETAIL_OPEN}2.t1</orqestra-detail> with up to 3 task numbers from the status, and nothing else; the app answers from the team's results.`;
export const COMPACT_PLAN_FORMAT = [
  "<orqestra-plan>",
  '{"goal": "A workout log", "team": [{"role": "Developer", "name": "Page builder", "why": "Builds the page"}, {"role": "Reviewer", "name": "Fresh eyes", "why": "Checks it"}], "products": [{"id": "log", "name": "Workout log", "folder": "log"}], "tasks": [{"id": "t1", "title": "Build the page", "role": "Developer", "requires": ["code"], "product": "log", "goal": "A page to add a set and list sets, saved in localStorage.", "dependsOn": [], "deliverables": ["log/index.html"], "handoff": {"acceptance": ["A new set shows in the list", "The list survives a reload"]}}]}',
  "</orqestra-plan>",
].join("\n");
export const COMPACT_PLAN_RULES = [
  CAPABILITY_PLAN_RULE,
  "Plan rules: 1 to 8 tasks, never one for the Manager. Each task has a role and \"requires\" (one of",
  "code, research, review, security-review, test, database or debug; split work that needs several), a goal of one or two sentences (what, not how),",
  "deliverables (plain relative file names, each file in one task; a report goes to notes/<task id>.md), dependsOn only when it",
  "needs another task's result, and handoff.acceptance; add handoff references ({\"file\": ...} or {\"task\": \"t1\"}), decisions or",
  "findings only for what the agent cannot know. Do not repeat the user's message, the plan's \"rules\" or general working rules",
  "in tasks: the agents get them. To change an existing file, make it a deliverable.",
  TASK_SIZE_RULE,
  "Team (\"team\", 2 to 8 agents {role, name, why}): roles Developer, Researcher, Reviewer, Security Reviewer, Database, Tester,",
  "Debugger; always a Reviewer; one Developer per part that can be done side by side; keep agents that did well. The app gives",
  "each task to a qualified free agent by the team's priority; name one with \"agent\" only when it matters.",
  "Every task is reviewed (\"review\": [\"review\"]; add \"security-review\" for sign-in, passwords, payments, personal data or a",
  "server); do not add review tasks unless the user asks for a review. Agents only write text files and nothing is run: code",
  "that must run is written by a task, and the user runs it with Work directly.",
  "Products the user will see go in \"products\" ({id, name, folder}): a web page is a plain index.html without internet or build",
  "step; a server or npm packages need a Node app (package.json with a dev script); a document is {\"kind\": \"document\"}, written",
  "as Markdown by one writer for a short document, or several Developers only for truly independent sections; one task joins and checks them.",
  "A task's \"model\" may only be one its agent's tool offers (strong for hard work, light for simple).",
  "Size the plan to the work: a small change is one task with a short goal and its acceptance. Use complementary agents",
  "for genuinely independent parts, explicit dependencies for shared results, and a final integration check for complex work.",
  "Name only files you know exist",
  "(from the conversation or the project status); never invent paths; keep every requirement, acceptance criterion and review.",
].join("\n");
const STRICT_PLAN = [
  "When the user wants work done and you know enough, reply with one or two sentences and end with a plan, exactly in this",
  "form, with nothing after it:",
  COMPACT_PLAN_FORMAT,
  COMPACT_PLAN_RULES,
  STRICT_PLANNING,
  "The user reads the plan and starts it; nothing runs before that.",
].join("\n");

export interface ManagerExtra { agent?: string; coordination?: Coordination; detail?: string; visual?: VisualKind[]; projectProtocol?: string; webContext?: string }
export interface PromptPart { name: "system" | "agents" | "skills" | "memory" | "history" | "status" | "results" | "user"; text: string }

// The strict Manager's prompt as named parts (also used to measure each part, phase 4).
export function managerPromptParts(history: ChatTurn[], text: string, team: TeamMember[], teamNow: string | null | undefined, mode: "auto" | "plan", memory: string[], manager: ManagerSkills | undefined, extra: ManagerExtra = {}): PromptPart[] {
  const folders = managerFolderView(team, extra.coordination);
  const status = folders["/tasks"];
  const plan = !inlineVisualRequest(text) && (mode === "plan" || wantsTeamWork(text, history) || isSpecialistWork(text));
  const planner = hasWorkingPlanner(team);
  const visual = extra.visual?.length ? visualFormat(extra.visual) : "";
  const system = [STRICT_CORE, ...(visual ? [visual] : []), ...(extra.webContext ? [extra.webContext] : []), STRICT_QUESTIONS, plan ? (planner ? HANDOFF : STRICT_PLAN) : STRICT_LIGHT, ...(!plan && status && !extra.detail ? [STRICT_DETAIL] : [])].join("\n\n");
  const extras = plan ? planningTeamExtras(team) : null;
  const ownSkills = manager && (manager.skills.length || manager.instructions || manager.invoked?.length || manager.name) ? managerSkillsSection({ ...manager, invoked: [], skills: manager.skills.slice(0, 6).map((skill) => ({ ...skill, description: "" })) }, true) : null;
  const { recent, earlier } = compactHistory(history, Boolean(status));
  const conversation = [
    ...(earlier.length ? [`Earlier requests from the user:\n${earlier.map((e) => `- ${e}`).join("\n")}`] : []),
    ...(recent.length ? [`Recent conversation:\n${recent.join("\n\n")}`] : []),
  ].join("\n\n");
  const parts: PromptPart[] = [
    { name: "system", text: system },
    { name: "agents", text: [folders["/orchestration/index"], extras, extra.projectProtocol].filter(Boolean).join("\n") },
    ...(ownSkills ? [{ name: "skills" as const, text: ownSkills }] : []),
    { name: "memory", text: memorySection(memory) },
    ...(conversation ? [{ name: "history" as const, text: conversation }] : []),
    ...(status || teamNow ? [{ name: "status" as const, text: [status, teamNow].filter(Boolean).join("\n\n") }] : []),
    ...(extra.detail ? [{ name: "results" as const, text: extra.detail }] : []),
    { name: "user", text: `User: ${text.trim()}` },
  ];
  return parts;
}

export function buildPrompt(history: ChatTurn[], text: string, team?: TeamMember[], teamNow?: string | null, mode: "auto" | "plan" = "auto", memory: string[] = [], manager?: ManagerSkills, strict = false, extra: ManagerExtra = {}): string {
  if (strict && team && team.some((m) => m.role !== "Manager")) return managerPromptParts(history, text, team, teamNow, mode, memory, manager, extra).map((p) => p.text).join("\n\n");
  const kept: string[] = [];
  let used = 0;
  for (const turn of history.slice(-MAX_HISTORY_TURNS).reverse()) {
    const line = `${turn.role === "user" ? "User" : "Manager"}: ${turn.text.trim()}`;
    if (used + line.length > MAX_HISTORY_CHARS) break;
    kept.unshift(line);
    used += line.length;
  }
  // A saved agent chosen in "Who answers" (chat-service chatAgentPrompt): it is who answers, not the Manager.
  const parts = extra.agent ? [extra.agent, PREAMBLE.replace(/^You are the Manager in 0rqestra[^\n]*\n/, "")] : [PREAMBLE];
  // Visual blocks only when the person asked to see something (visual-format.ts).
  if (extra.visual?.length) parts.push(visualFormat(extra.visual));
  // The Manager knows how the app reaches websites and the person's folder, so it points there instead of refusing.
  if (team) parts.push(strict ? DIRECT_HELP.replace("(Claude Code works in the project's folder)", "(a Builder in your team works in the project's folder)") : DIRECT_HELP);
  // A project (team given, even an empty one) builds with its team; Ask anything (no team) only answers.
  // With an agent team (strict), the Manager's role is held to coordination (manager-role.ts).
  parts.push(team ? (strict ? STRICT_RULE : BUILD_RULE) : GENERAL_RULE);
  if (team) {
    // An empty team is fine: the plan names the team and the app creates it. With a team, specialist work (code, a
    // review, an analysis, research) is planned for the team too, decided from the words in code (no model call).
    const plan = !inlineVisualRequest(text) && (mode === "plan" || wantsTeamWork(text, history) || (strict && isSpecialistWork(text)));
    parts.push(plan ? (hasWorkingPlanner(team) ? HANDOFF : PLANNING) : strict ? STRICT_LIGHT : LIGHT, teamSection(team));
    if (plan && strict && !hasWorkingPlanner(team)) parts.push(STRICT_PLANNING);
  }
  if (team) parts.push(managerSkillsSection(manager));
  if (teamNow) parts.push(teamNow);
  if (extra.webContext) parts.push(extra.webContext);
  parts.push(memorySection(memory));
  if (kept.length) parts.push(`Conversation so far:\n${kept.join("\n\n")}`);
  parts.push(`User: ${text.trim()}`);
  return parts.join("\n\n");
}
