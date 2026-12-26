import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { Hosting, type HostingBackend, type HostingRpc, type HostingTable } from "./hosting-client";

const ME = "00000000-0000-4000-8000-0000000000aa";
const OWNER = "00000000-0000-4000-8000-0000000000bb";
const RUN = "10000000-0000-4000-8000-000000000001";
const URL_OK = "https://padel-12345678.sites.test/";

function setup(rows: Partial<Record<HostingTable, unknown[]>> = {}, over: { userId?: string | null; fail?: string; failSelect?: string; open?: unknown; inApp?: boolean } = {}) {
  const calls: { fn: HostingRpc; args: Record<string, unknown> }[] = [];
  const selects: { table: HostingTable; query: string }[] = [];
  const opened: string[] = [];
  const opens: { owner: string; project: string }[] = [];
  const backend: HostingBackend = {
    rpc(fn, args) {
      calls.push({ fn, args });
      if (over.fail) return Promise.reject(new Error(over.fail));
      return Promise.resolve(fn === "hosting_request" || fn === "hosting_request_shared" ? RUN : fn === "hosting_revoke_all" ? 3 : fn === "hosting_set_access" ? 2 : fn === "hosting_secret_set" ? { name: "X", version: 2, scope: "runtime" } : fn === "hosting_secret_delete" ? true : fn === "hosting_secrets_list" ? [{ name: "STRIPE_KEY", version: 3, updated_at: "2026-12-22T10:00:00Z", scope: "runtime", vault_id: "must-not-pass" }, { name: "lower", version: 1 }, "junk"] : "link-id");
    },
    select(table, query) {
      selects.push({ table, query });
      if (over.failSelect) return Promise.reject(new Error(over.failSelect));
      return Promise.resolve(rows[table] ?? []);
    },
    open(owner, project) {
      opens.push({ owner, project });
      return over.open instanceof Error ? Promise.reject(over.open) : Promise.resolve(over.open ?? null);
    },
    userId: () => (over.userId === undefined ? ME : over.userId),
  };
  const shown: unknown[][] = [];
  const hosting = new Hosting(backend, { openExternal: (u) => void opened.push(u), ...(over.inApp ? { show: async (...a: string[]) => void shown.push(a) } : {}) });
  return { hosting, calls, selects, opened, opens, shown };
}
const running = (owner = ME) => ({
  hosting_status: [{ owner_id: owner, status: { state: "running", version: 2, versions: [1, 2], lastError: null, log: ["ok"] }, url: URL_OK, updated_at: "2026-12-21T20:00:00Z" }],
  hosted_projects: [{ owner_id: owner, access: "private" }],
  hosting_requests: [{ action: "deploy", status: "done", message: "Version 2 is running." }],
});

describe("hosted projects in the window", () => {
  it("shows the state the worker reported, the access setting and the latest request", async () => {
    const v = await setup(running()).hosting.view("padel");
    expect(v).toMatchObject({ project: "padel", state: "running", version: 2, versions: [1, 2], url: URL_OK, access: "private", owned: true, lastError: null });
    expect(v.pending).toEqual({ action: "deploy", status: "done", message: "Version 2 is running." });
    expect((await setup().hosting.view("padel"))).toMatchObject({ state: "not_deployed", url: null, access: null, pending: null, owned: true });
  });

  it("asks only for the person's own request, and for rows of this project", async () => {
    const s = setup(running());
    await s.hosting.view("padel");
    expect(s.selects.map((x) => x.table).sort()).toEqual(["hosted_projects", "hosting_requests", "hosting_status"]);
    expect(s.selects.find((x) => x.table === "hosting_requests")!.query).toContain(`owner_id=eq.${ME}`);
    for (const x of s.selects) expect(x.query).toContain("project_id=eq.padel");
  });

  it("cleans what the database returns: odd states, a bad address, control characters, long text", async () => {
    const v = await setup({
      hosting_status: [{ owner_id: ME, status: { state: "exploding", version: "2", versions: [1, "x", 3], lastError: "e".repeat(1000), log: ["a\u001b[31mred\u0000", "x".repeat(900)] }, url: "http://insecure.test/" }],
    }).hosting.view("padel");
    expect(v).toMatchObject({ state: "not_deployed", version: null, versions: [1, 3], url: null });
    expect(v.lastError!.length).toBe(300);
    expect(v.log.map((l) => l.length)).toEqual([8, 400]);
    // eslint-disable-next-line no-control-regex
    expect(v.log[0]).not.toMatch(/[\u0000-\u0008\u001b]/);
    for (const bad of ["https://user:pw@x.test/", "https://x.test/path", "javascript:alert(1)", "https://x/"]) {
      expect((await setup({ hosting_status: [{ owner_id: ME, status: {}, url: bad }] }).hosting.view("padel")).url, bad).toBeNull();
    }
  });

  it("shows a member of a shared project the owner's project as theirs to look at, not to change", async () => {
    const s = setup({ ...running(OWNER), hosting_requests: [] });
    const v = await s.hosting.view("padel");
    expect(v).toMatchObject({ owned: false, state: "running", access: "private" });
    await expect(s.hosting.link("padel", 60)).rejects.toThrow(/Only the owner/);
    expect(s.calls).toEqual([]);
  });

  it("checks the project and the action before it asks the database", async () => {
    const s = setup();
    for (const p of ["", "../x", "a b", "x".repeat(65), 5, null]) await expect(s.hosting.view(p)).rejects.toThrow(/cannot be hosted/);
    await expect(s.hosting.request("padel", "delete")).rejects.toThrow(/not something/);
    await expect(s.hosting.request("padel", "stop", { start: "node a.js" })).rejects.toThrow(/not valid/);
    for (const bad of [{ strat: "x" }, { start: 5 }, { port: "3000" }, { start: "x".repeat(201) }, {}, [1]]) await expect(s.hosting.request("padel", "deploy", bad)).rejects.toThrow(/not valid/);
    expect(s.calls).toEqual([]);
    expect(await s.hosting.request("padel", "deploy", { start: "node a.js", port: 4000 })).toBe(RUN);
    expect(await s.hosting.request("padel", "stop")).toBe(RUN);
    expect(s.calls[0]).toEqual({ fn: "hosting_request", args: { p_project: "padel", p_action: "deploy", p_manual: { start: "node a.js", port: 4000 }, p_limits: {} } });
    expect(s.calls[1]!.args).toMatchObject({ p_action: "stop", p_manual: null });
    // An app in a folder of its own says which, for a deploy only.
    await s.hosting.request("padel", "deploy", { root: "site" });
    expect(s.calls[2]!.args).toMatchObject({ p_action: "deploy", p_manual: { root: "site" } });
    await expect(s.hosting.request("padel", "stop", { root: "site" })).rejects.toThrow(/not valid/);
  });

  const S = "30000000-0000-4000-8000-000000000002";
  const KEY = "0123456789abcdef";

  it("asks for a shared app's hosting through the project, for any editor, with the name everyone shares", async () => {
    const s = setup();
    expect(await s.hosting.request(`${S}-${KEY}`, "deploy", undefined, { sharedProjectId: S, key: KEY })).toBe(RUN);
    expect(s.calls).toEqual([{ fn: "hosting_request_shared", args: { p_shared: S, p_project: `${S}-${KEY}`, p_action: "deploy", p_manual: null } }]);
    // Not another project's hosting, not a made-up key, not a name that is not the project's.
    for (const [project, shared] of [["padel", { sharedProjectId: S, key: KEY }], [`${S}-${KEY}`, { sharedProjectId: S, key: "nope" }], [`${S}-${KEY}`, { sharedProjectId: "x", key: KEY }], [`${S}-${KEY}`, "yes"], [`${S}-ffffffffffffffff`, { sharedProjectId: S, key: KEY }]] as const) {
      await expect(s.hosting.request(project, "deploy", undefined, shared)).rejects.toThrow(/not a shared app|does not belong/);
    }
    expect(s.calls).toHaveLength(1);
  });

  it("shows every member the latest command of a shared app, whoever deployed it first", async () => {
    const refused = { owner_id: OWNER, action: "deploy", status: "failed", message: "The project has no files in the workspace yet." };
    const s = setup({ hosting_status: [{ owner_id: OWNER, status: { state: "not_deployed" }, url: null }], hosted_projects: [{ owner_id: OWNER, access: "shared" }], hosting_requests: [refused] });
    const v = await s.hosting.view(`${S}-${KEY}`);
    expect(v).toMatchObject({ owned: false, access: "shared", pending: { action: "deploy", status: "failed", message: refused.message } });
    // The rows carry the id of whoever deployed first; which ones a person may read is the database's rule (hosting_requests_members), and only this app's are asked for.
    const { query } = s.selects.find((x) => x.table === "hosting_requests")!;
    expect(query).not.toContain("owner_id=eq.");
    expect(query).toContain(`project_id=eq.${S}-${KEY}&`);
  });

  it("says in plain words when another command is running or the person may only look", async () => {
    await expect(setup({}, { fail: "hosting_project_busy" }).hosting.request(`${S}-${KEY}`, "stop", undefined, { sharedProjectId: S, key: KEY })).rejects.toThrow(/Another command/);
    await expect(setup({}, { fail: "You can view this project but not change it. Ask the owner for editor access." }).hosting.request(`${S}-${KEY}`, "stop", undefined, { sharedProjectId: S, key: KEY })).rejects.toThrow(/Ask the owner for editor access/);
    await expect(setup({}, { fail: "not_project_member" }).hosting.request(`${S}-${KEY}`, "stop", undefined, { sharedProjectId: S, key: KEY })).rejects.toThrow(/not a member/);
  });

  it("turns database errors into plain sentences, never the raw error", async () => {
    const cases: [string, RegExp][] = [["hosting_off", /not switched on/], ["hosting_busy", /Wait until/], ["unknown_hosted_project", /Deploy the project first/], ["hosting_not_a_member", /member/], ["relation \"public.x\" does not exist", /could not do that/]];
    for (const [raw, re] of cases) await expect(setup({}, { fail: raw }).hosting.request("padel", "deploy")).rejects.toThrow(re);
    await expect(setup({}, { fail: "secret table name" }).hosting.request("padel", "deploy")).rejects.not.toThrow(/secret table/);
  });

  it("makes a link whose secret never leaves this computer except in the link itself, and gives the database only its hash", async () => {
    const s = setup(running());
    const fixed = Buffer.alloc(24, 7);
    const h = new Hosting({ rpc: (fn, args) => (s.calls.push({ fn, args }), Promise.resolve("id")), select: (t, q) => (s.selects.push({ table: t, query: q }), Promise.resolve(running()[t as keyof ReturnType<typeof running>] ?? [])), open: () => Promise.resolve(null), userId: () => ME }, { openExternal: () => undefined, random: () => fixed });
    const secret = fixed.toString("base64url");
    const link = await h.link("padel", 1440);
    expect(link).toEqual({ url: `${URL_OK}__orq/link?k=${secret}`, minutes: 1440 });
    expect(secret).toMatch(/^[A-Za-z0-9_-]{20,128}$/);
    const sent = s.calls.at(-1)!;
    expect(sent).toEqual({ fn: "hosting_create_link", args: { p_project: "padel", p_ttl_minutes: 1440, p_token_hash: `\\x${createHash("sha256").update(secret).digest("hex")}` } });
    expect(JSON.stringify(sent)).not.toContain(secret);
    // Two links are two secrets.
    const a = await s.hosting.link("padel", 60);
    const b = await s.hosting.link("padel", 60);
    expect(a.url).not.toBe(b.url);
  });

  it("will not make a link outside 5 minutes to 30 days, or for a project with no working address", async () => {
    const s = setup(running());
    for (const m of [0, 4, 43_201, 1.5, "60", Number.NaN]) await expect(s.hosting.link("padel", m)).rejects.toThrow(/5 minutes to 30 days/);
    const stopped = setup({ ...running(), hosting_status: [{ owner_id: ME, status: { state: "stopped" }, url: URL_OK }] });
    await expect(stopped.hosting.link("padel", 60)).rejects.toThrow(/no address yet/);
    await expect(setup().hosting.link("padel", 60)).rejects.toThrow(/no address yet/);
    expect(s.calls).toEqual([]);
  });

  const ENTER_URL = `https://padel-12345678.sites.test/__orq/enter?g=1797890000000.${ME}.${"a".repeat(64)}&next=%2F`;

  it("opens the project as the person through the function, for the owner and for a member alike, asking for the owner's hosting", async () => {
    const own = setup(running(), { open: { url: ENTER_URL } });
    await own.hosting.open("padel");
    expect(own.opens).toEqual([{ owner: ME, project: "padel" }]);
    expect(own.opened).toEqual([ENTER_URL]);
    expect(own.calls).toEqual([]);
    const member = setup({ ...running(OWNER), hosting_requests: [] }, { open: { url: ENTER_URL } });
    await member.hosting.open("padel");
    expect(member.opens).toEqual([{ owner: OWNER, project: "padel" }]);
    expect(member.opened).toEqual([ENTER_URL]);
  });

  it("opens through a five-minute link when only the owner can and the function is not switched on, and tells a member to ask", async () => {
    const own = setup(running(), { open: new Error("503") });
    await own.hosting.open("padel");
    expect(own.opened[0]).toMatch(/^https:\/\/padel-12345678\.sites\.test\/__orq\/link\?k=[A-Za-z0-9_-]{20,128}$/);
    expect(own.calls.at(-1)!.args).toMatchObject({ p_ttl_minutes: 5 });
    const member = setup({ ...running(OWNER), hosting_requests: [] }, { open: new Error("503") });
    await expect(member.hosting.open("padel")).rejects.toThrow(/not switched on yet/);
    expect(member.opened).toEqual([]);
  });

  it("never opens an address the function did not make for this purpose", async () => {
    for (const url of ["http://x.test/__orq/enter?g=1.a.b&next=%2F", "https://evil.example/", "https://x.test/__orq/enter?g=1797890000000.nope.zz&next=%2F", `${ENTER_URL}&x=1`, 5, null]) {
      const s = setup({ ...running(OWNER), hosting_requests: [] }, { open: { url } });
      await expect(s.hosting.open("padel")).rejects.toThrow(/not switched on yet/);
      expect(s.opened).toEqual([]);
    }
  });

  it("sets access, and only to a way the database knows, with a shared project when it is shared", async () => {
    const s = setup();
    const SHARED = "30000000-0000-4000-8000-000000000002";
    expect(await s.hosting.setAccess("padel", "public")).toBe(2);
    expect(await s.hosting.setAccess("padel", "shared", SHARED)).toBe(2);
    expect(s.calls.map((c) => c.args)).toEqual([{ p_project: "padel", p_access: "public", p_shared: null }, { p_project: "padel", p_access: "shared", p_shared: SHARED }]);
    await expect(s.hosting.setAccess("padel", "everyone")).rejects.toThrow(/not a way/);
    await expect(s.hosting.setAccess("padel", "shared")).rejects.toThrow(/Choose the shared project/);
    await expect(s.hosting.setAccess("padel", "shared", "nope")).rejects.toThrow(/Choose the shared project/);
    await expect(s.hosting.setAccess("padel", "private", SHARED)).rejects.toThrow(/Choose the shared project/);
    expect(await s.hosting.revoke("padel")).toBe(3);
  });

  it("is unavailable, and refuses everything, when nobody is signed in", async () => {
    const s = setup({}, { userId: null });
    expect(s.hosting.available()).toBe(false);
    await expect(s.hosting.view("padel")).rejects.toThrow(/Sign in/);
    await expect(s.hosting.link("padel", 60)).rejects.toThrow(/Sign in/);
    expect(setup().hosting.available()).toBe(true);
  });

  describe("a project's secrets", () => {
    const VALUE = "sk_live_THE-SECRET-VALUE-1234567890";
    const NODE = { sharedProjectId: "30000000-0000-4000-8000-000000000002", key: "0123456789abcdef" };
    const SHARED_PROJECT = `${NODE.sharedProjectId}-${NODE.key}`;

    it("sends a value once, to the database's own function, and answers the name and version, never the value", async () => {
      const s = setup();
      const r = await s.hosting.setSecret("padel", "STRIPE_KEY", VALUE);
      expect(r).toEqual({ name: "STRIPE_KEY", version: 2 });
      expect(s.calls).toEqual([{ fn: "hosting_secret_set", args: { p_project: "padel", p_name: "STRIPE_KEY", p_value: VALUE, p_shared: null } }]);
      expect(JSON.stringify(r)).not.toContain("THE-SECRET");
    });

    it("lists names and versions only, and nothing else the database might have said", async () => {
      const s = setup();
      const list = await s.hosting.secrets("padel");
      expect(list).toEqual([{ name: "STRIPE_KEY", version: 3, updatedAt: "2026-12-22T10:00:00Z" }]);
      expect(JSON.stringify(list)).not.toMatch(/vault|must-not-pass/);
    });

    it("refuses a bad name or value before anything is sent", async () => {
      const s = setup();
      for (const name of ["lower", "1BAD", "HAS-DASH", "", "A".repeat(65), 5, null]) await expect(s.hosting.setSecret("padel", name, VALUE), String(name)).rejects.toThrow(/name cannot be used/);
      for (const value of ["", 5, null, "x".repeat(8193), undefined]) await expect(s.hosting.setSecret("padel", "OK_NAME", value), String(value)).rejects.toThrow(/needs a value/);
      await expect(s.hosting.deleteSecret("padel", "lower")).rejects.toThrow(/name cannot be used/);
      expect(s.calls).toEqual([]);
    });

    it("says what went wrong without the value or the database's own words", async () => {
      for (const fail of ["hosting_secret_bad_name", "hosting_secret_too_many", `boom: ${VALUE} in table hosting_secrets`, "permission denied for table hosting_secrets"]) {
        const s = setup({}, { fail });
        const e = await s.hosting.setSecret("padel", "OK_NAME", VALUE).catch((x: Error) => x);
        expect(String((e as Error).message)).not.toMatch(/THE-SECRET|hosting_secrets|permission denied|boom/);
      }
      expect(await setup({}, { fail: "hosting_secret_too_many" }).hosting.setSecret("padel", "OK_NAME", VALUE).catch((x: Error) => x.message)).toMatch(/50 secrets/);
    });

    it("sets and removes them for a shared app through the shared project, and refuses another app's hosting", async () => {
      const s = setup();
      await s.hosting.setSecret(SHARED_PROJECT, "STRIPE_KEY", VALUE, NODE);
      expect(await s.hosting.deleteSecret(SHARED_PROJECT, "STRIPE_KEY", NODE)).toBe(true);
      expect(s.calls.map((c) => [c.fn, c.args.p_shared])).toEqual([["hosting_secret_set", NODE.sharedProjectId], ["hosting_secret_delete", NODE.sharedProjectId]]);
      await expect(s.hosting.setSecret("padel", "STRIPE_KEY", VALUE, NODE)).rejects.toThrow(/does not belong to this app/);
      await expect(s.hosting.secrets(SHARED_PROJECT, { sharedProjectId: "x", key: NODE.key })).rejects.toThrow(/does not belong/);
      expect(s.calls).toHaveLength(2);
    });
  });

  describe("a project's logs", () => {
    const NODE = { sharedProjectId: "30000000-0000-4000-8000-000000000002", key: "0123456789abcdef" };
    const SHARED_PROJECT = `${NODE.sharedProjectId}-${NODE.key}`;
    const row = (attempt: number, over: Record<string, unknown> = {}) => ({ attempt, ok: attempt % 2 === 0, lines: [`build ${attempt}`], updated_at: "2026-12-22T10:00:00Z", ...over });

    it("asks for builds and for the runtime separately, with their own limits, and never for the one when it is asked for the other", async () => {
      const s = setup({ hosting_logs: [row(3), row(2)] });
      const builds = await s.hosting.logs("padel", "build");
      expect(builds.entries.map((e) => [e.attempt, e.ok])).toEqual([[3, false], [2, true]]);
      await s.hosting.logs("padel", "runtime");
      expect(s.selects.map((x) => x.query)).toEqual([
        `select=attempt,ok,lines,updated_at&project_id=eq.padel&owner_id=eq.${ME}&kind=eq.build&order=attempt.desc&limit=5`,
        `select=attempt,ok,lines,updated_at&project_id=eq.padel&owner_id=eq.${ME}&kind=eq.runtime&order=attempt.desc&limit=1`,
      ]);
      expect(s.selects.every((x) => x.table === "hosting_logs")).toBe(true);
    });

    it("finds a shared project's logs by the project's own name, and refuses another app's", async () => {
      const s = setup({ hosting_logs: [row(1)] });
      await s.hosting.logs(SHARED_PROJECT, "build", NODE);
      expect(s.selects[0]!.query).toBe(`select=attempt,ok,lines,updated_at&project_id=eq.${SHARED_PROJECT}&kind=eq.build&order=attempt.desc&limit=5`);
      await expect(s.hosting.logs("padel", "build", NODE)).rejects.toThrow(/does not belong to this app/);
      expect(s.selects).toHaveLength(1);
    });

    it("cuts what it is given again: 200 lines, 400 characters, no control characters, no non-text, and drops rows that are not logs", async () => {
      const lines = [...Array.from({ length: 300 }, (_, i) => `l${i}`), "x".repeat(900), "red\u001b[31mtext\u0007", 5, null, { a: 1 }];
      const s = setup({ hosting_logs: [row(1, { lines }), { ok: true, lines: ["no attempt"] }, "junk", row(2, { lines: "not a list", ok: "yes" })] });
      const r = await s.hosting.logs("padel", "build");
      expect(r.entries.map((e) => e.attempt)).toEqual([1, 2]);
      expect(r.entries[0]!.lines).toHaveLength(200);
      expect(r.entries[0]!.lines.at(-1)).toBe("red[31mtext");
      expect(r.entries[0]!.lines.at(-2)).toHaveLength(400);
      expect(r.entries[1]).toMatchObject({ lines: [], ok: null });
    });

    it("says what went wrong in plain words, and refuses what is not a log or a signed-in person", async () => {
      const s = setup({}, { failSelect: "permission denied for table hosting_logs" });
      await expect(s.hosting.logs("padel", "build")).rejects.toThrow(/^Hosting could not do that/);
      for (const kind of ["secrets", "", 5, null, "build; drop"]) await expect(setup().hosting.logs("padel", kind)).rejects.toThrow(/not a log/);
      await expect(setup({}, { userId: null }).hosting.logs("padel", "build")).rejects.toThrow(/Sign in/);
      await expect(setup().hosting.logs("../x", "build")).rejects.toThrow();
    });

    it("answers nothing for a project without logs, which the window says as 'no runtime yet' and not as an error", async () => {
      const r = await setup().hosting.logs("padel", "runtime");
      expect(r).toEqual({ kind: "runtime", entries: [] });
    });
  });

  it("shows a project in a window of the app, when it is only seen there, and gives no link and no address to anyone", async () => {
    const own = setup(running(), { inApp: true });
    expect(await own.hosting.view("padel")).toMatchObject({ inApp: true, url: null, state: "running" });
    await own.hosting.open("padel", "Padel\u0007 booking");
    // A member's window is asked for with the owner's id, which is whose hosting it is.
    const member = setup(running(OWNER), { inApp: true });
    await member.hosting.open("padel", "");
    expect([own.shown, member.shown]).toEqual([[[ME, "padel", "Padel booking"]], [[OWNER, "padel", "Hosted project"]]]);
    expect([own.opened, own.opens]).toEqual([[], []]);
    await expect(own.hosting.link("padel", 60)).rejects.toThrow(/inside Orqestra/);
    await expect(own.hosting.setAccess("padel", "public")).rejects.toThrow(/inside Orqestra/);
    expect(own.calls).toEqual([]);
    // Everywhere else it is as before.
    expect((await setup(running()).hosting.view("padel")).inApp).toBe(false);
  });
});

describe("testers", () => {
  const ME = "00000000-0000-4000-8000-000000000001";
  const FRIEND = "00000000-0000-4000-8000-000000000002";
  const make = (rpc: (fn: string, args: Record<string, unknown>) => unknown, shown: unknown[] = []) =>
    new Hosting({ rpc: async (fn, args) => rpc(fn, args), select: async () => [{ user_id: FRIEND }, { user_id: "junk" }], open: async () => null, userId: () => ME }, { openExternal: () => undefined, show: async (...a) => void shown.push(a) });

  it("lets the owner add and remove, and lists only real ids", async () => {
    const calls: unknown[] = [];
    const h = make((fn, args) => void calls.push([fn, args]));
    expect(await h.testers("game")).toEqual([FRIEND]);
    await h.setTester("game", FRIEND, true, "  My\u0007 game ");
    await h.setTester("game", FRIEND, false);
    expect(calls).toEqual([["hosting_add_tester", { p_project: "game", p_user: FRIEND, p_name: "My game" }], ["hosting_remove_tester", { p_owner: ME, p_project: "game", p_user: FRIEND }]]);
    await expect(h.setTester("game", "me", true)).rejects.toThrow("Choose a friend.");
  });

  it("opens only what the database still lists as theirs to try", async () => {
    const shown: unknown[] = [];
    const h = make(() => [{ owner_id: FRIEND, project_id: "game", name: "Game", owner_name: "Sam" }], shown);
    await h.openTesting(FRIEND, "game");
    expect(shown).toEqual([[FRIEND, "game", "Game"]]);
    await expect(h.openTesting(FRIEND, "other")).rejects.toThrow("no longer a tester");
  });

  it("is quietly absent where the backend has no testers yet", async () => {
    const h = make(() => { throw new Error("PGRST202: Could not find the function public.hosting_testing"); });
    expect(await h.testing()).toEqual([]);
  });
});

describe("the app shown in the preview panel", () => {
  const panelSetup = () => {
    const asked: string[] = [];
    const panel = {
      show: async (owner: string, project: string, at: unknown) => void asked.push(`show ${owner} ${project} ${JSON.stringify(at)}`),
      move: (at: unknown) => void asked.push(`move ${JSON.stringify(at)}`),
      reload: () => void asked.push("reload"),
      close: () => void asked.push("close"),
    };
    let answer = () => {};
    const slow = new Promise<void>((done) => (answer = done));
    const select = async (table: HostingTable) => { await slow; return (running() as Partial<Record<HostingTable, unknown[]>>)[table] ?? []; };
    const hosting = new Hosting({ rpc: async () => null, select, open: async () => null, userId: () => ME }, { openExternal: () => undefined, panel });
    return { hosting, asked, answer };
  };
  const at = { x: 1.4, y: 2, width: 300, height: 200 };

  it("shows the project of whoever owns it, where the panel was last said to be", async () => {
    const s = panelSetup();
    const shown = s.hosting.showPanel("padel", at);
    s.hosting.movePanel({ x: 5, y: 6, width: 100, height: 90 });
    s.answer();
    await shown;
    expect(s.asked).toEqual(['move {"x":5,"y":6,"width":100,"height":90}', `show ${ME} padel {"x":5,"y":6,"width":100,"height":90}`]);
  });

  it("stays closed when it was closed while its owner was looked up", async () => {
    const s = panelSetup();
    const shown = s.hosting.showPanel("padel", at);
    s.hosting.closePanel();
    s.answer();
    await shown;
    expect(s.asked).toEqual(["close"]);
  });

  it("refuses what is no place, and a version with no window of its own", async () => {
    await expect(panelSetup().hosting.showPanel("padel", { x: -1, y: 0, width: 1, height: 1 })).rejects.toThrow("no place");
    await expect(setup().hosting.showPanel("padel", at)).rejects.toThrow("cannot show");
  });
});
