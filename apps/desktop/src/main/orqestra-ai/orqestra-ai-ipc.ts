import { ipcMain, type IpcMainInvokeEvent } from "electron";
import type { OrqestraAI } from "./orqestra-ai";

// AI & Billing reads Orqestra AI through these. In Orqestra Dev (no Orqestra AI) they answer "off".
export function registerOrqestraAIIpc(isTrusted: (event: IpcMainInvokeEvent) => boolean, ai: OrqestraAI | null, changed: () => void): void {
  const guard = (event: IpcMainInvokeEvent) => {
    if (!isTrusted(event)) throw new Error("Rejected IPC from an untrusted sender.");
  };
  // The person's credits this month and Orqestra AI's state; refresh reads the gateway again.
  ipcMain.handle("orqestra-ai:billing", async (event, refresh: unknown) => {
    guard(event);
    if (!ai) return { state: "off", billing: null, models: [] };
    const before = ai.currentState();
    await ai.refresh(refresh === true);
    if (ai.currentState() !== before) changed();
    const billing = await ai.billing();
    return { state: ai.currentState(), billing: billing.ok ? billing.billing : null, billingState: billing.ok ? "ready" : billing.state, models: ai.status().models.map((m) => m.id), listed: ai.listed() };
  });
  // Settings → AI: the models the person switched off. Kept by the window and sent again at every start.
  ipcMain.handle("orqestra-ai:set-off-models", (event, ids: unknown) => {
    guard(event);
    if (!ai) return [];
    const off = ai.setOff(ids);
    changed();
    return off;
  });
  // Settings → AI: the customer's data rules ("no_retention" leaves out models whose AI company keeps requests).
  ipcMain.handle("orqestra-ai:set-data-policy", (event, policy: unknown) => {
    guard(event);
    if (!ai) return null;
    const set = ai.setDataPolicy(policy);
    changed();
    return set;
  });
  const micros = (v: unknown) => (v === null ? null : typeof v === "number" ? v : NaN);
  // The person's own monthly cap (micro-dollars, or null to remove it).
  ipcMain.handle("orqestra-ai:set-budget", async (event, value: unknown) => {
    guard(event);
    if (!ai) return { ok: false, message: "Orqestra AI is part of the customer app." };
    return ai.setBudget(micros(value));
  });
  // A shared project's budget and use, and setting it (the team's owner).
  ipcMain.handle("orqestra-ai:project-usage", async (event, project: unknown) => {
    guard(event);
    if (!ai) return { ok: false, message: "Orqestra AI is part of the customer app." };
    return ai.projectUsage(String(project ?? ""));
  });
  ipcMain.handle("orqestra-ai:set-project-budget", async (event, project: unknown, value: unknown) => {
    guard(event);
    if (!ai) return { ok: false, message: "Orqestra AI is part of the customer app." };
    return ai.setProjectBudget(String(project ?? ""), micros(value));
  });
}
