import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  directory: "", handlers: new Map<string, (...args: unknown[]) => unknown>(),
  supported: true, notices: [] as { options: unknown; show: ReturnType<typeof vi.fn>; events: Map<string, () => void> }[],
}));
vi.mock("electron", () => ({
  app: { getPath: () => fake.directory },
  ipcMain: { handle: (name: string, handler: (...args: unknown[]) => unknown) => fake.handlers.set(name, handler) },
  Notification: class {
    static isSupported() { return fake.supported; }
    events = new Map<string, () => void>();
    show = vi.fn();
    constructor(public options: unknown) { fake.notices.push(this); }
    once(event: string, handler: () => void) { this.events.set(event, handler); }
  },
}));
import { registerNotificationIpc } from "./notifications-ipc";

afterEach(() => { fs.rmSync(fake.directory, { recursive: true, force: true }); fake.handlers.clear(); fake.notices.length = 0; });
function setup() {
  fake.directory = fs.mkdtempSync(path.join(os.tmpdir(), "orq-notification-ipc-"));
  const window = { isDestroyed: () => false, isFocused: () => false, isMinimized: () => true, restore: vi.fn(), show: vi.fn(), focus: vi.fn() };
  const service = registerNotificationIpc(event => Boolean((event as unknown as { trusted: boolean }).trusted), () => window as never);
  return { service, window };
}
describe("notisernas Electron-koppling", () => {
  it("skyddar inställningskanalerna och kontrollerar värdet", () => {
    setup();
    for (const name of ["notifications:settings", "notifications:save"]) expect(() => fake.handlers.get(name)!({}, true)).toThrow(/untrusted/);
    expect(() => fake.handlers.get("notifications:save")!({ trusted: true }, "false")).toThrow(/Invalid/);
    expect(fake.handlers.get("notifications:save")!({ trusted: true }, false)).toEqual({ replies: false, supported: true });
  });
  it("visar en riktig systemnotis med fast text och återställer appen vid klick", () => {
    const { service, window } = setup();
    service.watch()({ type: "completed", text: "Privat text som inte ska läcka", usage: null, limits: [] });
    expect(fake.notices).toHaveLength(1);
    expect(JSON.stringify(fake.notices[0]!.options)).not.toContain("Privat");
    expect(fake.notices[0]!.show).toHaveBeenCalledOnce();
    fake.notices[0]!.events.get("click")!();
    expect(window.restore).toHaveBeenCalledOnce(); expect(window.show).toHaveBeenCalledOnce(); expect(window.focus).toHaveBeenCalledOnce();
  });
  it("visar ingen notis om appfönstret har fokus", () => {
    const { service, window } = setup(); window.isFocused = () => true; window.isMinimized = () => false;
    service.watch()({ type: "completed", text: "Klart", usage: null, limits: [] });
    expect(fake.notices).toHaveLength(0);
  });
});
