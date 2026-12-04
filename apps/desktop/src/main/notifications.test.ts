import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReplyNotifications } from "./notifications";
import type { ChatEvent } from "./providers/types";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });
const completed: ChatEvent = { type: "completed", text: "Privat svar", usage: null, limits: [] };
function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-notifications-")); dirs.push(dir);
  const host = { supported: vi.fn(() => true), focused: vi.fn(() => false), show: vi.fn() };
  const file = path.join(dir, "notifications.json");
  return { host, file, service: new ReplyNotifications(file, host) };
}
describe("notiser om färdiga svar", () => {
  it("notifierar en gång per färdigt svar i bakgrunden utan att skicka svarstext", () => {
    const { host, service } = setup(); const watch = service.watch();
    watch({ type: "delta", text: "Privat" }); expect(host.show).not.toHaveBeenCalled();
    watch(completed); watch(completed);
    expect(host.show.mock.calls).toEqual([[]]);
    service.watch()(completed); expect(host.show).toHaveBeenCalledTimes(2);
  });
  it("notifierar inte när användaren läser i appen och inte senare för samma svar", () => {
    const { host, service } = setup(); const watch = service.watch();
    host.focused.mockReturnValue(true); watch(completed);
    host.focused.mockReturnValue(false); watch(completed);
    expect(host.show).not.toHaveBeenCalled();
  });
  it("notifierar inte för avbrutna, misslyckade eller tomma svar", () => {
    const { host, service } = setup();
    for (const event of [{ type: "cancelled", text: "halvt svar" }, { type: "failed", reason: "crashed", message: "error", text: "" }, { ...completed, text: " " }] as ChatEvent[]) {
      const watch = service.watch(); watch(event); watch(completed);
    }
    expect(host.show).not.toHaveBeenCalled();
  });
  it("sparar valet mellan omstarter och läser inställningen när svaret är klart", () => {
    const { host, file, service } = setup(); const watch = service.watch();
    service.save(false); watch(completed);
    expect(new ReplyNotifications(file, host).settings().replies).toBe(false);
    expect(host.show).not.toHaveBeenCalled();
    service.save(true); service.watch()(completed); expect(host.show).toHaveBeenCalledOnce();
  });
  it("ignorerar ogiltiga värden och visar inte ett val som inte kunde sparas", () => {
    const { file, service } = setup();
    expect(() => service.save("false")).toThrow();
    fs.mkdirSync(file);
    expect(() => service.save(false)).toThrow();
    expect(service.settings().replies).toBe(true);
  });
  it("hanterar system utan notiser och ett misslyckat notisanrop", () => {
    const { host, service } = setup(); host.supported.mockReturnValue(false);
    service.watch()(completed); expect(host.show).not.toHaveBeenCalled();
    host.supported.mockReturnValue(true); host.show.mockImplementation(() => { throw new Error("OS failure"); });
    expect(() => service.watch()(completed)).not.toThrow();
  });
});
