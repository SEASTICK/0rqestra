# Fas 1.1 – Benchmarkdefinition för Virtual Folder Structure

Körkod för jämförelsen: `SEASTICK/0rqestra` vid `acde333ea646c9e9b07c98fb1742e74f135b0608` tills eventuell uppdatering till nyare main godkänts. A och B är syntetiska projekt utan remote. Deras revision definieras av generatorn nedan och dess utskrivna SHA-256 över sorterade filnamn och exakta UTF-8-bytes. Spara utskriften med mätprotokollet. Inga användarfiler ingår.

## Benchmarkfall

| | A – Small Task | B – Larger Task |
|---|---|---|
| Användarprompt | Ändra src/form.mjs så att formuläret visar "Hej, NAME!" med namnet trimmat. Tomt namn ska ge "Ange namn.". Behåll signaturen. Använd en Developer och en oberoende Reviewer. Granska mot testet. | Implementera träningsloggen. src/entry.mjs ska trimma ett icke-tomt aktivitetsnamn och acceptera enbart positiva heltal i minuter. src/summary.mjs ska returnera antal och total tid per aktivitet utan att mutera indata. src/log.mjs ska filtrera ogiltiga poster via entry och anropa summary. Planera separata Developer-uppgifter för entry och summary och en beroende integrationsuppgift för log. Låt en oberoende Reviewer granska varje leverans och verifiera mot testet. |
| Plan och källunderlag | En uppgift med src/form.mjs som leverans och testet som uttrycklig read-only-referens för båda roller. | Två oberoende uppgifter för entry och summary. Log-uppgiften beror på båda. Referera till testet i samtliga handoffs och båda omedelbara beroendens filer i log-uppgiften. |
| Förväntad verifiering | Testet passerar, Reviewer godkänner och endast src/form.mjs ändras. | Alla assertions passerar, tre separata leveranser verifieras och bara de tre src-filerna ändras. |

## Fixture-generator

Spara JavaScript-blocket som `make-vfs-fixtures.cjs` i en temporär katalog och kör `node make-vfs-fixtures.cjs`. Generatorn skapar alltid en ny rot. Återställ genom att generera en ny uppsättning med samma digests och använd även en ny isolerad appdataprofil per kallt scenario.

```js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const examples = {
  A: {
    'src/form.mjs': 'export const greeting = name => name;\n',
    'test/verify.test.mjs': [
      "import { test } from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { greeting } from '../src/form.mjs';",
      "test('valid and blank names', () => {",
      "  assert.equal(greeting('  Ada  '), 'Hej, Ada!');",
      "  assert.equal(greeting('  '), 'Ange namn.');",
      '});',
      '',
    ].join('\n'),
  },
  B: {
    'src/entry.mjs': 'export const entry = (activity, minutes) => ({ activity, minutes });\n',
    'src/summary.mjs': 'export const summary = entries => ({});\n',
    'src/log.mjs': [
      "import { entry } from './entry.mjs';",
      "import { summary } from './summary.mjs';",
      'export const log = rows => summary(rows.map(row => entry(row.activity, row.minutes)));',
      '',
    ].join('\n'),
    'test/verify.test.mjs': [
      "import { test } from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { entry } from '../src/entry.mjs';",
      "import { summary } from '../src/summary.mjs';",
      "import { log } from '../src/log.mjs';",
      "test('validation', () => {",
      "  assert.deepEqual(entry(' Run ', 4), { activity: 'Run', minutes: 4 });",
      "  for (const [activity, minutes] of [[' ', 4], ['Run', 0], ['Run', -1], ['Run', 1.5], ['Run', '10']]) {",
      '    assert.equal(entry(activity, minutes), null);',
      '  }',
      '});',
      "test('aggregation leaves input unchanged', () => {",
      "  const rows = Object.freeze([Object.freeze({ activity: 'Run', minutes: 4 })]);",
      "  assert.deepEqual(summary(rows), { Run: { count: 1, minutes: 4 } });",
      '});',
      "test('integration groups valid rows', () => {",
      '  assert.deepEqual(log([',
      "    { activity: 'Run ', minutes: 4 }, { activity: 'Run', minutes: 6 },",
      "    { activity: 'Walk', minutes: 2 }, { activity: 'Run', minutes: -3 },",
      '  ]), { Run: { count: 2, minutes: 10 }, Walk: { count: 1, minutes: 2 } });',
      '});',
      '',
    ].join('\n'),
  },
};

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orq-vfs-benchmark-'));
for (const [name, files] of Object.entries(examples)) {
  const digest = crypto.createHash('sha256');
  for (const relativePath of Object.keys(files).sort()) {
    const target = path.join(root, name, relativePath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, files[relativePath], 'utf8');
    digest.update(relativePath + '\0' + files[relativePath] + '\0', 'utf8');
  }
  console.log(name, digest.digest('hex'), path.join(root, name));
}
```

## Körprotokoll för fas 9

1. Kör i Windows med Node 24, samma apprevision, modellversioner och CLI-versioner för båda varianterna. Registrera exakt OS-version, CLI, Node, rapporterad modell och effort. Referenskonfigurationen är Manager och Developer på Codex med explicit `gpt-6.2-sol`, Reviewer på Claude Code med explicit `claude-haiku-5-5`, providerstandard för effort. Tillgängligheten är ett körvillkor. Om konfigurationen ändras ska båda varianter köras om med samma nya inställning. Det krävs godkännande innan verkliga anrop och Claude lämnas oanvänd i fas 1.1.
2. Skapa i en separat appdataprofil ett lokalt benchmarkprojekt med de genererade filerna och isolerad arbetsyta. Inga skills, plugins, connectors, fjärrarbetsytor, terminalverktyg, kontoövergripande importer, nätgrants eller åtkomst till andra mappar. Tillåt läsning av den egna uppgiftens handoff och skrivning av uttryckligen listade src-leveranser i den runnermedierade vägen. Reviewer har läsrätt och inga skrivgrants. Låt B:s två första uppgifter ha två Developers på identisk konfiguration; en Reviewer. Registrera faktiskt schema och reviewkö.
3. Starta tom Manager-historik, skicka exakt prompten ovan och spara den godkända planen. Upprepa ändringsjämförelsen både med samma godkända plan som replay och med ett separat planeringsmått. Stäm av scope och beroenden före godkännande. Avvikelser i den genererade planen bokförs separat och blandas inte med replay-resultatet.
4. Kör `node --test test/verify.test.mjs` från respektive fixture före och efter arbetet. Första körningen ska misslyckas av de avsedda funktionsbristerna. Slutkörningen ska passera. Kontrollera filinventering och filhashar, Reviewer-beslut, saknade kontroller och resultat per uppgift. För total tid mät från Manager-anropets start till avslutad verifiering, med godkännandeväntan separat.
5. Lokalt kallt betyder ny fixture och appdataprofil samt ny körning. Redovisa leverantörens faktiska cachade input som observerad cache, eftersom provider-cache kan finnas kvar. Jämför först med samma sessionstyp, prompt och providerordning. Rapportera varm upprepning separat. Skilj ny filversion från omläsning av samma digest. Ingen beräkning rensar eller förändrar en användares globala cache.

## Tillgänglig baslinje och mätluckor

Historiska mätningar per roll, anrop och cache finns i arkitekturrapportens slutkontroll och `docs/manager-fas1-granskning.md` §4.3. Historiskt A/B i `docs/manager-fas7-1-reviewer-optimization-performance.md` §4 gav +13 % token för Claude och +81 % för Codex när Reviewer-paketet komprimerades. Källunderlaget för Reviewer bevaras. Dessa är tidigare mätningar på andra fixtures och får inte jämföras numeriskt med nya A/B utan gemensam kördefinition.

| Mätning | Befintlig punkt och eventuell komplettering |
|---|---|
| Specialist-, reviewer- och följdanrop, token, tid, kö och status | `team/runner.ts TeamRun.askNow` och `team/usage-ledger.ts UsageLedger.record/summarize`. Exportera befintligt runresultat. Input minus cacheläsning kan inkludera cacheskrivning; använd beteckningen icke cacheläst. |
| Manager-anrop, modell, prompt och eventuell extra planpassage | `chat-service.ts ChatService.start` vid varje adapteranrop och på terminalevent. Räkna adapteranrop separat från eventuella interna modellturer. |
| Kontextförfrågningar | `team/context-request.ts resolveNeed` och runnerns loop över begäranden. Använd befintlig sammanställning och särskilj nekad, återanvänd, lokalt upplöst och extra anrop om provharnessen ger stöd. |
| Faktisk lokal IO, unika filer och läsningar per version | Mät kring befintliga readFileSync i `team/workspace.ts readFiles/fileVersions` och `access/access-service.ts AccessService.read/search`. Räkna även vid snapshot/diff om de läser bytes separat. Fingerprinta lästa bytes där de redan finns i minnet. En versionshash kan själv kosta en fysisk läsning. |
| Duplicerade bytes inom och mellan prompts, per roll | `TeamRun.askNow` och dess `workSections/reviewSections`. De befintliga sektionsstorlekarna ger tecken, inte exakt överlapp. För jämförelse behövs käll-ID, digest och intervall på serialiserade utdrag före anrop. Deduplicera räknaren per anrop och jämför därefter mellan anrop och roller. |
| Lokal cache och faktisk sändning | Mät memo-grenen vid `this.memo.take` i `team/runner.ts` separat från byte-IO och faktisk adapterpayload. Memohit, OS-cache och provider-cache är skilda mätpunkter. |
| Analystid, total tid, CPU/minne | Avgränsa discovery och kontextupplösning i runnern från modelltiden. Appens requesttider finns delvis. CPU och RSS per process över körningen behöver separat testmätning, med providerprocessen särredovisad om den kan observeras. |
| Fast providerkontext | Kör separat kontrollprompt i samma konfiguration och rapportera dess totalsiffror. Skillnaden är en observation, inte en exakt dekomposition av leverantörens systemprompt eller verktygsscheman. |
| Verifiering | Runnerns deterministiska kontroller, Reviewer-utfall och det externa fixture-testet redovisas individuellt. |

Fas 1.1 inför ingen instrumentering. Förslag för godkännande om exakta IO- och dubbleringsvärden krävs: en temporär testharness som registrerar numeriska räknare och digests vid punkterna ovan, utan rått innehåll eller ändrad Reviewer-prompt.

### Verifierade fixture-digests

- A `6c2771021b00b02ed91ddff4cfdac31dda551e43e2d14be1b74f21d3d9140d71`
- B `4a77f3598da16d7f5861858e9ca5b24cb6e1a2c91c0a0273e55078cbbcc73397`

Generatorn gav samma värden vid omkörning. Fixture-testet gav avsett rött startläge i Windows, ett misslyckat test för A och tre för B. Det är ingen uppmätt modellbaslinje.

## Sista verifiering – faktisk lokal replay på acde333

| Mätning | A formulär | B träningslogg |
|---|---:|---:|
| Developer-anrop, skriptade | 1 | 3 |
| Reviewer-anrop, skriptade | 1 | 3 |
| Manager-anrop | Ej kört, fixerad plan | Ej kört, fixerad plan |
| Kontextförfrågningar, runnerns ledger | 0 | 0 |
| Lyckade synkrona filläsningar i src/test under runnern | 12 | 40 |
| Unika sökvägar | 2 | 4 |
| Distinkta filversioner | 3 | 7 |
| Upprepade läsningar av samma sökväg och digest | 9 | 33 |
| Extra exakta helfilsförekomster inom en prompt | 1 | 1 |
| Distinkta helfilversioner i mer än ett anrop | 2 | 5 |
| Distinkta helfilversioner i både Developer- och Reviewer-prompt | 2 | 5 |
| Runnerns väggtid, två lokala observationer | 40–43 ms | 61–63 ms |
| Väggtid genom externt test, två lokala observationer | 210–225 ms | 233–262 ms |
| Fixture-verifiering efter skriptad leverans | 1/1 | 3/3 |
| Faktisk modellinput, modelloutput, provider-cache | Saknas | Saknas |

Detta är faktiska observationer på det lokala körflödet med fixerade adaptersvar. Instrumenteringen observerade `fs.readFileSync`, räknade bara lyckade läsningar under respektive `src/` eller `test/` och beräknade SHA-256 på de lästa byten. Det är logisk IO och säger inget om OS-diskcache. Runnerns egna filläsningar inklusive versionshashning ingår. Fixture-seeding och externa testprocessens IO ingår inte. Promptmatchning söker efter hela kända filversioner med avklippt avslutande whitespace. Diffhunkar, truncering och annan överlappande text ingår inte och siffrorna är därmed en nedre gräns. Råa prompts sparades inte av instrumenteringen. Tiderna omfattar skriptade svar och ska inte användas som modell- eller nätlatens.

Utdata i prompttecken i anropsordning var A 2 052, 1 927 och B 3 246, 3 221, 2 796, 3 108, 3 752, 3 741. Värdena beräknades från promptsträngen före adapteranrop. Input/output-token och cacheträffar har inte uppskattats från dessa tecken. Inget Claude- eller Codex-anrop gjordes under denna verifiering. För verklig baslinje återstår en godkänd körning med båda modellerna tillgängliga inom abonnemang och versionslåsta förutsättningar enligt protokollet ovan.

### Återkör den lokala replayen

Spara generatorn ovan och spara följande testharness i en temporär katalog. Kör generatorn för två färska kataloger. Kör sedan `node replay.cjs "<sökväg till checkout på acde333>" "<A-katalogen>" "<B-katalogen>"`. Harnessen använder repoets redan installerade TypeScript och temporär inläsning i Node-processen. Den ändrar bara de två genererade fixtures.
```js
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const Module = require('node:module');
const [repo, ...paths] = process.argv.slice(2).map(p => path.resolve(p));
const ts = require(path.join(repo, 'node_modules/typescript'));
require.extensions['.ts'] = (mod, name) => mod._compile(ts.transpileModule(
  fs.readFileSync(name, 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }
).outputText, name);
const resolve = Module._resolveFilename;
Module._resolveFilename = function (request, source, ...rest) {
  try {
    return resolve.call(this, request, source, ...rest);
  } catch (error) {
    if (source?.filename.startsWith(repo) && request.startsWith('.') && request.endsWith('.js')) {
      return resolve.call(this, request.slice(0, -3) + '.ts', source, ...rest);
    }
    throw error;
  }
};
const main = path.join(repo, 'apps/desktop/src/main');
const { EventQueue } = require(path.join(main, 'providers/types.ts'));
const { TeamRun } = require(path.join(main, 'team/runner.ts'));
const { parsePlan } = require(path.join(main, 'team/plan.ts'));
const agents = [
  { id: 'dev1', role: 'Builder', name: 'Developer A', priority: 1, tool: 'codex', model: null, effort: null },
  { id: 'dev2', role: 'Builder', name: 'Developer B', priority: 2, tool: 'codex', model: null, effort: null },
  { id: 'review', role: 'Code Reviewer', name: 'Reviewer', priority: 1, tool: 'claude', model: null, effort: null },
];
const solutions = {
  'src/form.mjs': 'export const greeting = name => name.trim() ? "Hej, " + name.trim() + "!" : "Ange namn.";\n',
  'src/entry.mjs': 'export const entry = (activity, minutes) => activity.trim() && Number.isInteger(minutes) && minutes > 0 ? { activity: activity.trim(), minutes } : null;\n',
  'src/summary.mjs': [
    'export function summary(entries) {',
    '  const totals = new Map();',
    '  for (const { activity, minutes } of entries) {',
    '    const prior = totals.get(activity) ?? { count: 0, minutes: 0 };',
    '    totals.set(activity, { count: prior.count + 1, minutes: prior.minutes + minutes });',
    '  }',
    '  return Object.fromEntries(totals);',
    '}',
    '',
  ].join('\n'),
  'src/log.mjs': [
    'import { entry } from "./entry.mjs";',
    'import { summary } from "./summary.mjs";',
    'export const log = rows => summary(rows.map(row => entry(row.activity, row.minutes)).filter(Boolean));',
    '',
  ].join('\n'),
};
function task(id, file, dependsOn = [], inputs = []) {
  return { id, title: 'Update ' + file, role: 'Builder', goal: 'Implement the fixture contract for ' + file,
    deliverables: [file], dependsOn, handoff: { deliverable: file,
      references: ['test/verify.test.mjs', ...inputs].map(name => ({ file: name, full: true, why: 'Fixture contract or dependency' })),
      acceptance: ['Pass the executable fixture contract'] },
  };
}
async function replay(root) {
  const name = path.basename(root);
  if (!/^orq-vfs-benchmark-/.test(path.basename(path.dirname(root))) || !['A', 'B'].includes(name)) {
    throw new Error('Use a freshly generated fixture directory.');
  }
  const tasks = name === 'A' ? [task('form', 'src/form.mjs')] : [
    task('entry', 'src/entry.mjs'), task('summary', 'src/summary.mjs'),
    task('log', 'src/log.mjs', ['entry', 'summary'], ['src/entry.mjs', 'src/summary.mjs']),
  ];
  const plan = parsePlan({ goal: 'Deterministic fixture ' + name, tasks }, ['Builder', 'Code Reviewer']);
  const calls = [], reads = [], versions = new Map();
  const originalRead = fs.readFileSync;
  const note = (relative, bytes) => {
    const data = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
    const key = relative + ':' + crypto.createHash('sha256').update(data).digest('hex');
    versions.set(key, data.toString('utf8').trimEnd());
    return key;
  };
  for (const file of ['test/verify.test.mjs', ...tasks.flatMap(item => item.deliverables)]) {
    note(file, originalRead(path.join(root, file)));
  }
  fs.readFileSync = function (target, ...args) {
    const bytes = originalRead.call(this, target, ...args);
    if (typeof target === 'string') {
      const rel = path.relative(root, target).split(path.sep).join('/');
      if (/^(src|test)\//.test(rel)) reads.push({ rel, key: note(rel, bytes) });
    }
    return bytes;
  };
  const makeAdapter = role => ({ chat(request) {
    const prompt = request.text;
    calls.push({ role, prompt });
    let text = '<orqestra-review>{"approved":true,"problems":[]}</orqestra-review>';
    if (role === 'Developer') {
      const selected = tasks.find(item => prompt.includes('HANDOFF for task ' + item.id));
      if (!selected) throw new Error('Unmatched task');
      const file = selected.deliverables[0];
      text = '<orqestra-file path="' + file + '">\n' + solutions[file] + '</orqestra-file>';
    }
    const events = new EventQueue();
    events.push({ type: 'completed', text, usage: null, limits: [] });
    events.end();
    return { events, stop() {} };
  } });
  let finished;
  const start = performance.now();
  try {
    await new TeamRun({ plan, agents, adapters: { codex: makeAdapter('Developer'), claude: makeAdapter('Reviewer') },
      workspace: root, cwd: root, emit(event) { if (event.type === 'run-finished') finished = event; } }).start();
  } finally {
    fs.readFileSync = originalRead;
  }
  const runnerMs = Math.round(performance.now() - start);
  const verification = spawnSync(process.execPath, ['--test', '--test-reporter=tap', path.join(root, 'test/verify.test.mjs')], { encoding: 'utf8' });
  const scans = calls.map(({ role, prompt }) => ({ role, promptChars: prompt.length,
    occurrences: Array.from(versions, ([key, text]) => [key, text.length ? prompt.split(text).length - 1 : 0]).filter(([, count]) => count > 0) }));
  const counts = role => scans.filter(call => call.role === role).length;
  const within = scans.reduce((n, call) => n + call.occurrences.reduce((m, [, count]) => m + count - 1, 0), 0);
  const between = Array.from(versions.keys()).filter(key => scans.filter(call => call.occurrences.some(([found]) => found === key)).length > 1).length;
  const cross = Array.from(versions.keys()).filter(key => ['Developer', 'Reviewer'].every(role => scans.some(call => call.role === role && call.occurrences.some(([found]) => found === key)))).length;
  console.log(JSON.stringify({ kind: name, status: finished?.status, workerCalls: counts('Developer'), reviewCalls: counts('Reviewer'),
    contextRequests: finished?.totals?.contextRequests, reads: reads.length, uniqueFiles: new Set(reads.map(read => read.rel)).size,
    repeatedVersionReads: reads.length - new Set(reads.map(read => read.key)).size,
    distinctVersionsRead: new Set(reads.map(read => read.key)).size, within, between, cross,
    promptChars: scans.map(({ role, promptChars }) => ({ role, promptChars })), runnerMs,
    throughVerificationMs: Math.round(performance.now() - start), testExit: verification.status,
    tests: verification.stdout.split('\n').filter(line => /^# (tests|pass|fail) /.test(line)) }));
  if (finished?.status !== 'done' || verification.status !== 0) process.exitCode = 1;
}
(async () => { for (const root of paths) await replay(root); })().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
```

