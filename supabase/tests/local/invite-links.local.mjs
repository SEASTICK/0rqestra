// Invite links (20261219120000_invite_links.sql): the same invitation code as before, tied to one project instead of an email.
// Calls the functions as PostgREST would: role authenticated (or anon), the user's id in the token. Local only:
//   PGPASSWORD=... PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=5432 node supabase/tests/local/invite-links.local.mjs
import { createDatabase, USERS } from "./pg-harness.mjs";

const { psql, drop } = await createDatabase("orq_invite_links");
let failed = 0;
const check = (name, ok, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` ${detail}`}`); if (!ok) failed += 1; };

const { a: EDWIN, b: SEA, v: VIEWER, x: OWNER } = USERS;
const TEAM2 = "20000000-0000-4000-8000-000000000002";
const SOLO = "10000000-0000-4000-8000-000000000003";
const P1 = "10000000-0000-4000-8000-000000000001"; // in a team with another project
await psql(`
  update auth.users set email_confirmed_at = now() where email_confirmed_at is null;
  insert into public.shared_projects (id, team_id, name, repo_owner, repo_name, created_by) values ('${SOLO}', '${TEAM2}', 'Solo project', null, null, '${OWNER}');
`).catch(async () => {
  await psql(`insert into public.shared_projects (id, team_id, name, repo_owner, repo_name, created_by) values ('${SOLO}', '${TEAM2}', 'Solo project', 'acme', 'solo', '${OWNER}')`);
});

// One call as a signed-in user (or anon when user is null). Returns { ok, out } or { ok: false, error }.
async function call(user, sql) {
  const role = user ? "authenticated" : "anon";
  const claims = JSON.stringify(user ? { sub: user, role } : { role });
  try {
    const out = await psql(`begin; set local role ${role}; select set_config('request.jwt.claim.sub', '${user ?? ""}', true); select set_config('request.jwt.claims', '${claims}', true); ${sql}; commit;`);
    return { ok: true, out: out.split(/\r?\n/).filter(Boolean).pop() };
  } catch (e) {
    return { ok: false, error: String(e.message) };
  }
}
const refused = (r, code) => !r.ok && r.error.includes(code);
const link = async (user, project, hours = 72, uses = 1) => call(user, `select code from public.create_invite_link('${project}', ${hours}, ${uses})`);
const members = async (team) => Number(await psql(`select count(*) from public.team_members where team_id = '${team}'`));

// --- creating ---
const made = await link(OWNER, SOLO);
check("the team owner creates a link and gets a 24-digit code once", made.ok && /^[0-9A-F]{6}(-[0-9A-F]{6}){3}$/.test(made.out), made.error ?? made.out);
const CODE = made.out;
const stored = await psql(`select email is null, project_id = '${SOLO}', max_uses, uses, (code_hash = sha256(convert_to('${CODE.replace(/-/g, "")}', 'UTF8'))) from public.team_invitations where project_id = '${SOLO}'`);
check("it is tied to the project, names no email, and only the hash is stored", stored === "t|t|1|0|t", stored);
check("someone who is not the team's owner gets project_not_found", refused(await link(SEA, SOLO), "project_not_found"));
check("a member of another team gets project_not_found", refused(await link(EDWIN, SOLO), "project_not_found"));
check("an unknown project gets the same project_not_found", refused(await link(OWNER, "10000000-0000-4000-8000-0000000000ff"), "project_not_found"));
check("a project that shares its team with another project is refused", refused(await link(EDWIN, P1), "project_team_has_other_projects"));
check("0 or 169 hours are refused", refused(await link(OWNER, SOLO, 0), "invalid_validity") && refused(await link(OWNER, SOLO, 169), "invalid_validity"));
check("0 or 11 uses are refused", refused(await link(OWNER, SOLO, 72, 0), "invalid_uses") && refused(await link(OWNER, SOLO, 72, 11), "invalid_uses"));
const anon = await call(null, `select code from public.create_invite_link('${SOLO}')`);
check("anon cannot create a link", !anon.ok, anon.out);
await psql(`update public.team_invitations set revoked_at = now()`);
for (let i = 0; i < 20; i += 1) await link(OWNER, SOLO);
check("the 21st active link of a team is refused", refused(await link(OWNER, SOLO), "too_many_links"));
await psql(`delete from public.team_invitations`);
for (let i = 0; i < 19; i += 1) await link(OWNER, SOLO);
const pending20 = call(OWNER, `select code from public.create_invite_link('${SOLO}', 72, 1); select pg_sleep(0.5)`);
for (let tries = 0; tries < 40; tries += 1) {
  const sleeping = await psql(`select count(*) from pg_stat_activity where datname = 'orq_invite_links' and wait_event = 'PgSleep'`);
  if (Number(sleeping) >= 1) break;
  await new Promise((r) => setTimeout(r, 20));
}
const [capA, capB] = await Promise.all([pending20, link(OWNER, SOLO)]);
const activeAfterRace = Number(await psql(`select count(*) from public.team_invitations where team_id = '${TEAM2}' and project_id is not null and revoked_at is null and redeemed_at is null and expires_at > now()`));
check("two overlapping link creations from 19 active links keep the 20-link cap (1 ok, 1 too_many_links)", [capA, capB].filter((r) => r.ok).length === 1 && [capA, capB].filter((r) => refused(r, "too_many_links")).length === 1 && activeAfterRace === 20, JSON.stringify({ capA, capB, activeAfterRace }));
await psql(`delete from public.team_invitations`);

// --- reading ---
const l2 = await link(OWNER, SOLO, 72, 1);
const list = await call(OWNER, `select count(*) from public.team_invitations where project_id = '${SOLO}'`);
check("the owner lists the link, with its uses", list.ok && list.out === "1", list.error);
const cols = await call(OWNER, `select max_uses, uses, project_id from public.team_invitations limit 1`);
check("the owner reads max_uses, uses and project_id", cols.ok, cols.error);
const hash = await call(OWNER, `select code_hash from public.team_invitations limit 1`);
check("nobody reads the code hash through the API", !hash.ok && /permission denied/.test(hash.error), hash.error ?? hash.out);
const other = await call(SEA, `select count(*) from public.team_invitations`);
check("someone outside the team sees no invitations", other.ok && other.out === "0", other.error ?? other.out);
const anonRead = await call(null, `select count(*) from public.team_invitations`);
check("anon reads nothing (no preview before sign-in)", !anonRead.ok, anonRead.out);
const anonRedeem = await call(null, `select public.redeem_invitation('${l2.out}')`);
check("anon cannot redeem", !anonRedeem.ok, anonRedeem.out);

// --- redeeming ---
check("a wrong code is invite_not_found", refused(await call(SEA, `select public.redeem_invitation('AAAAAA-BBBBBB-CCCCCC-DDDDDD')`), "invite_not_found"));
check("the owner is already a member and uses nothing up", refused(await call(OWNER, `select public.redeem_invitation('${l2.out}')`), "already_member"));
const ok = await call(SEA, `select public.redeem_invitation('${l2.out}')`);
check("any signed-in account with the code joins, as a member of the project's team", ok.ok && ok.out === TEAM2, ok.error ?? ok.out);
check("it joined as a member, with the account's own email", (await psql(`select role || '|' || email from public.team_members where team_id = '${TEAM2}' and user_id = '${SEA}'`)) === "member|seastick@example.test");
check("a one-use link is then used up", refused(await call(VIEWER, `select public.redeem_invitation('${l2.out}')`), "invite_used"));
check("before joining, nobody outside sees the project", (await call(VIEWER, `select count(*) from public.shared_projects where team_id = '${TEAM2}'`)).out === "0");
check("after joining, the new member sees the one project of that team", (await call(SEA, `select string_agg(name, ',') from public.shared_projects where team_id = '${TEAM2}'`)).out === "Solo project");
const emails = await call(SEA, `select email from public.team_members where team_id = '${TEAM2}'`);
check("a new member cannot read the other members' emails", !emails.ok && /permission denied/.test(emails.error), emails.error ?? emails.out);
const names = await call(SEA, `select string_agg(username, ',' order by username) from public.team_members where team_id = '${TEAM2}'`);
check("members see each other's usernames only", names.ok && names.out === "outsider,seastick", names.error ?? names.out);
const secrets = await call(SEA, `select count(*) from public.team_invitations where team_id = '${TEAM2}'`);
check("a new member cannot read the team's invitations", secrets.ok && secrets.out === "0", secrets.error ?? secrets.out);

// A link with two uses, a repeat that costs nothing, and a third person turned away.
const l3 = await link(OWNER, SOLO, 72, 2);
await call(VIEWER, `select public.redeem_invitation('${l3.out}')`);
check("a joined person using the link again changes nothing", refused(await call(VIEWER, `select public.redeem_invitation('${l3.out}')`), "already_member"));
check("uses counts people, not tries", (await psql(`select uses from public.team_invitations i where project_id = '${SOLO}' and max_uses = 2`)) === "1");
const third = await call(EDWIN, `select public.redeem_invitation('${l3.out}')`);
check("the second person uses it up", third.ok, third.error);
await psql(`delete from public.team_members where team_id = '${TEAM2}' and role <> 'owner'`);
check("then it is used up", refused(await call(SEA, `select public.redeem_invitation('${l3.out}')`), "invite_used"));

// --- revoking, expiring, team changes ---
const l4 = await link(OWNER, SOLO);
const id4 = await psql(`select id from public.team_invitations where redeemed_at is null and revoked_at is null and project_id = '${SOLO}' order by created_at desc limit 1`);
check("only the owner revokes", refused(await call(SEA, `select public.revoke_invitation('${id4}')`), "invite_not_found"));
check("the owner revokes with the existing function", (await call(OWNER, `select public.revoke_invitation('${id4}')`)).ok);
check("a revoked link is refused", refused(await call(SEA, `select public.redeem_invitation('${l4.out}')`), "invite_revoked"));
const l5 = await link(OWNER, SOLO);
await psql(`update public.team_invitations set created_at = now() - interval '2 hours', expires_at = now() - interval '1 hour' where redeemed_at is null and revoked_at is null and project_id = '${SOLO}'`);
check("an expired link is refused", refused(await call(SEA, `select public.redeem_invitation('${l5.out}')`), "invite_expired"));
const l6 = await link(OWNER, SOLO);
await psql(`insert into public.shared_projects (team_id, name, repo_owner, repo_name, created_by) values ('${TEAM2}', 'Second', 'acme', 'second', '${OWNER}')`);
check("a team that gained another project meanwhile refuses the link", refused(await call(SEA, `select public.redeem_invitation('${l6.out}')`), "project_team_has_other_projects"));
await psql(`delete from public.shared_projects where name = 'Second'`);

// --- two at once, and the old email invitations ---
const l7 = await link(OWNER, SOLO);
const before = await members(TEAM2);
const [r1, r2] = await Promise.all([call(SEA, `select public.redeem_invitation('${l7.out}')`), call(VIEWER, `select public.redeem_invitation('${l7.out}')`)]);
check("two people redeeming a one-use link at once: exactly one joins", [r1, r2].filter((r) => r.ok).length === 1 && (await members(TEAM2)) === before + 1, JSON.stringify([r1.error, r2.error]));
const mail = await call(OWNER, `select code from public.create_invitation('${TEAM2}', 'edwin@example.test')`);
check("an email invitation is still made", mail.ok, mail.error);
check("an email invitation still needs the right address", refused(await call(SEA, `select public.redeem_invitation('${mail.out}')`), "invite_wrong_email"));
check("and works for that address", (await call(EDWIN, `select public.redeem_invitation('${mail.out}')`)).ok);
check("a row is either an email invitation or a link, never both or neither", !(await psql(`insert into public.team_invitations (team_id, email, project_id, code_hash, created_by, expires_at) values ('${TEAM2}', 'a@b.cc', '${SOLO}', 'x', '${OWNER}', now() + interval '1 day')`).then(() => true, () => false)));

// --- rollback ---
await psql(await import("node:fs").then((fs) => fs.readFileSync(new URL("../../rollback/20261219120000_invite_links_rollback.sql", import.meta.url), "utf8")));
const gone = await psql(`select count(*) from information_schema.columns where table_name = 'team_invitations' and column_name in ('project_id', 'max_uses', 'uses')`);
check("the rollback removes the link columns and function, and links", gone === "0" && (await psql(`select count(*) from pg_proc where proname = 'create_invite_link'`)) === "0");
check("the rollback makes the email required again", (await psql(`select is_nullable from information_schema.columns where table_name = 'team_invitations' and column_name = 'email'`)) === "NO");
const after = await call(OWNER, `select code from public.create_invitation('${TEAM2}', 'viewer@example.test')`);
check("email invitations still work after the rollback", after.ok && (await call(VIEWER, `select public.redeem_invitation('${after.out}')`)).ok, after.error);

await drop();
console.log(failed ? `${failed} FAILED` : "all passed");
process.exit(failed ? 1 : 0);
