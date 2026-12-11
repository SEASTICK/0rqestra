import { COMPACT_PLAN_FORMAT, COMPACT_PLAN_RULES, teamSection } from "../providers/history";
import type { TeamMember } from "../providers/types";
import { instructionsText, joinPrompt, type AgentRef, type PromptParts } from "./prompts";

// The Planner turns the Manager's brief into a plan (decision A6). Its answer is read like the
// Manager's own plan used to be, and validated again before it is shown.

// Dependencies only where a task needs another's delivered files (engine speed-up, fix 3). Work the brief already pins
// down (tests against a stated API and rules, a page against stated routes) starts at once, side by side; if the real
// names then differ, the app's integration check gives that task one follow-up to line them up (runner.ts integrate).
// A short plan (engine speed-up, fix 4): nothing starts until the plan is written, so every word of it delays the work.
// The compact format (the Manager's own, providers/history.ts) and no copying of the brief: a task that needs the details
// of a spec file references it, and gets the file itself.
// The compact rules without the per-task model choice (every agent keeps the model set for it, as before), and with the
// role that has each skill, so a task never asks for a skill its role does not have (a "test" task given to a Developer
// found no agent and the run had to re-plan).
export const PLANNER_RULES = COMPACT_PLAN_RULES.split("\n").filter((line) => !/^A task's "model" may only be/.test(line)).join("\n")
  + "\nGive each task the role that has the skill it requires: code a Developer, test a Tester, database a Database agent, research a Researcher, debug a Debugger.";

export const PLAN_SIZE_RULE = [
  "Keep the plan short: no work starts until it is written. One sentence before it; per task a goal of one or two sentences,",
  "at most 4 acceptance items, and decisions only for choices the brief leaves open. When the brief's details are in a project",
  "file (such as SPEC.md), do not copy them into the plan: give each task that needs them a reference to that file",
  "({\"file\": \"SPEC.md\", \"full\": true}) and say in its goal which part of it the task covers.",
].join(" ");

export const SPEC_FIRST_RULE = [
  "Dependencies: a task depends on another only when it cannot be written without that task's delivered files. Work that uses",
  "only an interface the brief spells out exactly (for example tests that go through the API routes and JSON the brief states, or",
  "a page written against stated routes and element ids) gets no dependsOn on the code behind that interface, so it starts at",
  "once next to that code; give it the spec as a reference. Code that imports or calls another task's module depends on that",
  "task unless the brief states that module's exported functions with their parameters and what each returns: names alone are",
  "not enough, because two tasks that guess a function's arguments or result differently write code that does not fit. When",
  "tasks that run side by side share an interface, write the same file names and exported names in the goal of each of them.",
  "If the real files differ, the app's integration check gives the task one follow-up to line them up. The app enforces",
  "this: a task whose goal or handoff names a file another task writes waits for that task. To let them run side by side",
  "anyway, add a top-level \"contracts\" list that pins the file's exports with their parameters and results, for example",
  "[{\"file\": \"src/bookings.ts\", \"exports\": [\"cancelBooking(db: DatabaseSync, id: number): boolean\"]}]: every task",
  "receives it and must follow it exactly.",
].join(" ");

export function plannerPrompt(brief: string, planner: AgentRef, team: TeamMember[], existing: string[], teamNow: string | null = null, usageLeft: string | null = null): string {
  return joinPrompt(plannerPromptParts(brief, planner, team, existing, teamNow, usageLeft));
}

// In two parts for the provider's prompt cache (prompts.ts PromptParts): the Planner's fixed rules and plan format first,
// then this request's brief, files and team.
export function plannerPromptParts(brief: string, planner: AgentRef, team: TeamMember[], existing: string[], teamNow: string | null = null, usageLeft: string | null = null): PromptParts {
  const stable = [
    "You are the Planner in a team of AI agents led by a Manager in the app 0rqestra.",
    ...instructionsText(planner),
    "The Manager has talked with the user and asks you for a plan the team can carry out.",
    [
      "Answer with one short sentence about the plan, then end with it exactly in this form, with nothing after it:",
      COMPACT_PLAN_FORMAT,
      PLANNER_RULES,
      PLAN_SIZE_RULE,
      "You cannot run tools or commands. Plan only work the agents can do by writing files.",
      SPEC_FIRST_RULE,
      "Never name a file as a task's input or reference unless it is in the list of existing files below or an earlier task delivers it. Do not guess file names. If the code is not yet known, the first task must find it (by searching with the computer access it has, starting from the folder the brief names) and report the real paths in its brief; later tasks use what that brief found.",
    ].join("\n"),
  ];
  const text = [
    `Your name in the team: ${planner.name}.`,
    `The Manager's brief:\n${brief}`,
    existing.length ? `Files already in the project folder: ${existing.join(", ")}` : "The project folder is empty.",
    teamSection(team),
    ...(usageLeft ? [`How much each subscription has left right now: ${usageLeft}. The person wants all of them used evenly so none runs out: when two agents suit a task about equally well, give it to the one whose tool has more left, and give little to a tool with under 25% left.`] : []),
    ...(teamNow ? [teamNow] : []),
  ];
  return { stable: stable.join("\n\n"), text: text.join("\n\n") };
}

const PLAN = /<orqestra-plan>\s*([\s\S]*?)\s*<\/orqestra-plan>\s*$/;

// The plan as JSON from the end of the Planner's answer, and the sentence before it.
export function extractPlan(text: string): { summary: string; value: unknown } {
  const match = PLAN.exec(text.trim());
  if (!match) throw new Error("The Planner's answer did not end with a plan.");
  let value: unknown;
  try {
    value = JSON.parse(match[1]!);
  } catch {
    throw new Error("The Planner's plan could not be read.");
  }
  return { summary: text.trim().slice(0, match.index).trim().slice(0, 600), value };
}
