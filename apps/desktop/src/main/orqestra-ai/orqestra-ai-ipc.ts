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
    return { state: ai.currentState(), billing: billing.ok ? billing.billing : null, billingState: billing.ok ? "ready" : billing.state, models: ai.status().models.map((m) => m.id) };
  });
}
