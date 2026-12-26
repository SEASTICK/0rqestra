// Offline builder for the Stage 2 interface (src/ui -> dist/renderer).
//
// Adapted from the 0rqestra preview template's builder. It uses only the repository's own
// TypeScript compiler and the vendored React runtime in vendor/react: no network, no CDN, no eval.
// The template's provider modules (sign-in, key vault, live workflows) are intentionally absent.
// PROVENANCE.md in vendor/react says the real app should later move to pinned npm React and a
// proper bundler; that is a separate step.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'src', 'ui');
const vendor = path.join(root, 'vendor', 'react');
const outdir = path.join(root, 'dist', 'renderer');

const jsx = { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2023, esModuleInterop: true };
const plain = { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2023 };

function compile(file, compilerOptions) {
  // .mjs names make TypeScript keep ES module syntax; compile them under a .js name (as the
  // template did) so they become CommonJS for the bundle.
  const fileName = file.replace(/.mjs$/, '.js');
  const out = ts.transpileModule(fs.readFileSync(path.join(src, file), 'utf8'), { fileName, reportDiagnostics: true, compilerOptions });
  const errors = (out.diagnostics || []).filter((d) => d.category === ts.DiagnosticCategory.Error);
  if (errors.length) {
    throw new Error(ts.formatDiagnosticsWithColorAndContext(errors, { getCurrentDirectory: () => root, getCanonicalFileName: (x) => x, getNewLine: () => '\n' }));
  }
  return out.outputText;
}

fs.rmSync(outdir, { recursive: true, force: true });
fs.mkdirSync(outdir, { recursive: true });
for (const file of ['index.html', 'app.css', 'recovery.css', 'connections.css', 'tasks.css', 'live.css', 'theme.css', 'boot.css', 'boot.js', 'shell.css', 'livechat.css', 'look.css', 'add-ai.css', 'agents.css', 'tree.css', 'live-view.css', 'work-pulse.css', 'areas.css']) {
  fs.copyFileSync(path.join(src, file), path.join(outdir, file));
}

const modules = {};
for (const name of ['react', 'react-dom', 'react-dom-client', 'scheduler']) {
  modules[name] = fs.readFileSync(path.join(vendor, `${name}.js`), 'utf8');
}
modules.app = compile('App.jsx', jsx);
modules.updateUI = compile('UpdateDialog.jsx', jsx);
modules.shell = compile('Shell.jsx', jsx);
modules.theme = compile('theme.mjs', plain);
modules.launch = compile('launch.mjs', plain);
modules.liveChatUI = compile('LiveChat.jsx', jsx);
modules.liveChat = compile('live-chat.mjs', plain);
modules.agentRuntime = compile('AgentRuntime.jsx', jsx);
modules.teamRun = compile('TeamRun.jsx', jsx);
modules.previewUI = compile('Preview.jsx', jsx);
modules.treeLayout = compile('tree-layout.mjs', plain);
modules.treeAI = compile('tree-ai.mjs', plain);
modules.activityUI = compile('Activity.jsx', jsx);
modules.agentPanelUI = compile('AgentPanel.jsx', jsx);
modules.capabilitiesUI = compile('Capabilities.jsx', jsx);
modules.markdownUI = compile('Markdown.jsx', jsx);
modules.openAsUI = compile('OpenAs.jsx', jsx);
modules.imageGallery = compile('ImageGallery.jsx', jsx);
modules.confirmUI = compile('Confirm.jsx', jsx);
modules.confirmText = compile('confirm-ui.mjs', plain);
modules.attachmentsUI = compile('Attachments.jsx', jsx);
modules.voiceInputUI = compile('VoiceInput.jsx', jsx);
modules.voiceInput = compile('voice-input.mjs', plain);
modules.memoryUI = compile('Memory.jsx', jsx);
modules.chats = compile('chats.mjs', plain);
modules.chatIO = compile('chat-io.mjs', plain);
modules.markdown = compile('markdown.mjs', plain);
modules.freshText = compile('fresh-text.mjs', plain);
modules.highlight = compile('highlight.mjs', plain);
modules.drawer = compile('drawer.mjs', plain);
modules.drawerUI = compile('Drawer.jsx', jsx);
modules.tex = compile('tex.mjs', plain);
modules.math = compile('math.mjs', plain);
modules.replyFacts = compile('reply-facts.mjs', plain);
modules.replyFactsUI = compile('ReplyFacts.jsx', jsx);
modules.orchestra = compile('orchestra.mjs', plain);
modules.orchestraUI = compile('Orchestra.jsx', jsx);
modules.visuals = compile('visuals.mjs', plain);
modules.visualUI = compile('Visual.jsx', jsx);
modules.conductorFigure = compile('ConductorFigure.jsx', jsx);
modules.projectTree = compile('project-tree.mjs', plain);
modules.streamBatch = compile('stream-batch.mjs', plain);
modules.settingsText = compile('settings-ui.mjs', plain);
modules.replyView = compile('reply-view.mjs', plain);
modules.projectTreeUI = compile('ProjectTree.jsx', jsx);
// KaTeX, vendored and pinned (vendor/katex/PROVENANCE.md): its own UMD build, used as it is.
modules.katex = fs.readFileSync(path.join(root, 'vendor', 'katex', 'katex.min.js'), 'utf8');
modules.shortcuts = compile('shortcuts.mjs', plain);
modules.webVersion = compile('web-version.mjs', plain);
modules.aiPlans = compile('ai-plans.mjs', plain);
modules.aiLogos = compile('ai-logos.mjs', plain);
modules.flavorUI = compile('flavor-ui.mjs', plain);
modules.aiSettings = compile('ai-settings.mjs', plain);
modules.camera = compile('camera.mjs', plain);
modules.treeRules = compile('tree-rules.mjs', plain);
modules.updateGate = compile('update-gate.mjs', plain);
modules.updateNotice = compile('update-notice.mjs', plain);
modules.storageKeys = compile('storage-keys.mjs', plain);
modules.accountsUI = compile('AccountsSetup.jsx', jsx);
modules.accountSetup = compile('account-setup.mjs', plain);
modules.friendsUI = compile('FriendsPage.jsx', jsx);
modules.projectHomeUI = compile('ProjectHome.jsx', jsx);
modules.avatarsUI = compile('Avatars.jsx', jsx);
modules.logbookUI = compile('Logbook.jsx', jsx);
modules.folderMenuUI = compile('FolderMenu.jsx', jsx);
modules.teamsText = compile('teams-ui.mjs', plain);
modules.areasText = compile('areas-ui.mjs', plain);
modules.areasUI = compile('Areas.jsx', jsx);
modules.applyText = compile('apply-ui.mjs', plain);
modules.applyUI = compile('ApplyIncoming.jsx', jsx);
modules.shareText = compile('share-ui.mjs', plain);
modules.incomingText = compile('incoming-ui.mjs', plain);
modules.shareUI = compile('ShareArea.jsx', jsx);
modules.teamBridge = compile('TeamBridge.jsx', jsx);
modules.agentQuestionUI = compile('AgentQuestion.jsx', jsx);
modules.liveTestUI = compile('LiveTest.jsx', jsx);
modules.liveWorkUI = compile('LiveWork.jsx', jsx);
modules.liveWorkText = compile('live-work-ui.mjs', plain);
modules.teamCatchUp = compile('team-catchup.mjs', plain);
modules.migrateDemo = compile('migrate-demo.mjs', plain);
modules.accountWelcome = compile('AccountWelcome.jsx', jsx);
modules.accountUI = compile('account-ui.mjs', plain);
modules.startDraft = compile('start-draft.mjs', plain);
modules.searchUI = compile('SearchDialog.jsx', jsx);
modules.workspaceSearch = compile('workspace-search.mjs', plain);
modules.projectMenuUI = compile('ProjectMenu.jsx', jsx);
modules.projectSettingsUI = compile('ProjectSettings.jsx', jsx);
modules.projectLifecycle = compile('project-lifecycle.mjs', plain);
modules.folderSetupUI = compile('FolderSetup.jsx', jsx);
modules.githubSetupUI = compile('GithubSetup.jsx', jsx);
modules.importChatsUI = compile('ImportChats.jsx', jsx);
modules.githubRepos = compile('github-repos.mjs', plain);
modules.projectRemoval = compile('project-removal.mjs', plain);
modules.githubAutonomyUI = compile('GithubAutonomy.jsx', jsx);
modules.githubRepoCardUI = compile('GithubRepoCard.jsx', jsx);
modules.cloudRun = compile('cloud-run.mjs', plain);
modules.cloudRunUI = compile('CloudRun.jsx', jsx);
modules.githubIntent = compile('github-intent.mjs', plain);
modules.visualIntent = compile('../main/visual-format.ts', plain);
modules.computerAccessUI = compile('ComputerAccess.jsx', jsx);
modules.workspaceUI = compile('Workspace.jsx', jsx);
modules.liveViewUI = compile('LiveView.jsx', jsx);
modules.liveViewText = compile('live-ui.mjs', plain);
modules.projectJoinUI = compile('ProjectJoin.jsx', jsx);
modules.joinText = compile('join-ui.mjs', plain);
modules.joinLinkUI = compile('JoinLink.jsx', jsx);
modules.joinLinkText = compile('join-link.mjs', plain);
modules.workspaceText = compile('workspace-ui.mjs', plain);
modules.libraryUI = compile('LibraryPanel.jsx', jsx);
modules.libraryText = compile('library-ui.mjs', plain);
modules.paneLayout = compile('pane-layout.mjs', plain);
modules.conductor = compile('conductor.mjs', plain);
modules.menuPlacement = compile('menu-placement.mjs', plain);
modules.workSteps = compile('work-steps.mjs', plain);
modules.runReviewUI = compile('RunReview.jsx', jsx);
modules.sharedTree = compile('shared-tree.mjs', plain);
modules.publicMemberTree = compile('../main/teams/multiplayer/public-member-tree.ts', plain);
modules.assignment = compile('../main/team/assignment.ts', plain);
modules.syncItems = compile('../main/sync/sync-items.ts', plain);
modules.accountWorkspace = compile('account-workspace.mjs', plain);
modules.checklistUI = compile('ChecklistPanel.jsx', jsx);
modules.shareProjectUI = compile('ShareProject.jsx', jsx);
modules.canvasImportUI = compile('CanvasImport.jsx', jsx);
modules.backupAgentsUI = compile('BackupAgents.jsx', jsx);
modules.backupHelpers = compile('backup-ui.mjs', plain);
modules.calmRun = compile('calm-run.mjs', plain);
modules.capabilitiesHelpers = compile('capabilities-ui.mjs', plain);
modules.onboarding = compile('onboarding.mjs', plain);
modules.addAIUI = compile('AddAI.jsx', jsx);
modules.addAIHelpers = compile('add-ai-ui.mjs', plain);
modules.agentsUI = compile('AgentsPage.jsx', jsx);
modules.agentsHelpers = compile('agents-ui.mjs', plain);
modules.helpToggleUI = compile('HelpToggle.jsx', jsx);
modules.helpToggle = compile('help-toggle.mjs', plain);
modules.sidebarUI = compile('sidebar-ui.mjs', plain);
modules.chatAgents = compile('chat-agents.mjs', plain);
modules.modelSwitches = compile('../main/model-switches.ts', plain);
modules.dockerSetupUI = compile('DockerSetup.jsx', jsx);
modules.appRunText = compile('app-run-ui.mjs', plain);
modules.newProjectUI = compile('NewProject.jsx', jsx);
modules.newProjectText = compile('new-project.mjs', plain);
modules.projectConfig = compile('../../../../packages/contracts/src/project-config.ts', plain);
modules.workPulse = compile('work-pulse.mjs', plain);
modules.bridgePanel = compile('bridge-panel.mjs', plain);
modules.workPulseUI = compile('WorkPulse.jsx', jsx);
modules.hostingText = compile('hosting-ui.mjs', plain);
modules.hostingBarUI = compile('HostingBar.jsx', jsx);
modules.hostedStageUI = compile('HostedStage.jsx', jsx);
modules.hostedStageText = compile('hosted-stage.mjs', plain);
modules.previewMenu = compile('preview-menu.mjs', plain);
modules.oneTab = compile('one-tab.mjs', plain);

const aliases = {
  './conductor.mjs': 'conductor',
  './JoinLink.jsx': 'joinLinkUI', './join-link.mjs': 'joinLinkText',
  '../main/teams/multiplayer/public-member-tree.ts': 'publicMemberTree', '../../team/assignment': 'assignment',
  './ImageGallery.jsx': 'imageGallery', './Confirm.jsx': 'confirmUI', './confirm-ui.mjs': 'confirmText',
  './SearchDialog.jsx': 'searchUI', './workspace-search.mjs': 'workspaceSearch',
  './UpdateDialog.jsx': 'updateUI', './camera.mjs': 'camera', './tree-rules.mjs': 'treeRules', './update-gate.mjs': 'updateGate', './update-notice.mjs': 'updateNotice', './storage-keys.mjs': 'storageKeys', './HostingBar.jsx': 'hostingBarUI', './hosting-ui.mjs': 'hostingText', './HostedStage.jsx': 'hostedStageUI', './hosted-stage.mjs': 'hostedStageText', './Shell.jsx': 'shell', './LiveView.jsx': 'liveViewUI', './live-ui.mjs': 'liveViewText', './theme.mjs': 'theme', './work-pulse.mjs': 'workPulse', './bridge-panel.mjs': 'bridgePanel', './WorkPulse.jsx': 'workPulseUI', './launch.mjs': 'launch', './LiveChat.jsx': 'liveChatUI', './live-chat.mjs': 'liveChat', './AgentRuntime.jsx': 'agentRuntime', './TeamRun.jsx': 'teamRun', './GithubAutonomy.jsx': 'githubAutonomyUI', './GithubRepoCard.jsx': 'githubRepoCardUI', './CloudRun.jsx': 'cloudRunUI', './cloud-run.mjs': 'cloudRun', './github-intent.mjs': 'githubIntent', '../main/visual-format.ts': 'visualIntent', './calm-run.mjs': 'calmRun', './Preview.jsx': 'previewUI', './tree-layout.mjs': 'treeLayout', './tree-ai.mjs': 'treeAI', './Activity.jsx': 'activityUI', './AgentPanel.jsx': 'agentPanelUI', './Capabilities.jsx': 'capabilitiesUI', './Markdown.jsx': 'markdownUI', './OpenAs.jsx': 'openAsUI', './Attachments.jsx': 'attachmentsUI', './VoiceInput.jsx': 'voiceInputUI', './voice-input.mjs': 'voiceInput', './Memory.jsx': 'memoryUI', './chats.mjs': 'chats', './chat-io.mjs': 'chatIO', './markdown.mjs': 'markdown', './highlight.mjs': 'highlight', './drawer.mjs': 'drawer', './Drawer.jsx': 'drawerUI', './fresh-text.mjs': 'freshText', './tex.mjs': 'tex', './math.mjs': 'math', './reply-facts.mjs': 'replyFacts', './ReplyFacts.jsx': 'replyFactsUI', './orchestra.mjs': 'orchestra', './Orchestra.jsx': 'orchestraUI', './visuals.mjs': 'visuals', './Visual.jsx': 'visualUI', './ConductorFigure.jsx': 'conductorFigure', './project-tree.mjs': 'projectTree', './stream-batch.mjs': 'streamBatch', './settings-ui.mjs': 'settingsText', './reply-view.mjs': 'replyView', './ProjectTree.jsx': 'projectTreeUI', '../../vendor/katex/katex.min.js': 'katex', './shortcuts.mjs': 'shortcuts', './web-version.mjs': 'webVersion', './ai-plans.mjs': 'aiPlans', './ai-logos.mjs': 'aiLogos', './flavor-ui.mjs': 'flavorUI', './ai-settings.mjs': 'aiSettings', './AccountsSetup.jsx': 'accountsUI', './account-setup.mjs': 'accountSetup', './FriendsPage.jsx': 'friendsUI', './teams-ui.mjs': 'teamsText', './areas-ui.mjs': 'areasText', './Areas.jsx': 'areasUI', './apply-ui.mjs': 'applyText', './ApplyIncoming.jsx': 'applyUI', './share-ui.mjs': 'shareText', './incoming-ui.mjs': 'incomingText', './ShareArea.jsx': 'shareUI', './TeamBridge.jsx': 'teamBridge', './AgentQuestion.jsx': 'agentQuestionUI', './LiveTest.jsx': 'liveTestUI', './LiveWork.jsx': 'liveWorkUI', './live-work-ui.mjs': 'liveWorkText', './shared-tree.mjs': 'sharedTree', './team-catchup.mjs': 'teamCatchUp', '../main/sync/sync-items.ts': 'syncItems', './account-workspace.mjs': 'accountWorkspace', './migrate-demo.mjs': 'migrateDemo', './AccountWelcome.jsx': 'accountWelcome', './account-ui.mjs': 'accountUI', './start-draft.mjs': 'startDraft', './ProjectMenu.jsx': 'projectMenuUI', './FolderSetup.jsx': 'folderSetupUI', './GithubSetup.jsx': 'githubSetupUI', './ImportChats.jsx': 'importChatsUI', './github-repos.mjs': 'githubRepos', './project-removal.mjs': 'projectRemoval', './ComputerAccess.jsx': 'computerAccessUI', './pane-layout.mjs': 'paneLayout',  './menu-placement.mjs': 'menuPlacement', './work-steps.mjs': 'workSteps', 'react-dom/client': 'react-dom-client', './RunReview.jsx': 'runReviewUI', './ChecklistPanel.jsx': 'checklistUI', './ShareProject.jsx': 'shareProjectUI', './CanvasImport.jsx': 'canvasImportUI', './BackupAgents.jsx': 'backupAgentsUI', './backup-ui.mjs': 'backupHelpers', './capabilities-ui.mjs': 'capabilitiesHelpers', './onboarding.mjs': 'onboarding', './AddAI.jsx': 'addAIUI', './add-ai-ui.mjs': 'addAIHelpers', './AgentsPage.jsx': 'agentsUI', './agents-ui.mjs': 'agentsHelpers', './HelpToggle.jsx': 'helpToggleUI', './help-toggle.mjs': 'helpToggle', './sidebar-ui.mjs': 'sidebarUI', './chat-agents.mjs': 'chatAgents', '../main/model-switches.ts': 'modelSwitches', './ProjectHome.jsx': 'projectHomeUI', './Avatars.jsx': 'avatarsUI', './Logbook.jsx': 'logbookUI', './FolderMenu.jsx': 'folderMenuUI', './Workspace.jsx': 'workspaceUI', './ProjectJoin.jsx': 'projectJoinUI', './join-ui.mjs': 'joinText', './workspace-ui.mjs': 'workspaceText', './LibraryPanel.jsx': 'libraryUI', './library-ui.mjs': 'libraryText', './DockerSetup.jsx': 'dockerSetupUI', './app-run-ui.mjs': 'appRunText', './NewProject.jsx': 'newProjectUI', './new-project.mjs': 'newProjectText', './ProjectSettings.jsx': 'projectSettingsUI', './project-lifecycle.mjs': 'projectLifecycle',
  './preview-menu.mjs': 'previewMenu', './one-tab.mjs': 'oneTab',
  '../../../../packages/contracts/src/project-config.ts': 'projectConfig',
  'next/dist/compiled/react': 'react', 'next/dist/compiled/react-dom': 'react-dom', 'next/dist/compiled/scheduler': 'scheduler',
};
// Every local import must resolve inside the bundle. A missing entry above compiles fine but throws
// "Unknown module" when the window starts, which shows as a blank window. Fail the build instead.
const unresolved = [];
for (const [key, code] of Object.entries(modules)) {
  for (const [, , target] of code.matchAll(/require\((["'])(\.[^"']+)\1\)/g)) {
    if (target !== './app.css' && !modules[aliases[target] ?? target]) unresolved.push(`${key} requires ${target}`);
  }
}
if (unresolved.length) throw new Error(`The interface bundle is missing modules:\n  ${unresolved.join('\n  ')}\nAdd them to modules and aliases in scripts/build-ui.mjs.`);
const body = Object.entries(modules)
  .map(([key, code]) => `${JSON.stringify(key)}:function(module,exports,require){\n${code}\n}`)
  .join(',\n');
const bundle = `/* 0rqestra interface. Third-party notices: THIRD-PARTY-LICENSE.txt */\n(()=>{'use strict';const modules={${body}};const cache={};const aliases=${JSON.stringify(aliases)};function require(name){if(name==='./app.css')return {};name=aliases[name]||name;if(cache[name])return cache[name].exports;if(!modules[name])throw Error('Unknown module '+name);const m=cache[name]={exports:{}};modules[name](m,m.exports,require);return m.exports;}require('app');})();\n`;
// Parse the whole bundle once: a syntax error (such as a name declared twice in one component) would
// otherwise only show at start as a blank window.
try {
  new vm.Script(bundle, { filename: 'app.js' });
} catch (error) {
  throw new Error(`The interface bundle does not parse: ${error.message}`, { cause: error });
}
fs.writeFileSync(path.join(outdir, 'app.js'), bundle);
fs.copyFileSync(path.join(vendor, 'THIRD-PARTY-LICENSE.txt'), path.join(outdir, 'THIRD-PARTY-LICENSE.txt'));
// KaTeX's styles and fonts, served from the app itself (the page allows fonts only from 'self'). The main process
// uses the same files for PDFs (main/docs/math-html.ts), from dist/katex.
const katexDir = path.join(root, 'vendor', 'katex');
fs.copyFileSync(path.join(katexDir, 'katex.min.css'), path.join(outdir, 'katex.min.css'));
fs.cpSync(path.join(katexDir, 'fonts'), path.join(outdir, 'fonts'), { recursive: true });
fs.copyFileSync(path.join(katexDir, 'LICENSE'), path.join(outdir, 'KATEX-LICENSE.txt'));
// Inter, the interface font (ui/fonts/PROVENANCE.md), beside KaTeX's fonts: look.css loads it from fonts/.
for (const file of fs.readdirSync(path.join(src, 'fonts')).filter((f) => f.endsWith('.woff2'))) fs.copyFileSync(path.join(src, 'fonts', file), path.join(outdir, 'fonts', file));
fs.copyFileSync(path.join(src, 'fonts', 'INTER-LICENSE.txt'), path.join(outdir, 'INTER-LICENSE.txt'));
fs.rmSync(path.join(root, 'dist', 'katex'), { recursive: true, force: true });
fs.mkdirSync(path.join(root, 'dist', 'katex'), { recursive: true });
for (const file of ['katex.min.js', 'katex.min.css', 'LICENSE']) fs.copyFileSync(path.join(katexDir, file), path.join(root, 'dist', 'katex', file));
fs.cpSync(path.join(katexDir, 'fonts'), path.join(root, 'dist', 'katex', 'fonts'), { recursive: true });
// Libraries for visual answers (vendor/*/PROVENANCE.md), loaded by ui/Visual.jsx only when a reply draws one.
for (const [dir, file, license] of [['plotly', 'plotly-strict.min.js', 'LICENSE'], ['mathjs', 'math.min.js', 'LICENSE'], ['mermaid', 'mermaid.min.js', 'LICENSE'], ['dompurify', 'purify.min.js', 'LICENSE']]) {
  fs.copyFileSync(path.join(root, 'vendor', dir, file), path.join(outdir, file));
  fs.copyFileSync(path.join(root, 'vendor', dir, license), path.join(outdir, `${dir.toUpperCase()}-LICENSE.txt`));
  if (dir === 'mathjs') fs.copyFileSync(path.join(root, 'vendor', dir, 'THIRD-PARTY-LICENSES.txt'), path.join(outdir, 'MATHJS-THIRD-PARTY-LICENSES.txt'));
}
// App icon for the window (dist/icon.ico on Windows, dist/icon.png elsewhere) and the page favicon.
const iconDir = path.join(root, 'assets', 'icon');
for (const file of ['icon.ico', 'icon.png']) fs.copyFileSync(path.join(iconDir, file), path.join(root, 'dist', file));
fs.copyFileSync(path.join(iconDir, 'png', 'icon-32.png'), path.join(outdir, 'favicon.png'));
// The start screen and the About section show the icon at 76 px (and sharp on high-density screens).
fs.copyFileSync(path.join(iconDir, 'png', 'icon-256.png'), path.join(outdir, 'logo.png'));
console.log('Built the 0rqestra interface offline.');
