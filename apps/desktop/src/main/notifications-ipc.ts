import path from "node:path";
import { app, ipcMain, Notification, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { ReplyNotifications } from "./notifications";

export function registerNotificationIpc(isTrusted: (event: IpcMainInvokeEvent) => boolean, getWindow: () => BrowserWindow | null): ReplyNotifications {
  const notices = new Set<Notification>();
  const service = new ReplyNotifications(path.join(app.getPath("userData"), "notifications.json"), {
    supported: () => Notification.isSupported(),
    focused: () => {
      const window = getWindow();
      return !window || window.isDestroyed() || (window.isFocused() && !window.isMinimized());
    },
    show: () => {
      const notice = new Notification({ title: "0rqestra", body: "Your reply is ready. Open 0rqestra to read it." });
      notices.add(notice);
      const release = () => notices.delete(notice);
      notice.once("close", release);
      notice.once("failed", release);
      notice.once("click", () => {
        release();
        const window = getWindow();
        if (!window || window.isDestroyed()) return;
        if (window.isMinimized()) window.restore();
        window.show();
        window.focus();
      });
      try { notice.show(); } catch { release(); }
    },
  });
  const guard = (event: IpcMainInvokeEvent) => { if (!isTrusted(event)) throw new Error("Rejected IPC from an untrusted sender."); };
  ipcMain.handle("notifications:settings", event => { guard(event); return service.settings(); });
  ipcMain.handle("notifications:save", (event, replies: unknown) => { guard(event); return service.save(replies); });
  return service;
}
