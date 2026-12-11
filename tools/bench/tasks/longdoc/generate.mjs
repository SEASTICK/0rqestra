// Writes start/docs/aurora-minutes.md: 48 steering group meetings, about 300 000 characters, with ten facts that
// change over time (planted below) inside deterministic filler. Run: node generate.mjs. The output is committed.
import fs from "node:fs";
import path from "node:path";

let seed = 20261210;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = (a) => a[Math.floor(rand() * a.length)];
const people = ["Eva Berg", "Lars Ek", "Maja Lind", "Omar Haddad", "Sofia Nyström", "Jonas Ahl", "Lina Park", "Henrik Dahl", "Amira Saleh", "Per Viklund"];
const streams = ["data migration", "user research", "accessibility", "training material", "integration tests", "support process", "reporting", "procurement", "network capacity", "documentation"];
const verbs = ["reported steady progress on", "flagged a minor delay in", "presented a short demo of", "asked for more time for", "closed two open items in", "summarised feedback on", "reviewed the backlog for", "proposed a simplification of"];
const notes = [
  "The group noted that the weekly velocity was within the expected range.",
  "No decisions were needed on this item.",
  "Questions from the reference group were answered in the meeting.",
  "The item stays on the agenda until the next checkpoint.",
  "A short written update will be shared in the project channel.",
  "The risk log was updated accordingly; nothing new was escalated.",
  "Participants agreed the current approach is good enough for now.",
  "The test environment was available for the whole period.",
];

const facts = {
  3: "**Decision:** The total project budget is set to 12.0 MSEK.",
  5: "**Decision:** The planned launch date is 1 September 2027 (2027-09-01).",
  6: "**Decision:** Maja Lind is the owner of security for the project.",
  8: "**Decision:** Nordlys AB is chosen as the implementation vendor after the evaluation.",
  9: "**Decision:** Production hosting will be in AWS region eu-north-1 (Stockholm).",
  1: "**Decision:** Eva Berg chairs the steering group. The pilot covers 7 sites: Umeå, Sundsvall, Gävle, Visby, Karlstad, Växjö and Kalmar.",
  10: "**Decision:** Change request CR-10 (single sign-on for contractors, 120 kSEK) is approved.",
  12: "**Decision:** Phase 2 gets the codename Borealis.",
  15: "**Decision:** Lars Ek takes over as chair of the steering group from this meeting; Eva Berg stays as a member.",
  17: "**Decision:** The budget is raised by 1.5 MSEK to 13.5 MSEK to cover the extra integrations.",
  18: "**Decision:** Change request CR-18 (offline mode for field staff, 75 kSEK) is approved.",
  19: "**Decision:** Two sites are added to the pilot: Kiruna and Luleå.",
  21: "Hosting in eu-west-1 (Ireland) was discussed as a fallback option for disaster recovery tests. **Decision:** not pursued; production stays where it was decided.",
  22: "**Decision:** After repeated delivery problems the contract with Nordlys AB is ended. Fjällkod AB is chosen as the new implementation vendor.",
  23: "**Decision:** Change request CR-23 (a native tablet app, 200 kSEK) is approved.",
  25: "The contract with Fjällkod AB was signed on 14 March. No change to scope.",
  27: "**Decision:** The data protection impact assessment (DPIA) is approved by the steering group.",
  29: "**Decision:** The launch is postponed to 15 November 2027 (2027-11-15) because of the vendor change.",
  30: "**Decision:** Phase 2 is renamed from Borealis to Polaris, to avoid a clash with another programme.",
  31: "**Decision:** The budget is cut by 0.7 MSEK to 12.8 MSEK after the spending review.",
  33: "**Decision:** Change request CR-33 (extra audit logging, 60 kSEK) is approved.",
  34: "**Decision:** Maja Lind hands over ownership of security to Omar Haddad, effective immediately.",
  36: "**Decision:** Visby leaves the pilot; the ferry schedule makes on-site training impossible this year.",
  38: "**Decision:** The approval of CR-23 (native tablet app) is withdrawn; the web app covers the need. Nothing has been spent on it.",
  40: "**Decision:** The launch is moved one week earlier than the date set in meeting 29, so that it does not collide with the regional elections.",
  44: "**Correction to the minutes of meeting 31:** the budget cut decided there was 0.5 MSEK, not 0.7 MSEK. The minutes are corrected accordingly; the total budget is therefore 13.0 MSEK.",
};

let out = "# Project Aurora — steering group minutes\n\nThese are the approved minutes of all steering group meetings, in order. Later decisions override earlier ones.\n\n";
for (let m = 1; m <= 48; m++) {
  const week = 2 + m;
  out += `## Meeting ${m} — week ${week}, 2026\n\n`;
  out += `Present: ${[...new Set([pick(people), pick(people), pick(people), pick(people), pick(people)])].join(", ")}.\n\n`;
  const items = 14 + Math.floor(rand() * 5);
  for (let i = 1; i <= items; i++) {
    if (i === 3 && facts[m]) {
      out += `### ${i}. Decisions\n\n${facts[m]}\n\n`;
      continue;
    }
    const s = pick(streams);
    out += `### ${i}. ${s[0].toUpperCase()}${s.slice(1)}\n\n${pick(people)} ${pick(verbs)} ${s}. ${pick(notes)} ${pick(notes)} `;
    out += `The team logged ${10 + Math.floor(rand() * 90)} closed tasks and ${Math.floor(rand() * 15)} open ones in this workstream. ${pick(notes)}\n\n`;
    out += `Action: ${pick(people)} follows up on ${pick(streams)} before meeting ${m + 1}.\n\n`;
  }
}
fs.writeFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), "start", "docs", "aurora-minutes.md"), out);
console.log(`${out.length} characters`);
