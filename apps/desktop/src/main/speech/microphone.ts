import { ipcMain, systemPreferences, type IpcMainInvokeEvent } from "electron";

// Whether the operating system lets the app use the microphone, asked before voice input records (ui/VoiceInput.jsx).
// Electron's permission handler (security.ts) decides for the page; this is the system's own setting on top of it:
// on macOS the person is asked once (the text is NSMicrophoneUsageDescription in package.json), on Windows it is
// "Let desktop apps access your microphone" in the privacy settings. Elsewhere the answer is "unknown" and the page
// simply tries.
export type MicrophoneAccess = "granted" | "denied" | "restricted" | "unknown";

export interface MicrophoneSystem {
  platform: NodeJS.Platform;
  status: () => string;
  ask: () => Promise<boolean>;
}

export async function microphoneAccess(system: MicrophoneSystem): Promise<MicrophoneAccess> {
  if (system.platform !== "darwin" && system.platform !== "win32") return "unknown";
  let status: string;
  try {
    status = system.status();
  } catch {
    return "unknown";
  }
  if (status === "not-determined" && system.platform === "darwin") {
    try {
      return (await system.ask()) ? "granted" : "denied";
    } catch {
      return "unknown";
    }
  }
  if (status === "granted" || status === "denied" || status === "restricted") return status;
  return "unknown";
}

export const MICROPHONE_ACCESS_CHANNEL = "speech:microphone-access";

export function registerMicrophoneIpc(isTrusted: (event: IpcMainInvokeEvent) => boolean): void {
  const system: MicrophoneSystem = {
    platform: process.platform,
    status: () => systemPreferences.getMediaAccessStatus("microphone"),
    ask: () => systemPreferences.askForMediaAccess("microphone"),
  };
  ipcMain.handle(MICROPHONE_ACCESS_CHANNEL, (event) => {
    if (!isTrusted(event)) throw new Error("Rejected IPC from an untrusted sender.");
    return microphoneAccess(system);
  });
}
