import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import './app.css';
import { zoomAt, wheelCamera } from './camera.mjs';
import { AGREED_ROLES, isAgreedRole, canConnect, nextPriority, priorityConflict } from './tree-rules.mjs';
import {useUpdates,UpdateDialog} from './UpdateDialog.jsx';
import {prepareForUpdate} from './update-gate.mjs';
import {PROJECTS_KEY,keepUnreadable,readStored} from './storage-keys.mjs';
import {deltaBatcher,saveBatcher,workIsLive} from './stream-batch.mjs';
import {accountSummary} from './settings-ui.mjs';
import {contextLine,projectConfig} from './new-project.mjs';
import {DEMO_REMOVED_KEY,cleanDemoStorage,migrateProject,withAgentKey} from './migrate-demo.mjs';
import {ProfileMenu,SettingsDialog,HelpDialog,UpdateIntro} from './Shell.jsx';
import {readTheme,applyTheme} from './theme.mjs';
import {readMotion,decorationMoves} from './work-pulse.mjs';
import {WorkMotion,WorkTrail,useWork,useMotionSetting,WorkAnnouncer,useLinger} from './WorkPulse.jsx';
import {appShortcut,focusesMessageOnOpen,sendsOnEnter,shortcutLabel,touchOnly,typesIntoMessage} from './shortcuts.mjs';
import {watchVersion} from './web-version.mjs';
import {readLaunch,dismissBoot} from './launch.mjs';
import {TAB_CHANNEL,watchTabs,readWrite,writtenByNewer,stampWrite} from './one-tab.mjs';
import {ChatTargetPicker,MessageActions,MessageRewrite,AssistantMessage,WebSearchCard} from './LiveChat.jsx';
import {effortLabel,liveModel,modelLabel,vendorOf} from './reply-facts.mjs';
import {Orchestra} from './Orchestra.jsx';
import {ConductorFigure} from './ConductorFigure.jsx';
import {ProjectTree} from './ProjectTree.jsx';
import {addressed,chatAddress,peopleFor,taskTitle} from './project-tree.mjs';
import {
productToOpen,parsePlan,keepRequirements,resolveDependencies,startChain,CHAIN_MICROS,requirementsFor,outstandingRequirements,autoRecovery,chainFor,withLead,isAutoManager,teamTools,readTarget,saveTarget,effectiveTarget,historyFor,newAssistant,applyChatEvent,settleInterrupted,parsePlanRequest,plannerOf,replanMessage,planningUsage,parseRemember,addMemory,directPlanFor,undoableRunId,placeProducts,mergeProducts,readProblem,addProblem,problemsFor,fixMessage,editMessage,isRealAgent,autoTeam,mixTeam,usesOneTool,onlyManager,starterTeam,teamNeedsSetup,teamForPlan,productProgress,readyProviders,runProblem,agentFieldsToSave,teamMembers,managerSkillRefs,teamAgents,planAssignments,newTeamRun,applyTeamEvent,nodeStates,agentTarget,nodeFieldsFor,agentBadge,TEST_PROMPT,isTerminal,greeting,teamRunText, wantsTeam, requestedAccess, isNotice,toastMs,TOAST_FADE_MS, teamChangeText, nodeActivity, hasAgentTeam, coordinationFor, splitForCoordination, busyAgents, pendingDecisions, markDecisionsAsked, decisionMessage, autoDecisionAllowed, withQuestionCards, CAPABILITIES, CAPABILITY_LABEL, PERMISSIONS, PERMISSION_LABEL, roleCapabilities, rolePermissions, quickFixMessage, TOOL_NAMES}
 from './live-chat.mjs';
import {AgentRunsOn,TryAgent} from './AgentRuntime.jsx';
import {AutoStep,PlanCard,TeamRunCard,PlannerCard} from './TeamRun.jsx';
import {CloudRunCard} from './CloudRun.jsx';
import {runsOn,cloudGoal,cloudBudget} from './cloud-run.mjs';
import {ImageGalleryProvider} from './ImageGallery.jsx';
import {ConfirmHost,askConfirm} from './Confirm.jsx';
import {chatAgentChoice,modelSwitch,targetAfterSwitch} from './chat-agents.mjs';
import {modelOrAuto} from '../main/model-switches.ts';
import {ProductNode,ProductPreview} from './Preview.jsx';
import {UsagePanel,UsageButton} from './Activity.jsx';
import {readProjectsOpen,saveProjectsOpen,shownProjects} from './sidebar-ui.mjs';
import {AgentPanel} from './AgentPanel.jsx';
import {MemoryDialog} from './Memory.jsx';
import {runFiles} from './calm-run.mjs';
import {START_IDEAS,isNewUser} from './onboarding.mjs';
import {addChats,chatList,chatTitle,ensureGeneral,GENERAL_ID,isGeneral,needsProject,promoteChat,windowTitle,removeChat,switchChat,renameChat,withAutoChatName,CHAT_WINDOW,earlierStart,firstShownMessage,messagesEnter,enqueue,withoutQueued,queueStep,restoredText,restoreNote,queueKey,QUEUE_MAX,rewritable,chatWork,stopLabel,rewriteFrom,nameAfterRewrite} from './chats.mjs';
import {chatToMarkdown,downloadText,exportFileName,exportMessages,parseImport,toAppChats} from './chat-io.mjs';
import {AttachMenu,PendingAttachments,SentAttachments,attachFiles,handlePaste,MAX_ATTACHMENTS} from './Attachments.jsx';
import {VoiceInput} from './VoiceInput.jsx';
import {insertAtCursor} from './voice-input.mjs';
import {arrangeTree} from './tree-layout.mjs';
import {aiProducts,AI_BOX_HEIGHT,aiActivity,aiLayout,hasAIView,tiedToOwnAI} from './tree-ai.mjs';
import {AddAIPage,AILogo} from './AddAI.jsx';
import {forTeam,readAISettings,saveAISettings} from './ai-settings.mjs';
import {colorFor} from './ai-logos.mjs';
import {flavorOf,isCustomerApp,connectFirst,agentBillingNote,notReady,AI_STARTING} from './flavor-ui.mjs';
import {mergeStatuses} from './add-ai-ui.mjs';
import {AccountLoading,AccountWelcome} from './AccountWelcome.jsx';
import {adoptDraft,takeDraft} from './start-draft.mjs';
// A first message typed on the website before signing in (start-draft.mjs): kept for this tab until the chat shows.
const sessionStore=()=>{try{return window.sessionStorage;}catch{return null;}};
adoptDraft(window,sessionStore());
import {DockerWelcome} from './DockerSetup.jsx';
import {NewProjectWizard} from './NewProject.jsx';
import {showDockerStep} from './app-run-ui.mjs';
import {ProjectJoin} from './ProjectJoin.jsx';
import {JoinConfirmDialog,JoinInviteBanner,JoinWithLinkDialog} from './JoinLink.jsx';
import {connectJoinedProject,forgetJoin,joinError,pendingJoin,takeJoinFromAddress} from './join-link.mjs';
import {joinsToOpen} from './join-ui.mjs';
import {ACCOUNT_CHOICE_KEY,accountLabel,gateState} from './account-ui.mjs';
import {BridgePanel,TeamInfoMessage,TeamOverlay,overlayBoxes} from './TeamBridge.jsx';
import {AgentQuestionCard} from './AgentQuestion.jsx';
import {LogbookDialog} from './Logbook.jsx';
import {AvatarsContext,ProjectPeople} from './Avatars.jsx';
import {ChecklistPanel} from './ChecklistPanel.jsx';
import {LibraryPanel} from './LibraryPanel.jsx';
import {BackupAgents} from './BackupAgents.jsx';
import {ShareProjectDialog} from './ShareProject.jsx';
import {NetworkSetup} from './Workspace.jsx';
import {LiveDialog} from './LiveView.jsx';

import {CanvasImport} from './CanvasImport.jsx';
import {connectionNotice,errorText,displayName,linkedTeamProject,disconnectKey,sharedIdsToRecord,sharedProjectsToConnect,sharedProjectsOf,memberStatus,memberLabel,waitingCount,unreadCount,NODE_H,SORT_REQUEST,checklistProgress,planPrompt,friendsTabCounts,projectPeople,sharedMark} from './teams-ui.mjs';
import {FriendsPage} from './FriendsPage.jsx';
import {applyTree,mergeTrees,sharedTree,treeKey} from './shared-tree.mjs';
import {SearchDialog} from './SearchDialog.jsx';
import {ProjectNotices} from './ProjectHome.jsx';
const sharedWaiting=(view,p)=>{if(!p?.sharedProjectId||!view||view.status!=='signed_in')return null;for(const team of view.teams||[])for(const sp of team.projects||[])if(sp.id===p.sharedProjectId&&!sp.link)return {team,project:sp};return null;};
import {ProjectMenu,ChatMenu,ProjectActionDialog,RenameProjectForm} from './ProjectMenu.jsx';
import {DeleteProjectDialog,LifecycleNotices,ProjectSettings} from './ProjectSettings.jsx';
import {missingShared,withoutProjects} from './project-lifecycle.mjs';
import {FolderSetup} from './FolderSetup.jsx';
import {GithubSetup} from './GithubSetup.jsx';
import {GithubRepoCard} from './GithubRepoCard.jsx';
import {REPO_NOTE, hasRepoCard, suggestRepoName, wantsNewRepo} from './github-intent.mjs';
import {ImportChats} from './ImportChats.jsx';
import {AGENT_LIBRARY_KEY,isRunning,readLibrary,renameProject,retireAgents,teamLinkFor,withoutProject} from './project-removal.mjs';
import {ComputerAccess,ProjectEnvironment} from './ComputerAccess.jsx';
import {AgentsPage} from './AgentsPage.jsx';
import {PROFILES_CACHE_KEY,readProfilesCache,withProfiles,placements,profileFromNode,linkProfile,unlinkProfile,linkManager,applyRoleChange,savedSpecialists,savedManagers,profileEdits,detachNode,runsOnText,nodeFromProfile} from './agents-ui.mjs';
import {RunReview,useChangeFolder,useRunChanges} from './RunReview.jsx';
import {DEFAULT_RATIO,DIVIDER,NARROW,chatWidth,fitsSplit,ratioAt,ratioForKey,readLayout,saveLayout,shownView,panelFor} from './pane-layout.mjs';
import {catchUpDue,catchUpMessage,withCatchUp} from './team-catchup.mjs';
import {bindWorkspace,setAside} from './account-workspace.mjs';
import {applyItems} from '../main/sync/sync-items.ts';

const ICONS = {
  pin: <><path d="M9 4h6l-1 6 3 3v2H7v-2l3-3-1-6z"/><path d="M12 15v5"/></>,
  user: <><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-6 8-6s8 2 8 6"/></>,
  tree: <><path d="M12 3v5m-7 4V8h14v4M5 16v5m14-5v5M12 8v10"/><rect x="2" y="12" width="6" height="4" rx="1"/><rect x="16" y="12" width="6" height="4" rx="1"/><rect x="9" y="18" width="6" height="4" rx="1"/></>,
  chat: <path d="M20 11a8 8 0 0 1-8 8H5l-4 3 2-7a8 8 0 1 1 17-4Z"/>,
  globe: <><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3Z"/></>,
  desktop: <><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8m-4-4v4"/></>,
  phone: <><rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18h2"/></>,
  cursor: <path d="M5 3l14 7-6 2-2 6L5 3Z"/>,
  arrange: <><rect x="9" y="3" width="6" height="4" rx="1"/><rect x="3" y="17" width="6" height="4" rx="1"/><rect x="15" y="17" width="6" height="4" rx="1"/><path d="M12 7v5M6 17v-5h12v5"/></>,
  clip: <path d="M20.5 11.5 12.4 19.6a5 5 0 0 1-7.1-7.1l8.5-8.5a3.4 3.4 0 0 1 4.8 4.8l-8.5 8.5a1.8 1.8 0 0 1-2.5-2.5l7.8-7.8"/>,
  refresh: <path d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6"/>,
  plus: <path d="M12 5v14M5 12h14"/>,
  download: <path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>,
  upload: <path d="M12 16V5M7 10l5-5 5 5M5 20h14"/>,
  copy: <><rect x="9" y="9" width="11" height="11" rx="2.5"/><path d="M5 15H4.5A1.5 1.5 0 0 1 3 13.5v-9A1.5 1.5 0 0 1 4.5 3h9A1.5 1.5 0 0 1 15 4.5V5"/></>,
  edit: <path d="M4 20h4L18.5 9.5a2.1 2.1 0 0 0-4-4L4 16v4ZM13.5 6.5l4 4"/>,
  retry: <path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/>,
  arrow: <path d="m5 12 7-7 7 7M12 5v14"/>,
  chevron: <path d="m9 5 7 7-7 7"/>,
  gauge: <><path d="M3.5 16a8.5 8.5 0 1 1 17 0"/><path d="m12 16 4-4.5"/><path d="M3.5 16h17"/></>,
  close: <path d="m6 6 12 12M6 18 18 6"/>,
  expand: <><path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5M3 3l6 6m12-6-6 6M3 21l6-6m12 6-6-6"/></>,
  minimize: <path d="M3 9h6V3m12 6h-6V3M3 15h6v6m12-6h-6v6"/>,
  folder: <path d="M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v10H3Z"/>,
  settings: <><path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="3"/><circle cx="15" cy="17" r="3"/></>,
  clock: <><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></>,
  link: <><path d="m10 13 4-4m-7 7-1 1a4 4 0 0 1-6-6l5-5a4 4 0 0 1 6 0m2 5 1-1a4 4 0 0 1 6 6l-5 5a4 4 0 0 1-6 0" transform="translate(2 -1)"/></>,
  grid: <><rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/></>,
  code: <path d="m8 7-5 5 5 5m8-10 5 5-5 5m-3-13-2 20"/>,
  check: <path d="m5 12 4 4L19 6"/>,
  info: <><circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/></>,
  warning: <><path d="M10.3 4.2 2.6 18a2 2 0 0 0 1.7 3h15.4a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0z"/><path d="M12 10v4M12 17.5h.01"/></>,
  search: <><circle cx="10" cy="10" r="6"/><path d="m15 15 5 5"/></>,
  undo: <path d="M8 4 3 9l5 5M3 9h11a6 6 0 0 1 0 12"/>,
  more: <><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></>,
  trash: <><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/></>,
  robot: <><rect x="4" y="7.5" width="16" height="12.5" rx="4"/><path d="M12 7.5V4.5"/><circle cx="12" cy="3.25" r="1.25"/><circle cx="9" cy="13.5" r="1.5"/><circle cx="15" cy="13.5" r="1.5"/></>,
  spark: <><path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5Z"/><path d="m20 2 1 2 2 1-2 1-1 2-1-2-2-1 2-1Z"/></>,
  panel: <><rect x="3" y="3" width="18" height="18" rx="3"/><path d="M16 3v18"/></>,
  hideLeft: <><rect x="3" y="3" width="18" height="18" rx="3"/><path d="M9 3v18m7-12-3 3 3 3"/></>,
  hideRight: <><rect x="3" y="3" width="18" height="18" rx="3"/><path d="M15 3v18M8 9l3 3-3 3"/></>,
  sun: <><circle cx="12" cy="12" r="4"/><path d="M12 1v2m0 18v2M1 12h2m18 0h2M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2"/></>,
};
// The 0rqestra app mark. Same drawings as assets/icon/icon.svg (master, used above 48 px) and
// icon-small.svg (heavier, used at 48 px and below), so the in-app logo matches the app icon.
function AppMark({size=32}) {
  // The app icon (assets/icon/icon.svg; icon-small.svg at 48 px and below): a small team tree in white on violet,
  // the ring on top (the 0, the Manager) linked to two nodes (its team).
  const small=size<=48;
  return <svg width={size} height={size} viewBox="0 0 1024 1024" role="img" aria-label="Orqestra"><defs><linearGradient id="orq-mark-tile" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#9b6bff"/><stop offset="1" stopColor="#5b21b6"/></linearGradient></defs>{small?<>
    <rect x="8" y="8" width="1008" height="1008" rx="240" fill="url(#orq-mark-tile)"/>
    <g stroke="#fff" strokeWidth="72" strokeLinecap="round" fill="none"><path d="M512 448 L290 700"/><path d="M512 448 L734 700"/></g>
    <circle cx="512" cy="330" r="118" fill="none" stroke="#fff" strokeWidth="84"/><circle cx="290" cy="700" r="108" fill="#fff"/><circle cx="734" cy="700" r="108" fill="#fff"/>
  </>:<>
    <rect x="40" y="40" width="944" height="944" rx="230" fill="url(#orq-mark-tile)"/>
    <g stroke="#fff" strokeWidth="48" strokeLinecap="round" fill="none"><path d="M512 454 L318 688"/><path d="M512 454 L706 688"/></g>
    <circle cx="512" cy="350" r="104" fill="none" stroke="#fff" strokeWidth="60"/><circle cx="318" cy="688" r="84" fill="#fff"/><circle cx="706" cy="688" r="84" fill="#fff"/>
  </>}</svg>;
}
// Two people in gray, after the name: a project shared with friends (in the sidebar, like a team in Teams). A green dot
// lights while someone else is in the project, and the title says who (teams-ui.mjs sharedMark).
function SharedMark({ live = false, label = 'Shared with friends' }) { return <svg className={`shared-mark${live ? ' is-live' : ''}`} width="16" height="14" viewBox="0 0 16 14" role="img" aria-label={label}><title>{label}</title><circle cx="10.6" cy="3.6" r="2.4" fill="currentColor" opacity=".55"/><path d="M6.6 12.4c0-2.5 1.8-4.3 4-4.3s4 1.8 4 4.3z" fill="currentColor" opacity=".55"/><circle cx="5.4" cy="4.4" r="2.8" fill="currentColor" stroke="var(--shared-mark-ring, #fff)" strokeWidth="1"/><path d="M.6 13.4c0-2.9 2.1-4.9 4.8-4.9s4.8 2 4.8 4.9z" fill="currentColor" stroke="var(--shared-mark-ring, #fff)" strokeWidth="1"/>{live && <circle className="shared-live" cx="13.2" cy="10.6" r="2.7" strokeWidth="1.6"/>}</svg>; }
// The message box. Its text is kept here, not in App, so a key press re-renders this box alone instead of the whole
// window with every message (measured 2026-12-23 in the web app: 3.5 ms of rendering per key at 300 messages, growing
// with the chat). App keeps the text in textRef, which outlives the box (another page, another chat), and hears only
// when the box goes between empty and not (onEmpty), for the send button.
function ComposerBox({textRef, setterRef, onEmpty, boxRef, ...rest}) {
  const [value,setValue]=useState(textRef.current);
  useEffect(()=>{setterRef.current=setValue;setValue(textRef.current);return()=>{if(setterRef.current===setValue)setterRef.current=null;};},[setterRef,textRef]);
  return <textarea ref={boxRef} {...rest} value={value} onChange={e=>{const v=e.target.value;textRef.current=v;setValue(v);onEmpty(!v.trim());}}/>;
}

function Icon({name, size=18, ...rest}) { return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...rest}>{ICONS[name] || ICONS.spark}</svg>; }
const ROLES = AGREED_ROLES;
const ROLE_COLOR = {Manager:'green',Planner:'blue',Builder:'violet',Developer:'violet','Code Reviewer':'amber',Debugger:'pink','Security Reviewer':'teal',Reviewer:'amber',Tester:'teal',Researcher:'blue',Database:'teal',Designer:'pink',Documentation:'amber',Security:'pink'};
const ROLE_ICON = {Manager:'tree',Planner:'grid',Builder:'code',Developer:'code','Code Reviewer':'check',Debugger:'search','Security Reviewer':'check',Reviewer:'check',Tester:'check',Researcher:'search',Database:'folder',Designer:'spark',Documentation:'folder',Security:'check'};
const id = () => crypto.randomUUID();
// Sync records for each member's own tree; the older key held the one shared tree per project (read only to
// know which local trees came from it).
const MEMBER_SYNC_KEY='orqestra.memberTreeSync.v1';
const LEGACY_TREE_SYNC_KEY='orqestra.sharedTreeSync.v1';
const clone = (x) => JSON.parse(JSON.stringify(x));
// A new project starts with its Manager only; the user adds agents and chooses their tools.
function initialGraph() { return { nodes:[{id:'manager',name:'Manager',role:'Manager',priority:1,x:410,y:75,agent:null}], edges:[] }; }
const makeProject = (name) => ({id:id(),name,graph:initialGraph(),messages:[]});
// Saved projects are kept. Anything left from the removed Demo mode is cleaned up once
// (migrate-demo.mjs); `demoWasRemoved` tells the window to explain that once.
let demoWasRemoved=false;
// A save that could not be read is copied aside (keepUnreadable) before the fresh workspace is
// saved over it. If even the copy fails, saving stays off so the damaged save is not overwritten.
let unreadableKeptAs=null;let saveBlocked=false;
// One tab of the web app in use at a time (one-tab.mjs): this tab, its saves, and the last save stamp it read or wrote.
let tabElsewhere=false;const thisTab={id:id(),opened:Date.now()};let tabWrites=0;let knownWrite=null;
function loadWorkspace() {
  let stored=null;let raw=null;
  try { raw=readStored(localStorage,PROJECTS_KEY); } catch { /* Unavailable storage: a fresh workspace. */ }
  knownWrite=readWrite(globalThis.localStorage);
  try { const v=JSON.parse(raw); if(Array.isArray(v) && v.length && v.every(p=>typeof p.id==='string' && typeof p.name==='string' && Array.isArray(p.graph?.nodes) && Array.isArray(p.graph?.edges) && Array.isArray(p.messages))) stored=v; } catch { /* Unreadable: handled below. */ }
  if(!stored&&raw&&raw!=='[]'){try{unreadableKeptAs=keepUnreadable(localStorage,raw);}catch{unreadableKeptAs=null;}saveBlocked=!unreadableKeptAs;}
  try { if(cleanDemoStorage(localStorage,stored||[])&&!localStorage.getItem(DEMO_REMOVED_KEY)){demoWasRemoved=true;localStorage.setItem(DEMO_REMOVED_KEY,'1');} } catch { /* nothing to clean */ }
  if(stored) return ensureGeneral(stored.map(p=>migrateProject({...p,messages:settleInterrupted(p.messages)})));
  return ensureGeneral([makeProject('My first project')]);
}
const isWorking=state=>['working','reviewing'].includes(state);
// Live Sync phase 3: one run id per approved plan message, used by the task register and the reservation alike.
const planRunId=assistantId=>`plan-${String(assistantId).replace(/[^A-Za-z0-9_-]/g,'').slice(0,90)}`;
// canConnect comes from tree-rules.mjs (D1: cycles between specialists are allowed).

// The panel slide now running for each kind (nav-moving, panes-moving), so a quick second toggle does not end the
// first one's class early.
const slides={};
function App() {
  const [storedProjects,setProjects]=useState(loadWorkspace);
  // Saved agents (Agents page, main/capabilities/profile-store.ts). Tree nodes linked to one (profileId)
  // show and run with its current settings; the stored projects keep only each node's own copy.
  const [profiles,setProfiles]=useState(()=>{try{return readProfilesCache(localStorage);}catch{return [];}});
  useEffect(()=>{try{localStorage.setItem(PROFILES_CACHE_KEY,JSON.stringify(profiles));}catch{/* kept for this session */}},[profiles]);
  useEffect(()=>{const api=window.orqestra?.capabilities?.profiles;if(!api)return;api.list().then(list=>{if(Array.isArray(list))setProfiles(list);}).catch(()=>{});},[]);
  const projects=useMemo(()=>withProfiles(storedProjects,profiles),[storedProjects,profiles]);
  const [agentsFocus,setAgentsFocus]=useState(null);
  const [activeId,setActiveId]=useState(projects[0].id);
  const project=projects.find(p=>p.id===activeId)||projects[0];
  const graph=project.graph;
  // "Ask anything": questions that belong to no project, answered by the Manager alone (chats.mjs).
  const general=isGeneral(project);
  // Workspace layout (pane-layout.mjs): which panes show, the chat's share of a split, and the sidebar. Saved across restarts.
  const [initialLayout]=useState(()=>{try{return readLayout(localStorage);}catch{return readLayout(null);}});
  const [view,setView]=useState(initialLayout.view);
  const [chatRatio,setChatRatio]=useState(initialLayout.chatRatio);
  // Each project's tree camera (zoom and position), so hiding and showing the tree keeps the view.
  const cameras=useRef({});
  const [productsByProject,setProductsByProject]=useState({});
  const [previewId,setPreviewId]=useState(null);
  const [agentPanelId,setAgentPanelId]=useState(null);
  // Files and images waiting to be sent with the next message, per project (Attachments.jsx).
  const [pendingFiles,setPendingFiles]=useState({});
  const [previewVersion,setPreviewVersion]=useState(0);
  // The first page of a new build opens by itself, once per project in this session (productToOpen): only while the
  // preview fits next to the chat and nothing is open there, so it never takes the chat or another preview away.
  const autoPreviewSlot=useRef(null);const autoPreviewed=useRef(new Set());
  // Apps the team built, running in the sandbox (main/sandbox): per project, per product, its host and status.
  const [appsByProject,setAppsByProject]=useState({});
  const [previewProblems,setPreviewProblems]=useState({});
  const [selected,setSelected]=useState(null);
  const [selectedEdge,setSelectedEdge]=useState(null);
  const [connecting,setConnecting]=useState(null);
  const [dialog,setDialog]=useState(null);
  const [permissionRequest,setPermissionRequest]=useState(null);
  const pendingPermission=useRef(null);
  // Per run in this project: files waiting to be applied (Review changes on the run's card).
  const runChanges=useRunChanges(project.id);
  // Run recovery: the provider a run card sent the user to sign in to, and the task being retried.
  const [accountsFocus,setAccountsFocus]=useState(null);
  const [retrying,setRetrying]=useState(null);
  const [agentLibrary,setAgentLibrary]=useState(()=>{try{return readLibrary(localStorage);}catch{return [];}});
  useEffect(()=>{try{localStorage.setItem(AGENT_LIBRARY_KEY,JSON.stringify(agentLibrary));}catch{/* kept for this session */}},[agentLibrary]);
  const [toast,setToast]=useState('');const [toastHeld,setToastHeld]=useState(false);const [toastLeaving,setToastLeaving]=useState(false);
  const updates=useUpdates();
  // The message box's text (ComposerBox): setInput takes a value or a function of the current text, as useState did.
  const inputText=useRef('');
  const composerSetter=useRef(null);
  const [inputEmpty,setInputEmpty]=useState(true);
  // Messages written while Orqestra replies, per chat, sent in order once the reply is done (chats.mjs, queueStep).
  const [queued,setQueued]=useState({});
  const waiting=queued[queueKey(project)]||[];
  const setInput=useCallback(v=>{const next=typeof v==='function'?v(inputText.current):v;inputText.current=next;setInputEmpty(!String(next).trim());composerSetter.current?.(next);},[]);
  const composerRef=useRef(null);
  // The message box takes focus once for each person signed in (and once signed out), when it first shows with no
  // dialog over it, so typing starts a message as in ChatGPT and Claude (shortcuts.mjs).
  const openFocus=useRef(null);
  useEffect(()=>{const who=teamsView?.userId||'signed-out';if(openFocus.current===who||!composerRef.current||dialog||modalShown())return;openFocus.current=who;if(focusesMessageOnOpen({active:document.activeElement}))composerRef.current.focus();});
  // Spoken text (VoiceInput) goes in at the cursor, ready to be edited before sending.
  function insertSpoken(text){const box=composerRef.current;const start=box?.selectionStart,end=box?.selectionEnd;let caret=0;setInput(prev=>{const next=insertAtCursor(prev,start,end,text);caret=next.caret;return next.value;});requestAnimationFrame(()=>{const b=composerRef.current;if(b){b.focus();b.setSelectionRange(caret,caret);}});}
  const [history,setHistory]=useState([]);
  // A phone or a very narrow window: the sidebar is a drawer over the chat, closed at start and after each move.
  const [narrow,setNarrow]=useState(()=>Boolean(window.matchMedia?.(NARROW).matches));
  // A window made wide again gets the sidebar the person last chose there (the layout keeps it while narrow).
  useEffect(()=>{const mq=window.matchMedia?.(NARROW);if(!mq)return undefined;setNarrow(mq.matches);const on=()=>{setNarrow(mq.matches);if(!mq.matches){let open=true;try{open=readLayout(localStorage).navOpen;}catch{/* the default */}setNavOpen(open);}};mq.addEventListener?.('change',on);return()=>mq.removeEventListener?.('change',on);},[]);
  const [navOpen,setNavOpen]=useState(()=>initialLayout.navOpen&&!narrow);
  // The sidebar and the chat and tree panels slide with a view transition: the browser moves pictures of the panels, so
  // the chat is not laid out again on every frame. The class (nav-moving, panes-moving) names the panels for this
  // transition only (app.css), so other transitions, like the theme fade, stay as they are. With motion off (or no view
  // transitions) the change is immediate.
  const slide=(kind,update)=>{const root=document.documentElement;const go=()=>flushSync(update);if(typeof document.startViewTransition!=='function'||!decorationMoves(root.getAttribute('data-motion'),window.matchMedia?.('(prefers-reduced-motion: reduce)').matches))return go();root.classList.add(kind);const move=document.startViewTransition(go);slides[kind]=move;move.finished.finally(()=>{if(slides[kind]===move){root.classList.remove(kind);delete slides[kind];}});};
  const moveNav=next=>slide('nav-moving',()=>setNavOpen(next));
  // The panel buttons (Expand chat, Show workspace, Tree only, Hide team tree, Show chat beside tree) slide the panels;
  // opening a project or a chat still changes them at once.
  const movePanes=update=>slide('panes-moving',update);
  // A drawer (Files, Checklist, Group chat) that closes slides back out the way it came in (tasks.css).
  const closeDrawer=update=>slide('drawer-moving',update);
  const [projectsOpen,setProjectsOpen]=useState(()=>readProjectsOpen(localStorage));
  useEffect(()=>{saveProjectsOpen(localStorage,projectsOpen);},[projectsOpen]);
  useEffect(()=>{try{saveLayout(localStorage,{view,chatRatio,navOpen:narrow?readLayout(localStorage).navOpen:navOpen});}catch{/* kept for this session */}},[view,chatRatio,navOpen,narrow]);
  // The width the two panes share, measured so a saved split fits the window it opens in.
  const [panelsWidth,setPanelsWidth]=useState(0);
  const panelsEl=useRef(null);const panelsObserver=useRef(null);const chatPanelEl=useRef(null);const resizing=useRef(null);
  const panelsRef=useCallback(el=>{panelsObserver.current?.disconnect();panelsObserver.current=null;panelsEl.current=el;if(el&&typeof ResizeObserver!=='undefined'){const ro=new ResizeObserver(entries=>{const w=entries[0]?.contentRect?.width;if(w)setPanelsWidth(Math.round(w));});ro.observe(el);panelsObserver.current=ro;}},[]);
  const [theme,setTheme]=useState(()=>readTheme(localStorage));
  const [motion,setMotion]=useState(()=>readMotion(localStorage));
  const workAnimated=useMotionSetting(motion);
  // Settings → AI and AI accounts: which AIs and models the team may use, and the routing mode (per app, in this window's storage).
  const [aiSettings,setAISettings]=useState(()=>readAISettings(localStorage));
  const changeAISettings=next=>{setAISettings(next);saveAISettings(localStorage,next);};
  useEffect(()=>{applyTheme(theme,document.documentElement,localStorage);},[theme]);
  /* A new theme crossfades in, the way macOS and iOS change appearance, when motion is on and the browser has view transitions. The attribute changes inside the transition, so its new picture already has the new colors. */
  const changeTheme=next=>{if(next===theme)return;const go=()=>{applyTheme(next,document.documentElement,localStorage);setTheme(next);};if(typeof document.startViewTransition==='function'&&decorationMoves(document.documentElement.getAttribute('data-motion'),window.matchMedia?.('(prefers-reduced-motion: reduce)').matches))document.startViewTransition(go);else go();};
  const [shellDialog,setShellDialog]=useState(null);
  const [appInfo,setAppInfo]=useState(null);
  // Orqestra Dev or the customer app Orqestra (flavor-ui.mjs).
  const flavor=flavorOf(appInfo);
  // The customer app offers Review changes only when a run's changes have somewhere to land (a shared folder): the
  // team's files are already in the project and its preview, so without one the review is only "Blocked".
  const changeFolder=useChangeFolder(project.id,Boolean(flavor.commercial));
  const reviewable=!flavor.commercial||changeFolder;
  // "Codex only" belongs to Orqestra Dev: the customer app offers no Codex, so a plan there never waits for it.
  const codexOnlyOf=m=>!flavor.commercial&&Boolean(m?.codexOnly);
  // Where work that needs a terminal or a workspace runs (main/cloud): the project's choice, else the app's default.
  const [cloudDefaults,setCloudDefaults]=useState(null);
  useEffect(()=>{window.orqestra?.cloud?.defaults?.().then(d=>{if(d)setCloudDefaults(d);}).catch(()=>{});},[]);
  useEffect(()=>{if(flavor.commercial&&aiSettings.mode!=='automatic'){const next={...aiSettings,mode:'automatic'};setAISettings(next);saveAISettings(localStorage,next);}},[flavor.commercial,aiSettings]);
  const [launch,setLaunch]=useState(null);
  const [bootDone,setBootDone]=useState(false);
  // The start screen in index.html leaves once it has played; "Updated to vX" follows when the version went up.
  useEffect(()=>{let alive=true;dismissBoot().then(()=>{if(alive)setBootDone(true);});Promise.resolve(window.orqestra?.getAppInfo?.()).then(info=>{if(!alive)return;setAppInfo(info||null);setLaunch(readLaunch(localStorage,info?.appVersion));}).catch(()=>{if(alive)setLaunch({kind:'start',previous:null});});return()=>{alive=false;};},[]);
  const [profileName,setProfileName]=useState(()=>{try{return localStorage.getItem('orqestra-profile-name')||'My workspace';}catch{return 'My workspace';}});
  useEffect(()=>{try{localStorage.setItem('orqestra-profile-name',profileName);}catch{/* Kept for this session only. */}},[profileName]);
  // The profile picture is kept on this computer and, when signed in, also sent to your friends and teammates (a 128 px picture, only they can read it).
  const [avatar,setAvatar]=useState(()=>{try{const v=localStorage.getItem('orqestra-profile-avatar');return v&&v.startsWith('data:image/jpeg;base64,')?v:null;}catch{return null;}});
  useEffect(()=>{try{if(avatar)localStorage.setItem('orqestra-profile-avatar',avatar);else localStorage.removeItem('orqestra-profile-avatar');}catch{/* Kept for this session only. */}},[avatar]);
  const [page,setPage]=useState('project');
  // Going somewhere from the drawer (another chat or project, a new chat, Friends, Agents) closes it.
  useEffect(()=>{if(narrow)setNavOpen(false);},[narrow,activeId,project.chatId,page]);
  // Leaving AI accounts after a run card's "Sign in": check the tools again, so Retry can enable.
  const wasOnAccounts=useRef(false);
  useEffect(()=>{if(page!=='accounts'&&(accountsFocus||wasOnAccounts.current)){setAccountsFocus(null);void refreshProviders(true);}wasOnAccounts.current=page==='accounts';},[page]);
  // Teams: the main process sends the whole Teams view (sign-in, teams, links, presence) on every change.
  const [teamsView,setTeamsView]=useState(null);
  // Whether something the app depends on cannot be reached (teams-ui.mjs connectionNotice): offline, the Orqestra
  // server, or live updates reconnecting for a while. Shown above every page.
  const [online,setOnline]=useState(()=>typeof navigator==='undefined'||navigator.onLine!==false);
  const [liveSince,setLiveSince]=useState(null);
  const [noticeNow,setNoticeNow]=useState(()=>Date.now());
  useEffect(()=>{const on=()=>setOnline(true),off=()=>setOnline(false);window.addEventListener('online',on);window.addEventListener('offline',off);return()=>{window.removeEventListener('online',on);window.removeEventListener('offline',off);};},[]);
  const liveConnection=teamsView?.status==='signed_in'?teamsView.friendsPresence?.connection:null;
  useEffect(()=>{if(liveConnection==='reconnecting'||liveConnection==='unavailable'){setLiveSince(t=>t??Date.now());const id=setTimeout(()=>setNoticeNow(Date.now()),21000);return()=>clearTimeout(id);}setLiveSince(null);return undefined;},[liveConnection]);
  const connection=connectionNotice({online,view:teamsView,liveSince,now:Math.max(noticeNow,Date.now()),web:Boolean(appInfo?.web)});
  // The web app: a newer version deployed while this page is open (web-version.mjs). Not now hides it until the next load.
  const [webNewer,setWebNewer]=useState(false);
  useEffect(()=>{const web=window.__ORQESTRA_WEB__;if(!web?.version)return undefined;return watchVersion({current:web.version,fetchText:u=>fetch(u,{cache:'no-store'}).then(r=>r.ok?r.text():''),onNewer:()=>setWebNewer(true)});},[]);
  // An invite link (…/app/#join=<code>): the code is kept for this tab, the address is cleaned, and once signed in the person is asked to join.
  const [joinCode,setJoinCode]=useState(()=>{const storage=sessionStore();const c=takeJoinFromAddress(window,storage);return c===undefined?pendingJoin(storage):c;});
  const joinAsked=useRef(null);
  const joinRevision=useRef(0),joinBusy=useRef(false);
  const joinUser=useRef(null);joinUser.current=teamsView?.status==='signed_in'?teamsView.userId:null;
  useEffect(()=>{const arrived=()=>{const c=takeJoinFromAddress(window,sessionStore());if(c===undefined)return;const revision=++joinRevision.current;joinAsked.current=null;setJoinCode(c);if(c&&teamsView?.status==='signed_in'){joinAsked.current=c;setDialog({kind:'join-confirm',revision});}else if(!c)setDialog(d=>d?.kind==='join-confirm'?null:d);};
    arrived();window.addEventListener('hashchange',arrived);return()=>window.removeEventListener('hashchange',arrived);},[teamsView?.status]);
  // Account sync (main/sync): the same projects and chats on every device of the account. The window's projects
  // belong to one account (account-workspace.mjs); what other devices changed arrives numbered, and each report says
  // up to which number the reported projects include, so nothing that has not arrived here yet reads as deleted.
  const syncUserId=teamsView?.status==='signed_in'&&teamsView.userId?teamsView.userId:null;
  const sync=useRef({user:null,gen:0,appliedGen:0,timer:null});
  const applyRemote=(gen,items)=>{if(!Array.isArray(items))return;setProjects(ps=>{const next=items.length?ensureGeneral(applyItems(ps,items).map(p=>ps.includes(p)?p:migrateProject(p))):ps;sync.current.gen=Math.max(sync.current.gen,Number(gen)||0);return next===ps?[...ps]:next;});};
  useEffect(()=>{const api=window.orqestra?.sync;if(!api||tabElsewhere)return;sync.current.user=null;
    if(!syncUserId){void Promise.resolve(api.attach(null)).catch(()=>{});return;}
    let bound;try{bound=bindWorkspace(localStorage,syncUserId);}catch{return;}
    if(bound==='swap'){saveBlocked=true;window.location.reload();return;}
    let alive=true;const off=api.onRemote?.(m=>{if(alive&&m)applyRemote(m.gen,m.items);});
    Promise.resolve(api.attach(syncUserId)).then(r=>{if(!alive||!r)return;sync.current.user=syncUserId;applyRemote(r.gen,r.items||[]);}).catch(()=>{});
    return()=>{alive=false;sync.current.user=null;if(typeof off==='function')off();};
  },[syncUserId]);
  const avatarSent=useRef(undefined);
  // Send my picture to the server when I change it, and once after signing in if the server has none.
  // Only a change made on this computer is sent, so two computers never overwrite each other in turn.
  useEffect(()=>{const api=window.orqestra?.teams;if(teamsView?.status!=='signed_in'||!api?.setAvatar)return;const mine=teamsView.avatars?.[teamsView.userId]||null;const now=avatar||null;
    if(avatarSent.current===undefined){avatarSent.current=now;if(now&&!mine)api.setAvatar(now).then(v=>v?.status&&setTeamsView(v)).catch(e=>{avatarSent.current=undefined;setToast(String(e?.message||e).replace(/^Error invoking remote method '[^']+': (Error: )?/,''));});return;}
    if(now===avatarSent.current)return;avatarSent.current=now;api.setAvatar(now).then(v=>v?.status&&setTeamsView(v)).catch(e=>{avatarSent.current=undefined;const why=String(e?.message||e).replace(/^Error invoking remote method '[^']+': (Error: )?/,'');setToast(/profile pictures/.test(why)?why:'Your picture could not be shared with your friends yet. It stays on this computer.');});
  },[avatar,teamsView?.status]);
  const [bridgeOpen,setBridgeOpen]=useState(false);
  // The shared project's checklist drawer (ChecklistPanel.jsx); one drawer at a time with the Team Bridge.
  const [checklistOpen,setChecklistOpen]=useState(false);
  const [libraryOpen,setLibraryOpen]=useState(false);
  // Friends' status: input in this window (only here, never the rest of the computer) counts as activity.
  useEffect(()=>{const teams=window.orqestra?.teams;if(!teams?.activity)return undefined;let last=0;const seen=()=>{const now=Date.now();if(now-last<20_000)return;last=now;void teams.activity().catch(()=>{});};const events=['pointerdown','keydown','wheel','focus'];events.forEach(e=>window.addEventListener(e,seen,{passive:true}));return()=>events.forEach(e=>window.removeEventListener(e,seen));},[]);
const [searchOpen,setSearchOpen]=useState(false);const [friendFocus,setFriendFocus]=useState(null);
  // When each shared project's team chat was last looked at (per person, on this computer): new messages are counted from then.
  const [chatSeen,setChatSeen]=useState(()=>{try{return JSON.parse(localStorage.getItem('orqestra-chat-seen')||'{}')||{};}catch{return {};}});
  function markChatSeen(projectId){setChatSeen(s=>{const next={...s,[projectId]:Date.now()};try{localStorage.setItem('orqestra-chat-seen',JSON.stringify(next));}catch{/* kept for this session */}return next;});}
  // Links are kept per device, projects travel with the account: a project linked here names its shared project, and
  // on the account's other devices a project without a repository is linked from that by itself (teams-ui.mjs).
  const connectTried=useRef(new Set());
  useEffect(()=>{
    if(!syncUserId||saveBlocked)return;
    const add=new Map(sharedIdsToRecord(projects,teamsView).map(a=>[a.localProjectId,a.sharedProjectId]));
    if(add.size)setProjects(ps=>ps.map(p=>add.has(p.id)&&!p.sharedProjectId?{...p,sharedProjectId:add.get(p.id)}:p));
    const api=window.orqestra?.teams;
    if(typeof api?.linkWithoutCheckout!=='function')return;
    let pending;
    try{pending=sharedProjectsToConnect(projects,teamsView,localStorage);}catch{return;} // Keep Connect manual if storage is blocked.
    for(const c of pending){
      const key=JSON.stringify([syncUserId,c.sharedProjectId,c.localProjectId]);
      if(connectTried.current.has(key))continue;
      connectTried.current.add(key);
      // The service publishes the new view through teams.subscribe. A late reply must not replace another account's view.
      api.linkWithoutCheckout(c.sharedProjectId,c.localProjectId).catch(()=>{/* Connect remains available */});
    }
  },[projects,teamsView,syncUserId]);
  const linkedTeamBase=linkedTeamProject(teamsView,project.id);const linkedTeam=linkedTeamBase?{...linkedTeamBase,saved:project.teamPos||{}}:null;
  // What the project is: this computer's own answer, else the one shared with everyone in it.
  const configOf=pid=>storedRef.current.find(p=>p.id===pid)?.config??linkedTeamProject(teamsView,pid)?.project.config;
  const about=pid=>contextLine(configOf(pid));
  // The chat header's tabs (Files, Checklist). On a phone the header shows only for them: Export chat is in the title row there,
  // and the Manager label alone took a row of a small screen.
  const chatTabs=(!general&&Boolean(window.orqestra?.library))||Boolean(linkedTeam);
  // The 0rqestra account (the same account Teams uses). Until the saved session has been read the
  // window shows a short loading state, so a returning user never sees the welcome screen flash.
  const [teamsLoaded,setTeamsLoaded]=useState(false);
  const [accountChoice,setAccountChoice]=useState(()=>{try{return localStorage.getItem(ACCOUNT_CHOICE_KEY);}catch{return null;}});
  const [gateOpen,setGateOpen]=useState(false);
  // First-time setup, after the account: "Run and preview apps" (Docker), once; "Later" changes nothing else. Only in
  // Orqestra Dev: the customer app goes straight to the chat, and the preview asks for Docker when an app needs it.
  const [dockerStep,setDockerStep]=useState(()=>showDockerStep(localStorage,Boolean(window.orqestra?.docker)));
  const [dismissedEnd,setDismissedEnd]=useState(false);
  useEffect(()=>{const api=window.orqestra?.teams;if(!api){setTeamsLoaded(true);return undefined;}api.subscribe(m=>{if(m?.view?.status)setTeamsView(m.view);});const fallback=setTimeout(()=>setTeamsLoaded(true),4000);(async()=>{try{setTeamsView(await api.status(false));setTeamsLoaded(true);setTeamsView(await api.status(true));}catch{setTeamsLoaded(true);/* Teams shows the problem on its page. */}})();
    // Back online: check the session again (a refresh, or the server ending it) and reload Teams.
    const online=()=>{api.status(true).then(v=>v?.status&&setTeamsView(v)).catch(()=>{});};window.addEventListener('online',online);
    return()=>{clearTimeout(fallback);window.removeEventListener('online',online);};},[]);
  useEffect(()=>{if(teamsView?.status==='signed_in'){setGateOpen(false);setDismissedEnd(false);}},[teamsView?.status]);
  const gate=gateOpen&&teamsView?.status!=='signed_in'?'welcome':gateState({loaded:teamsLoaded,view:teamsView,choice:accountChoice,dismissedEnd,requireAccount:flavor.commercial});
  useEffect(()=>{if(gate!=='app')return;const draft=takeDraft(sessionStore());if(draft){setInput(v=>v.trim()?v:draft);focusComposer();}},[gate]);
  function continueLocal(){try{localStorage.setItem(ACCOUNT_CHOICE_KEY,'local');}catch{/* the choice lasts this session */}setAccountChoice('local');setGateOpen(false);if(teamsView?.status==='code_sent')window.orqestra?.teams?.cancelCode().then(v=>v?.status&&setTeamsView(v)).catch(()=>{});}
  // Signing out clears the account and Teams; local projects and settings stay.
  async function signOutAccount(){try{const v=await window.orqestra.teams.signOut();setTeamsView(v);}catch{/* signed out locally anyway */}try{localStorage.removeItem(ACCOUNT_CHOICE_KEY);}catch{/* ignore */}setAccountChoice(null);
    // In a browser the account's projects are put aside at sign-out, so the next person here starts empty.
    if(window.__ORQESTRA_WEB__){let reload=false;try{reload=setAside(localStorage);}catch{/* kept */}if(reload){saveBlocked=true;window.location.reload();return;}}setToast('Signed out. Your local projects are still here.');}
  // Real chat (main/chat-ipc.ts): which tools are ready, which one answers, and the replies being written.
  const [chatProviders,setChatProviders]=useState([]);
  // The latest statuses for callbacks set up once (the Planner's request after a reply).
  const providersRef=useRef([]);providersRef.current=chatProviders;
  const [providersLoading,setProvidersLoading]=useState(false);
  // False until the first check of the AIs has finished: until then the window does not know whether any is ready.
  const [providersLoaded,setProvidersLoaded]=useState(false);
  // The products the team built in a project's folder (main/preview/products.ts). Only the main process reads the folder.
  // The preview reloads when a product's files changed: after the team wrote files, or when the window gets focus again.
  const productStamps=useRef({});
  function refreshProducts(projectId,changed){const team=window.orqestra?.team;if(!team?.products)return;team.products(projectId).then(info=>{if(!info||!Array.isArray(info.products))return;const stamp=info.products.map(p=>`${p.id}:${p.updatedAt}`).join('|');const before=productStamps.current[projectId];productStamps.current[projectId]=stamp;setProductsByProject(all=>({...all,[projectId]:{host:info.host,products:info.products}}));const fresh=changed?productToOpen(before,info.products):null;if(fresh&&autoPreviewSlot.current===projectId&&!autoPreviewed.current.has(projectId)){autoPreviewed.current.add(projectId);openProduct(fresh);}if(changed||(before!==undefined&&before!==stamp)){for(const p of info.products)if(p.kind==='app')team.appSync?.({projectId,productId:p.id}).catch(()=>{});setPreviewVersion(v=>v+1);setPreviewProblems(all=>({...all,[projectId]:[]}));}}).catch(()=>{});}
  async function refreshProviders(refresh){if(!window.orqestra?.chat)return;setProvidersLoading(true);try{const list=await window.orqestra.chat.providers(refresh===true);setChatProviders(Array.isArray(list)?list:[]);}catch{/* AI accounts shows the problem on the next check. */}finally{setProvidersLoading(false);setProvidersLoaded(true);}}
  useEffect(()=>{void refreshProviders(false);},[]);
  const aiNote=flavor.commercial?(providersLoaded?notReady(chatProviders,true).note:AI_STARTING):null;
  // A shared app node or the hosting of a shared project changed (a member added or removed one, deployed, or the worker reported a new state): read the products again.
  useEffect(()=>{const off=window.orqestra?.hosting?.onChanged?.(()=>refreshProducts(activeId));return ()=>off?.();},[activeId]);
  // Re-read local availability when a provider's announced window expires.
  useEffect(()=>{
    const resets=chatProviders.flatMap(s=>[s.exhausted,...(s.models||[]).map(m=>m.exhausted)])
      .map(limit=>limit?.reset*1000).filter(Number.isFinite);
    if(!resets.length)return;
    const timer=setTimeout(()=>void refreshProviders(false),Math.max(1000,Math.min(...resets)-Date.now()+100));
    return ()=>clearTimeout(timer);
  },[chatProviders]);
  // Settings → AI: Orqestra AI's main process enforces the models switched off (in Orqestra); the window keeps the list
  // and sends it at start and after each change, then reads the AIs again so the chat, the team and the tree follow.
  const offModelsKey=JSON.stringify(aiSettings.offModels||[]);
  useEffect(()=>{const set=window.orqestra?.capabilities?.orqestraAI?.setOffModels;if(!set)return;void Promise.resolve(set(aiSettings.offModels||[])).then(()=>refreshProviders(false)).catch(()=>{});},[offModelsKey]);
  useEffect(()=>{const set=window.orqestra?.capabilities?.orqestraAI?.setDataPolicy;if(!set)return;void Promise.resolve(set(aiSettings.noRetention?'no_retention':null)).then(()=>refreshProviders(false)).catch(()=>{});},[aiSettings.noRetention]);
  // Signing in or out changes which AIs are ready (Orqestra AI needs the account): check again at once, so the models
  // and the chat are there without reloading the window.
  const accountKey=teamsView?.status==='signed_in'?`in:${teamsView.userId||''}`:teamsView?.status||null;
  const lastAccountKey=useRef(undefined);
  useEffect(()=>{if(lastAccountKey.current!==undefined&&lastAccountKey.current!==accountKey)void refreshProviders(true);lastAccountKey.current=accountKey;},[accountKey]);
  // Agents made while the app runs (Create the team, Set up the team) get their key at once, not only at the next start:
  // Computer access and skills are given per key.
  // Universal Workspace: every project has a workspace configuration in the main process, made the first
  // time from the folders and checkout it already had (main/workspace). Nothing changes for the project.
  const projectIdsKey=projects.map(p=>p.id).join(',');
  useEffect(()=>{window.orqestra?.workspace?.ensure?.(projectIdsKey?projectIdsKey.split(','):[]).catch(()=>{});},[projectIdsKey]);
  useEffect(()=>{if(projects.some(p=>(p.graph?.nodes||[]).some(n=>!n.agentKey)))setProjects(ps=>ps.map(p=>(p.graph?.nodes||[]).some(n=>!n.agentKey)?{...p,graph:{...p.graph,nodes:p.graph.nodes.map(n=>withAgentKey(n,p.id))}}:p));},[projects]);
  const [chatTarget,setChatTarget]=useState(()=>readTarget(localStorage));
  // The Manager's tool, model and effort are the Manager node's own settings, so the box under the chat
  // and the agent editor always agree. Older projects fall back to the last choice made in the box.
  const managerNode=graph.nodes.find(n=>n.role==='Manager');
  // Models turned off in this project (general chats: the general project's), and a saved agent chosen in "Who answers"
  // (kept with the chat like the model choice). A model that is off answers as its AI's Auto (chat-agents.mjs).
  const modelsOff=project.modelsOff||{};
  const agentChoice=chatAgentChoice(project.chatAgent,profiles,chatProviders,modelsOff);
  const chosenTarget=agentChoice?agentChoice.target:(agentTarget(managerNode)||chatTarget);
  const target={...effectiveTarget(chosenTarget&&chosenTarget.provider&&chosenTarget.provider!=='auto'?{...chosenTarget,model:modelOrAuto(modelsOff,chosenTarget.provider,chosenTarget.model)}:chosenTarget,chatProviders),...(agentChoice&&!agentChoice.note&&chosenTarget.agentKey?{agentKey:chosenTarget.agentKey,agentName:chosenTarget.agentName,...(chosenTarget.warning?{agentWarning:chosenTarget.warning}:{})}:{})};
  // Phase 3: while the team works, the main process gets the team as it is now, so a queued task is checked against
  // it before it starts (a permission taken away while it waited counts).
  const teamNowKey=general?'':JSON.stringify(teamAgents(graph,chatProviders));
  useEffect(()=>{if(general||!isRunning(project))return;window.orqestra?.team?.agents?.({projectId:project.id,agents:JSON.parse(teamNowKey),modelsOff}).catch(()=>{});},[teamNowKey]);
  const modelsOffFor=pid=>projects.find(p=>p.id===pid)?.modelsOff||{};
  function changeTarget(next){
    // A saved agent: kept with this chat (the Manager's own setting is left as it is).
    if(next.agentKey){patchProject({chatAgent:{key:next.agentKey,name:next.agentName,tool:next.agentTool||next.provider}});return;}
    if(project.chatAgent)patchProject({chatAgent:null});
    setChatTarget(next);saveTarget(localStorage,next);
    if(!managerNode)return;
    const status=chatProviders.find(t=>t.provider===next.provider);
    const nextGraph={...graph,nodes:graph.nodes.map(n=>n.id===managerNode.id?{...n,...nodeFieldsFor(next,status,'Manager')}:n)};
    saveProfileEdits(graph,nextGraph);
    patchProject({graph:nextGraph,chatAgent:null});
  }
  // A model switched on or off in this project. Turning off an AI's last model asks first; a chat set to the model that
  // was turned off moves to that AI's Auto and says so.
  async function toggleModel(provider,modelId,on){
    const status=chatProviders.find(s=>s.provider===provider);
    const {next,ask}=modelSwitch(modelsOff,provider,status?.models||[],modelId,on,chatProviders);
    if(ask&&!await askConfirm(ask,{confirm:'Turn it off',danger:true}))return;
    patchProject({modelsOff:next});
    if(!project.chatAgent){const moved=targetAfterSwitch(chosenTarget,next,chatProviders);if(moved.note){changeTarget(moved.target);setToast(moved.note);}}
  }
  // Saved agents: keep the window's list in step with the main process.
  const errText=e=>String(e?.message||e).replace(/^Error invoking remote method '[^']+': (Error: )?/,'');
  function keepProfile(saved){setProfiles(list=>list.some(p=>p.id===saved.id)?list.map(p=>p.id===saved.id?saved:p):[...list,saved]);}
  // A tool change on a node that follows a saved agent is saved on the profile (it reaches every project).
  function saveProfileEdits(before,after){const api=window.orqestra?.capabilities?.profiles;if(!api)return;for(const p of profileEdits(before,after,profiles))api.save(p).then(keepProfile).catch(e=>setToast(errText(e)));}
  // "Save to Agents" on a project agent: a profile with the same key, so its skills and identity stay.
  async function saveToAgents(node){
    const api=window.orqestra?.capabilities?.profiles;if(!api){setToast('Saved agents work in the installed app.');return;}
    if(!node?.agentKey)return;
    try{const saved=await api.save(profileFromNode(node));keepProfile(saved);setProjects(ps=>linkProfile(ps,saved));const n=new Set(placements(linkProfile(storedProjects,saved),saved.id).map(u=>u.projectId)).size;setDialog(null);setToast(`${saved.name} is saved to Agents${n>1?` and follows that profile in all ${n} projects that have it`:''}. Its skills came along.`);}
    catch(e){setToast(errText(e));}
  }
  // AI accounts: choose a connected tool for the Manager or for one agent, with the tool's default model.
  function defaultModel(status){const m=(status?.models||[]).find(x=>x.isDefault)||(status?.models||[])[0];return m?m.id:null;}
  // One step: every agent without a tool gets a connected tool (reviewers on another tool when there is one).
  // Both tools connected but the whole team on one: move each role to the tool that suits it (undo restores).
  function mixTools(){const {graph:next,changed}=mixTeam(graph,chatProviders);if(!changed.length){setToast('The team already uses both tools.');return;}if(runningTeam){setToast('Stop the team run before changing the team.');return;}setHistory(h=>[...h.slice(-29),clone(graph)]);saveProfileEdits(graph,next);patchProject({graph:next});setToast(`${changed.map(c=>`${c.name} → ${c.tool}`).join(', ')}. Claude and ChatGPT now work together.`);}
  // A project with only its Manager: one click gives it a starting team on the connected tools, arranged.
  function createTeam(){const {graph:next,changed}=starterTeam(graph,chatProviders);if(!changed.length){setToast(connectFirst(flavor.commercial));return;}const at=arrangeTree(next);setHistory(h=>[...h.slice(-29),clone(graph)]);patchProject({graph:{...next,nodes:next.nodes.map(n=>at[n.id]?{...n,...at[n.id]}:n)}});setFitKey(k=>k+1);setToast('Your team is ready: a Planner, two Builders and a reviewer. Ask the Manager to build something and watch them work in the team tree.');}
  // Every project gets its team on its own: a Planner, two Builders and a reviewer, each on a connected
  // tool, as soon as a tool is connected. A project that already has agents is left as it is; agents
  // without a tool get one. Nothing to click.
  useEffect(()=>{
    if(general||project.teamBuilt)return;
    // A new project starts with its Manager only: the Manager picks the team for each task in its plan (teamForPlan).
    if(onlyManager(graph))return;
    if(teamNeedsSetup(graph,chatProviders)){
      const {graph:next,changed}=autoTeam(graph,chatProviders);
      // No connected tool yet: try again when one is connected.
      if(changed.length){saveProfileEdits(graph,next);patchProject({graph:next,teamBuilt:true});}
      return;
    }
    patchProject({teamBuilt:true});
  },[project.id,general,project.teamBuilt,chatProviders]);
  function setupTeam(){const {graph:next,changed}=autoTeam(graph,chatProviders);if(!changed.length){setToast(flavor.commercial?'Every agent already has an AI.':'Every agent already runs on Claude Code, Codex, Gemini, Copilot or Kimi.');return;}saveProfileEdits(graph,next);patchProject({graph:next});setToast(`Team set up: ${changed.map(c=>`${c.name} → ${c.tool}`).join(', ')}. You can change any agent in the tree.`);}
  const canSetUpTeam=readyProviders(chatProviders).length>0&&graph.nodes.some(n=>!isRealAgent(n));
  function useToolForManager(provider){const status=chatProviders.find(t=>t.provider===provider);if(!status)return;changeTarget({provider,model:defaultModel(status),effort:null});setToast(`Your Manager now answers with ${status.name}.`);}
  function useToolForAgent(nodeId,provider){const status=chatProviders.find(t=>t.provider===provider);const node=graph.nodes.find(n=>n.id===nodeId);if(!status||!node)return;const nextGraph={...graph,nodes:graph.nodes.map(n=>n.id===nodeId?{...n,...nodeFieldsFor({provider,model:defaultModel(status),effort:null},status)}:n)};saveProfileEdits(graph,nextGraph);patchProject({graph:nextGraph});setToast(`${node.name} now runs on ${status.name}.`);}
  // "Try this agent": one short real request with this tool, model and effort. It never touches the chat.
  // Claude Code reports the 5-hour and weekly usage only while it answers, so "Check now" sends one tiny message.
  function checkClaudeUsage(done){
    const status=chatProviders.find(t=>t.provider==='claude');const model=status?.models?.find(m=>/haiku/i.test(m.id))?.id||'haiku';
    const handle=testAgent({provider:'claude',model,effort:null},event=>{if(isTerminal(event)){void refreshProviders(false).finally(done);}});
    if(!handle)done();
  }
  function testAgent(spec,onEvent){
    const chat=window.orqestra?.chat;if(!chat)return null;
    const requestId=id();const projectId=`test-${requestId}`;
    replies.current.set(requestId,{projectId,onEvent});
    chat.send({requestId,projectId,provider:spec.provider,model:spec.model,effort:spec.effort,history:[],text:TEST_PROMPT}).catch(error=>{replies.current.delete(requestId);onEvent({type:'failed',reason:'provider_error',message:String(error?.message||error).replace(/^Error invoking remote method '[^']+': (Error: )?/,''),text:''});});
    return {requestId,stop:()=>{chat.stop(requestId);}};
  }
  const replies=useRef(new Map());
  const [replying,setReplying]=useState({});
  // A reply that finishes while you look elsewhere leaves a blue dot on its chat in the sidebar.
  const [unread,setUnread]=useState({});const viewing=useRef({page:'project',projectId:null});
  const unreadChats=Object.keys(unread).length;
  useEffect(()=>{document.title=windowTitle(flavor.name,unreadChats);},[flavor.name,unreadChats]);
  function endReply(requestId,projectId){replies.current.delete(requestId);setReplying(x=>{const n={...x};delete n[projectId];return n;});const p=projectsRef.current.find(x=>x.id===projectId);const v=viewing.current;if(p&&!(v.page==='project'&&v.projectId===projectId))setUnread(u=>({...u,[`${projectId}:${p.chatId}`]:true}));}
  function updateReply(projectId,messageId,event){setProjects(ps=>ps.map(p=>{if(p.id!==projectId)return p;const messages=p.messages.map(m=>m.id===messageId?applyChatEvent(m,event):m);const done=event.type==='completed'?messages.find(m=>m.id===messageId):null;const next=done?.route?.lead?withLead({...p,messages},{type:'route',route:done.route},Date.now()):{...p,messages};return done?withAutoChatName(next):next;}));}
  // The words of a reply are shown together once a frame (stream-batch.mjs), so a long chat is not drawn again for each piece.
  useEffect(()=>{const chat=window.orqestra?.chat;if(!chat)return;const words=deltaBatcher((requestId,event)=>{const r=replies.current.get(requestId);if(r)updateReply(r.projectId,r.messageId,event);});chat.subscribe(message=>{const r=replies.current.get(message?.requestId);if(!r)return;if(r.onEvent){r.onEvent(message.event);if(isTerminal(message.event)){replies.current.delete(message.requestId);void refreshProviders(false);}return;}words.push(message.requestId,message.event);if(isTerminal(message.event)){endReply(message.requestId,r.projectId);void refreshProviders(false);if(message.event.type==='completed'){const remembered=parseRemember(message.event.text);if(remembered.facts.length)setProjects(ps=>ps.map(p=>p.id===r.projectId?{...p,memory:addMemory(p.memory,remembered.facts)}:p));const brief=parsePlanRequest(remembered.text).brief;if(brief)requestPlan(r.projectId,r.messageId,brief);}}});},[]);
  // AI accounts reads the tools itself and hands the result back (onProvidersChanged).
  function createLinkedProject(name,sharedProjectId){const shared=typeof sharedProjectId==='string'?sharedProjectId:null;const existing=shared&&projects.find(p=>p.sharedProjectId===shared);if(existing)return existing.id;const next={...makeProject(String(name).slice(0,50)||'Shared project'),...(shared?{sharedProjectId:shared}:{})};setProjects(ps=>[...ps,next]);return next.id;}
  // Friends: opens a shared project on this computer. Main clones its repository into the folder for
  // repositories (or reuses the copy already there) and links it under one local project id, so opening
  // again, a retry or a restart never makes a second project or clone. The tree comes from the server.
  const storedRef=useRef(storedProjects);storedRef.current=storedProjects;
  // Each member's own tree. This project's tree here is my tree: it is saved to the server as mine, with the
  // version it was based on; my teammates' trees are drawn beside it read-only (TeamOverlay). The version and
  // tree last agreed with the server are kept across restarts, so an edit made just before quitting is still
  // sent (or merged with a change I made on another computer) instead of being replaced.
  const treeSync=useRef(null);if(treeSync.current===null){treeSync.current={};try{const v=JSON.parse(localStorage.getItem(MEMBER_SYNC_KEY)||'{}');for(const [k,x] of Object.entries(v||{}))if(x&&Number.isInteger(x.version)&&(typeof x.base==='string'||x.base===null))treeSync.current[k]={version:x.version,base:x.base,saving:false,failed:null};}catch{/* start fresh */}}
  const keepTreeSync=()=>{try{localStorage.setItem(MEMBER_SYNC_KEY,JSON.stringify(Object.fromEntries(Object.entries(treeSync.current).filter(([,s])=>s.version!==null).map(([k,s])=>[k,{version:s.version,base:s.base}]))));}catch{/* kept for this session */}};
  // Projects whose tree on this computer came from the one shared tree of before (the old sync record). Whose
  // tree that was is not known, so it is not saved as mine until I choose (legacyChoice below).
  const legacyLocal=useRef(null);if(legacyLocal.current===null){try{legacyLocal.current=new Set(Object.keys(JSON.parse(localStorage.getItem(LEGACY_TREE_SYNC_KEY)||'{}')||{}));}catch{legacyLocal.current=new Set();}}
  const [legacyPending,setLegacyPending]=useState([]);
  const [showLegacy,setShowLegacy]=useState({});
  // The tree shows the AIs (Manager → each AI → its role boxes, with arms while they work) or the roles as placed.
  const [treeView,setTreeView]=useState(()=>{try{return localStorage.getItem(TREE_VIEW_KEY)==='roles'?'roles':'ai';}catch{return 'ai';}});
  function pickTreeView(view){setTreeView(view);try{localStorage.setItem(TREE_VIEW_KEY,view);}catch{}}
  // The project panel's view: the orchestra (Orqestra in the middle, the models around it, as a circle or rows) is the
  // natural view of the AIs working together; the classic tree is for building your own team of agents.
  // The row is the only project overview. The legacy canvas is kept internally for configuration compatibility.
  const panelView='row';
  const [treeTick,setTreeTick]=useState(0);
  function settleLegacy(spId){legacyLocal.current.delete(spId);try{const v=JSON.parse(localStorage.getItem(LEGACY_TREE_SYNC_KEY)||'{}')||{};delete v[spId];if(Object.keys(v).length)localStorage.setItem(LEGACY_TREE_SYNC_KEY,JSON.stringify(v));else localStorage.removeItem(LEGACY_TREE_SYNC_KEY);}catch{/* kept for this session */}setLegacyPending(l=>l.filter(x=>x!==spId));}
  // "Keep it as mine": the tree as it is here becomes my tree. "Start with my Manager": only my Manager.
  function legacyChoice(spId,localId,keep){const s=treeSync.current[spId];if(s)s.base=null;
    if(!keep)setProjects(ps=>ps.map(p=>{if(p.id!==localId)return p;const m=(p.graph.nodes||[]).find(n=>n.role==='Manager')||withAgentKey(initialGraph().nodes[0],localId);return {...p,graph:{...p.graph,nodes:[m],edges:[]}};}));
    settleLegacy(spId);setTreeTick(t=>t+1);setToast(keep?'This tree is saved as yours. The earlier shared tree stays available as a read-only reference.':'You start with your own Manager. The earlier shared tree stays available as a read-only reference.');}
  // A shared project on this computer gets its local project with this person's own Manager and agent tree
  // (their saved member tree, else a new Manager). An existing local project is kept as it is.
  function adoptShared(view,spId,name,localProjectId){if(storedRef.current.some(p=>p.id===localProjectId))return;const mine=view?.trees?.[spId]?.members?.[view?.userId];const base=initialGraph();const graph=mine?.graph?applyTree(base,mine.graph):base;
    setProjects(ps=>ps.some(p=>p.id===localProjectId)?ps:[...ps,{...makeProject(String(name||'Shared project').slice(0,50)),id:localProjectId,sharedProjectId:spId,graph:{...graph,nodes:graph.nodes.map(n=>withAgentKey(n,localProjectId))}}]);
    if(mine?.graph){treeSync.current[spId]={version:mine.version,base:treeKey(mine.graph),saving:false,failed:null};keepTreeSync();}}
  // Accept & Join Project (main/teams/project-join.ts): once a join is ready, the project is added and opened
  // here, then the join is finished. Nothing is added for a join that failed or still waits for a sign-in.
  const openedJoins=useRef(new Set());
  useEffect(()=>{const api=window.orqestra?.teams;if(!api?.finishJoin)return;
    for(const j of joinsToOpen(teamsView,openedJoins.current)){openedJoins.current.add(j.inviteId);adoptShared(teamsView,j.sharedProjectId,j.projectName,j.localProjectId);switchProject(j.localProjectId);setView('split');setToast(j.message||`You joined ${j.projectName}.`);
      api.finishJoin(j.inviteId).then(v=>{if(v?.status)setTeamsView(v);}).catch(()=>{});}},[teamsView]);
  // Joins with an invite code (the same call as an email code), then opens the project that appeared in the account's teams.
  async function redeemJoin(code){const api=window.orqestra?.teams;if(typeof api?.acceptInvite!=='function')throw new Error('Joining with a link needs the installed app or the web app.');
    if(joinBusy.current)throw new Error('The previous invite is still being joined. Try again in a moment.');
    joinBusy.current=true;const revision=joinRevision.current,user=joinUser.current;const current=()=>revision===joinRevision.current&&user===joinUser.current;
    try{const v=await api.acceptInvite(code);if(user!==joinUser.current)return;if(v?.status)setTeamsView(v);
      await connectJoinedProject(v,{projects:()=>storedRef.current,web:Boolean(appInfo?.web),link:(sp,lid)=>api.linkWithoutCheckout(sp,lid),adopt:adoptShared,current,
        open:(lid,name,linked)=>{if(linked?.status)setTeamsView(linked);switchProject(lid);setView('split');setToast(`You joined ${name}.`);}});
      if(current()){forgetJoin(sessionStore());setJoinCode(null);setDialog(d=>['join-confirm','join-link'].includes(d?.kind)?null:d);}
    }finally{joinBusy.current=false;}}
  function leaveJoin(){++joinRevision.current;forgetJoin(sessionStore());setJoinCode(null);setDialog(d=>['join-confirm','join-link'].includes(d?.kind)?null:d);}
  useEffect(()=>{if(!joinCode||teamsView?.status!=='signed_in'||joinAsked.current===joinCode)return;joinAsked.current=joinCode;setDialog({kind:'join-confirm',revision:joinRevision.current});},[joinCode,teamsView?.status]);
  function publishedTree(graph) {
    const ready = new Set(readyProviders(chatProviders).map(({ provider }) => provider));
    return sharedTree({ ...graph, nodes: (graph?.nodes ?? []).map((node) => ({
      ...node, capabilities: [...new Set([...roleCapabilities(node.role), ...(node.capabilities ?? [])])],
      ...(chatProviders.length ? { available: Boolean(node.agent?.tool && ready.has(node.agent.tool)) } : {}),
    })) });
  }
  async function pushTree(spId,localId){const api=window.orqestra?.teams;const s=treeSync.current[spId];if(!api?.saveTree||!s||s.saving)return;s.saving=true;
    try{let next=publishedTree(storedRef.current.find(p=>p.id===localId)?.graph);
      for(let i=0;i<3;i++){const r=await api.saveTree(spId,next,s.version||0);
        if(r.outcome==='saved'){s.version=r.version;s.base=treeKey(next);s.failed=null;break;}
        // My own tree changed on another computer meanwhile: merge both, by node.
        const theirs=r.graph||{nodes:[],edges:[]};const merged=mergeTrees(s.base?JSON.parse(s.base):{nodes:[],edges:[]},next,theirs);
        s.version=r.version;s.base=treeKey(theirs);next=merged;setProjects(ps=>ps.map(p=>p.id===localId?{...p,graph:applyTree(p.graph,merged)}:p));}}
    catch(error){s.failed=treeKey(publishedTree(storedRef.current.find(p=>p.id===localId)?.graph));setToast(`Your tree was not saved: ${errorText(error)}`);}
    finally{s.saving=false;keepTreeSync();setTreeTick(t=>t+1);}}
  const treeTimers=useRef({});
  useEffect(()=>{const api=window.orqestra?.teams;if(!api?.saveTree||teamsView?.status!=='signed_in')return;const me=teamsView.userId;const pending=[];
    for(const team of teamsView.teams||[])for(const sp of team.projects||[]){
      if(sp.link?.state!=='linked')continue;const local=storedProjects.find(p=>p.id===sp.link.localProjectId);const remote=teamsView.trees?.[sp.id];
      if(!local||!remote||remote.needsUpdate||remote.at==null)continue;
      const mine=remote.members?.[me]||{graph:null,version:0};
      const s=treeSync.current[sp.id]||(treeSync.current[sp.id]={version:null,base:null,saving:false,failed:null});if(s.saving)continue;
      const mineKey=treeKey(publishedTree(local.graph));const viewer=(team.members||[]).find(m=>m.isYou)?.role==='viewer';
      if(mine.version>0&&mine.version!==s.version){const remoteKey=treeKey(mine.graph);
        if(s.base===null||s.base===mineKey||viewer){if(mineKey!==remoteKey)setProjects(ps=>ps.map(p=>p.id===local.id?{...p,graph:applyTree(p.graph,mine.graph)}:p));s.version=mine.version;s.base=remoteKey;continue;}
        const merged=mergeTrees(JSON.parse(s.base),publishedTree(local.graph),mine.graph);s.version=mine.version;s.base=remoteKey;setProjects(ps=>ps.map(p=>p.id===local.id?{...p,graph:applyTree(p.graph,merged)}:p));}
      else if(mine.version===0&&(s.version===null||s.version>0)){
        // No tree of mine on the server yet. The tree here becomes mine, unless it came from the earlier shared
        // tree: then whose it is is not known, and nothing is saved until I choose.
        s.version=0;s.base=legacyLocal.current.has(sp.id)?mineKey:null;}
      if(legacyLocal.current.has(sp.id)&&mine.version===0){pending.push(sp.id);continue;}
      if(viewer||s.base===mineKey||s.failed===mineKey)continue;
      clearTimeout(treeTimers.current[sp.id]);treeTimers.current[sp.id]=setTimeout(()=>void pushTree(sp.id,local.id),700);}
    // A project whose tree of mine is on the server already needs no choice.
    for(const id of [...legacyLocal.current])if(Object.values(teamsView.trees||{}).length&&teamsView.trees?.[id]?.members?.[me]?.version>0)settleLegacy(id);
    setLegacyPending(l=>(l.length===pending.length&&l.every((x,i)=>x===pending[i])?l:pending));
    keepTreeSync();
  },[teamsView,storedProjects,treeTick,chatProviders]);
  // Once, after Demo mode was removed: say so, and where to choose a real tool.
  useEffect(()=>{if(demoWasRemoved){demoWasRemoved=false;setToast('Demo mode was removed. Your projects and chats are kept; choose Claude Code, Codex, Gemini, Copilot or Kimi in AI accounts for your Manager and agents.');}},[]);
  const [saved,setSaved]=useState(true);
  // Teams phase 4: the catch-up in each linked project's chat. A project is checked once per
  // account and session, and again whenever its connection comes back after a failed check.
  // Revisions are marked seen only after the message is in the chat and saved on this computer.
  const catchUp=useRef({checked:new Set(),inflight:new Set(),wasLive:{},pending:new Map(),marking:new Set()});
  const teammateCache=useRef({});
  const projectsRef=useRef(projects);projectsRef.current=projects;
  // Work with the Manager in a shared project becomes a short line in the loggbok for your friends (and a
  // "Working on" line on your box in the team tree while it runs). Best effort; the chat never waits for it.
  const teamsViewRef=useRef(null);teamsViewRef.current=teamsView;
  function plainText(s,n){return String(s||'').replace(/```[\s\S]*?```/g,' ').replace(/[#*_`>\[\]]/g,'').replace(/\s+/g,' ').trim().slice(0,n);}
  const [catchUpTick,setCatchUpTick]=useState(0);
  useEffect(()=>{const api=window.orqestra?.teams;if(typeof api?.catchUp!=='function'||teamsView?.status!=='signed_in'||!teamsView.userId)return;const me=teamsView.userId;const c=catchUp.current;
    for(const team of teamsView.teams||[])for(const sp of team.projects||[]){
      if(sp.link?.state!=='linked')continue;const local=projectsRef.current.find(p=>p.id===sp.link.localProjectId);if(!local)continue;
      const key=`${me}:${sp.id}`;if(!catchUpDue(c,key,teamsView.presence?.[sp.id]?.connection==='live'))continue;
      c.inflight.add(key);
      (async()=>{
        // Catch-ups kept on disk that this chat lost (for example after a crash) come back first.
        if(typeof api.keptCatchUps==='function'&&!c.restored?.has(key)){(c.restored||(c.restored=new Set())).add(key);try{const kept=await api.keptCatchUps();for(const k of kept||[])if(k.localProjectId===local.id&&k.message?.sharedProjectId===sp.id)setProjects(ps=>ps.map(p=>p.id!==local.id?p:{...p,messages:withCatchUp(p.messages,k.message)}));}catch{/* nothing kept */}}
        const r=await api.catchUp(sp.id);if(!r?.ok)return;c.checked.add(key);if(!r.items.length)return;
        const msg=catchUpMessage(sp.id,sp.name,r.items);
        setProjects(ps=>ps.map(p=>p.id!==local.id?p:{...p,messages:withCatchUp(p.messages,msg)}));
        // Marked seen only once the message is safely on disk; otherwise it stays eligible.
        let kept=typeof api.keepCatchUp!=='function';try{if(!kept)kept=await api.keepCatchUp(local.id,msg);}catch{kept=false;}
        if(!kept)return;
        c.pending.set(msg.id,{userId:me,sharedProjectId:sp.id,localId:local.id,items:r.items.map(i=>({id:i.id,seq:i.seq}))});setCatchUpTick(t=>t+1);
      })().catch(()=>{}).finally(()=>c.inflight.delete(key));
    }
  },[teamsView]);
  useEffect(()=>{const api=window.orqestra?.teams;if(typeof api?.markSeen!=='function'||!saved||teamsView?.status!=='signed_in')return;const c=catchUp.current;
    for(const [msgId,entry] of c.pending){
      if(entry.userId!==teamsView.userId||c.marking.has(msgId))continue;
      const shown=projects.find(p=>p.id===entry.localId)?.messages.some(m=>m.id===msgId);if(!shown)continue;
      c.marking.add(msgId);api.markSeen(entry.sharedProjectId,entry.items).then(ok=>{if(ok)c.pending.delete(msgId);}).catch(()=>{}).finally(()=>c.marking.delete(msgId));
    }
  },[projects,saved,catchUpTick,teamsView]);
  // "What is [name] working on?": read-only. With a connected tool the Manager explains it from the
  // brief fields; otherwise (or if that fails) a summary of the same fields is shown.
  const chatEnd=useRef(null);
  // At rest each change is saved at once. While a reply is written or a team works, changes are saved together about once
  // a second (stream-batch.mjs), and whatever waits is saved when the window closes or is hidden.
  // One tab in use at a time on the web (one-tab.mjs): when Orqestra opens in another tab, or a newer tab has saved since
  // this one last read or saved, this tab stops saving and syncing (the tabs share the browser's storage) and says so. It
  // does not save what is still waiting either: the newer tab started from what was saved before. Use here reloads this
  // tab from what the other tab saved. The desktop app has one window.
  const [elsewhere,setElsewhere]=useState(false);
  const handOver=useRef(null);
  handOver.current=()=>{if(tabElsewhere)return;saveBlocked=true;tabElsewhere=true;const s=sync.current;if(s.timer){clearTimeout(s.timer);s.timer=null;}s.pending=null;s.user=null;
    void Promise.resolve(window.orqestra?.sync?.attach?.(null)).catch(()=>{});
    // A reply or run still going here would go on using AI with nowhere to save what it does: stop it. The tab in use
    // shows it as it was when that tab opened. Nothing new starts here either (sendLive, startPlan).
    const running=Object.values(replying).filter(Boolean);const runs=[...teamRuns.current.keys()];
    for(const rid of running)void Promise.resolve(window.orqestra?.chat?.stop?.(rid)).catch(()=>{});
    for(const runId of runs)void Promise.resolve(window.orqestra?.team?.stop?.(runId)).catch(()=>{});
    setElsewhere({stopped:running.length+runs.length>0});};
  const saver=useRef(null);
  if(!saver.current)saver.current=saveBatcher(value=>{const web=Boolean(window.__ORQESTRA_WEB__);if(web&&(tabElsewhere||writtenByNewer(localStorage,knownWrite,thisTab))){handOver.current();return;}try {localStorage.setItem(PROJECTS_KEY,JSON.stringify(value));if(web)knownWrite=stampWrite(localStorage,thisTab,++tabWrites);setSaved(true);}catch {setSaved(false);}});
  useEffect(()=>{if(saveBlocked){setSaved(false);return;}saver.current.save(storedProjects,workIsLive(storedProjects));},[storedProjects]);
  useEffect(()=>{const flush=()=>saver.current.flush();const hidden=()=>{if(document.visibilityState==='hidden')flush();};window.addEventListener('pagehide',flush);window.addEventListener('beforeunload',flush);document.addEventListener('visibilitychange',hidden);return()=>{window.removeEventListener('pagehide',flush);window.removeEventListener('beforeunload',flush);document.removeEventListener('visibilitychange',hidden);flush();};},[]);
  // Report the saved projects to account sync, at most about once a second.
  useEffect(()=>{const s=sync.current;const api=window.orqestra?.sync;if(!api||!s.user||saveBlocked)return;s.pending={user:s.user,gen:s.gen,projects:storedProjects};if(s.timer)return;
    s.timer=setTimeout(()=>{s.timer=null;const p=s.pending;s.pending=null;if(p&&p.user===s.user)void Promise.resolve(api.local(p.user,p.gen,p.projects)).catch(()=>{});},1000);
  },[storedProjects]);
  useEffect(()=>{if(!window.__ORQESTRA_WEB__||typeof BroadcastChannel!=='function')return;
    return watchTabs({channel:new BroadcastChannel(TAB_CHANNEL),id:thisTab.id,onTakenOver:()=>handOver.current()});
  },[]);
  const [saveNoticeHidden,setSaveNoticeHidden]=useState(false);
  const [unreadableNotice,setUnreadableNotice]=useState(()=>unreadableKeptAs);
  useEffect(()=>{if(saved)setSaveNoticeHidden(false);},[saved]);
  /* A toast stays while the pointer is on it, fades out before it goes, and gives a notice (something to do, or that did not happen) longer to be read. */
  useEffect(()=>{setToastLeaving(false);if(!toast||toastHeld)return;const ms=toastMs(toast);const leave=setTimeout(()=>setToastLeaving(true),ms-TOAST_FADE_MS);const timer=setTimeout(()=>setToast(''),ms);return()=>{clearTimeout(leave);clearTimeout(timer);};},[toast,toastHeld]);
  // The chat follows a reply as it is written only while you are at the bottom; scrolled up, it stays put
  // and "Jump to latest" brings you back. Sending a message always goes to the bottom.
  const chatScroll=useRef(null);const stick=useRef(true);const [atBottom,setAtBottom]=useState(true);
  // A long chat renders its newest messages (CHAT_WINDOW, chats.mjs); reaching the top renders earlier ones and keeps
  // the same message in view.
  const chatKey=`${project.id}:${project.chatId}`;
  const [chatFrom,setChatFrom]=useState(null);
  const shownFrom=firstShownMessage(project.messages.length,chatFrom,chatKey);
  const keepFromBottom=useRef(null);
  function showEarlier(){if(!shownFrom)return;const el=chatScroll.current;stick.current=false;keepFromBottom.current=el?el.scrollHeight-el.scrollTop:null;setChatFrom({key:chatKey,from:earlierStart(shownFrom)});}
  useLayoutEffect(()=>{const el=chatScroll.current,d=keepFromBottom.current;keepFromBottom.current=null;if(el&&d!=null)el.scrollTop=el.scrollHeight-d;},[shownFrom]);
  useEffect(()=>{setChatFrom(saved=>saved?.key===chatKey?saved:{key:chatKey,from:Math.max(0,project.messages.length-CHAT_WINDOW)});},[chatKey]);
  // New messages ease in (messagesEnter, chats.mjs): the person's message and the reply that starts under it rise into
  // place, one after the other. Runs after every render, so elements a reply redraws are known before the next message.
  const messagesList=useRef(null);
  const entered=useRef({key:null,last:null,nodes:new WeakSet()});
  useLayoutEffect(()=>{
    const list=messagesList.current,seen=entered.current,last=project.messages.at(-1)?.id||null;
    if(!list){seen.key=chatKey;seen.last=last;return;}
    const fresh=[...list.children].filter(el=>!seen.nodes.has(el));
    fresh.forEach(el=>seen.nodes.add(el));
    const items=fresh.filter(el=>el!==chatEnd.current&&!el.classList.contains('messages-earlier'));
    if(messagesEnter({sameChat:seen.key===chatKey,lastChanged:seen.last!==last,fresh:items.length})&&decorationMoves(document.documentElement.getAttribute('data-motion'),window.matchMedia?.('(prefers-reduced-motion: reduce)').matches))
      items.forEach((el,i)=>el.animate?.([{opacity:0,translate:'0 10px'},{opacity:1,translate:'0 0'}],{duration:280,delay:i*70,easing:'cubic-bezier(.2,.8,.2,1)',fill:'backwards'}));
    seen.key=chatKey;seen.last=last;
  });
  const lastChatH=useRef(0);function onChatScroll(){const el=chatScroll.current;if(!el)return;/* The pane changing size moves the scroll position without the person scrolling: keep following then. */if(el.clientHeight!==lastChatH.current){lastChatH.current=el.clientHeight;if(stick.current){el.scrollTop=el.scrollHeight;return;}}const near=el.scrollHeight-el.scrollTop-el.clientHeight<80;stick.current=near;if(near!==atBottom)setAtBottom(near);if(!near&&shownFrom>0&&el.scrollTop<300)showEarlier();}
  function toBottom(smooth){const el=chatScroll.current;if(!el)return;stick.current=true;setAtBottom(true);el.scrollTo({top:el.scrollHeight,behavior:smooth?'smooth':'auto'});}
  // Entering a chat (or coming back to it from the tree or another page) lands on the newest message. Cards and
  // images that finish laying out afterwards keep it there until the person scrolls up themselves.
  useEffect(()=>{viewing.current={page,projectId:project.id};if(page==='project')setUnread(u=>{const k=`${project.id}:${project.chatId}`;if(!u[k])return u;const n={...u};delete n[k];return n;});},[page,project.id,project.chatId]);
  useEffect(()=>{
    stick.current=true;setAtBottom(true);
    const jump=()=>{const el=chatScroll.current;if(el&&stick.current)el.scrollTop=el.scrollHeight;};
    requestAnimationFrame(()=>toBottom(false));
    const timers=[60,250,700].map(ms=>setTimeout(jump,ms));
    const inner=chatScroll.current?.firstElementChild;
    const watcher=typeof ResizeObserver!=='undefined'&&inner?new ResizeObserver(jump):null;
    watcher?.observe(inner);
    // The window or pane getting smaller keeps the newest message in view too.
    if(watcher&&chatScroll.current)watcher.observe(chatScroll.current);
    const mutations=typeof MutationObserver!=='undefined'&&chatScroll.current?new MutationObserver(jump):null;
    mutations?.observe(chatScroll.current,{childList:true,subtree:true});
    return()=>{timers.forEach(clearTimeout);watcher?.disconnect();mutations?.disconnect();};
  },[project.id,project.chatId,page,view]);
  // Sending (a new message from the person, wherever they had scrolled to) shows it and follows the reply.
  const lastUserId=project.messages.findLast(m=>m.kind==='user')?.id||null;
  const seenUser=useRef(lastUserId);
  useEffect(()=>{if(lastUserId!==seenUser.current){seenUser.current=lastUserId;stick.current=true;setAtBottom(true);}if(stick.current){const el=chatScroll.current;if(el)el.scrollTop=el.scrollHeight;}},[project.messages.length,project.messages.at(-1)?.text?.length,project.messages.at(-1)?.status,lastUserId]);
  // Called by the main process before installing an update (main/update/index.ts). Saves the
  // projects and refuses while a run is active, saying what must finish or stop first.
  useEffect(()=>{
    window.__orqestraPrepareUpdate=()=>prepareForUpdate({projects:storedProjects,runs:projects.flatMap(p=>p.messages.filter(m=>m.kind==='team'&&m.run).map(m=>({projectId:p.id,status:m.run.status}))),storage:localStorage});
    return ()=>{delete window.__orqestraPrepareUpdate;};
  });
  function patchProject(patch) {setProjects(ps=>ps.map(p=>p.id===project.id?withAutoChatName({...p,...patch}):p));}
  function updateGraph(next,remember=true) {if(runningTeam){setToast('Stop the team run before editing this tree.');return;}if(remember)setHistory(h=>[...h.slice(-29),clone(graph)]);patchProject({graph:next});}
  // The sidebar's project menu. Removing or unlinking only drops the app's entry and links; the
  // folder, its Git working tree and the GitHub repository stay (see ProjectMenu.jsx).
  // New project wizard (NewProject.jsx): the project is listed as soon as Create starts, so a step that fails never
  // leaves a project nobody can see; storage, team and invites reuse what already exists.
  function beginNewProject(pid,s){const p={...makeProject(s.name.trim().slice(0,50)),id:pid,...(s.description.trim()?{description:s.description.trim().slice(0,200)}:{}),config:projectConfig(s)};setProjects(ps=>ps.some(x=>x.id===pid)?ps:[...ps,p]);}
  async function newProjectStorage(pid,s){const r=await window.orqestra.teams.createWorkspaceProject({localProjectId:pid,name:s.name.trim(),kind:s.storage==='cloud'?'managed':'remote',endpoint:s.storage==='server'?s.endpoint.trim():undefined,config:projectConfig(s)});if(r?.view?.status)setTeamsView(r.view);if(r?.sharedProjectId)setProjects(ps=>ps.map(p=>p.id===pid?{...p,sharedProjectId:r.sharedProjectId}:p));}
  function newProjectTeam(pid){setProjects(ps=>ps.map(p=>{if(p.id!==pid)return p;const {graph:next}=starterTeam(p.graph,chatProviders);const at=arrangeTree(next);return {...p,graph:{...next,nodes:next.nodes.map(n=>at[n.id]?{...n,...at[n.id]}:n)}};}));}
  function finishNewProject(pid,r){switchProject(pid);setPage('project');setView('chat');setDialog(r.invite?{kind:'project-share',projectId:pid}:null);setToast(r.outcome||'Your project is ready. Tell the Manager what to build.');setTimeout(()=>document.querySelector('.composer textarea')?.focus(),0);}
  function projectAction(kind,p){
    if(kind==='open'){void window.orqestra?.team?.openFolder(p.id);return;}
    if(kind==='pin'){setProjects(ps=>ps.map(x=>x.id===p.id?{...x,pinned:!x.pinned}:x));return;}
    if(kind==='confirm-plans'){setProjects(ps=>ps.map(x=>x.id===p.id?{...x,autoStart:x.autoStart===false}:x));return;}
    if(kind==='memory'){switchProject(p.id);setPage('project');setView('chat');setDialog({kind:'memory'});return;}
    setDialog({kind:`project-${kind}`,projectId:p.id});
  }
  async function stopProjectWork(pid){
    const team=window.orqestra?.team;
    if(replying[pid])await window.orqestra?.chat?.stop(replying[pid]).catch(()=>{});
    await team?.stopProject?.(pid);
    for(const [runId,r] of teamRuns.current)if(r.projectId===pid)await team?.stop(runId).catch(()=>false);
  }
  async function removeProject(p){
    const teams=window.orqestra?.teams;const link=teamLinkFor(teamsView,p.id);
    await window.orqestra?.team?.appStopProject?.(p.id).catch(()=>{});
    if(link&&teams){rememberDisconnect(link);setTeamsView(await teams.unlink(link.project.id));}
    await window.orqestra?.access?.forgetProject?.(p.id).catch(()=>{});
    setAgentLibrary(lib=>retireAgents(lib,p));
    const next=withoutProject(projects,p.id,activeId,GENERAL_ID);
    setProjects(next.projects);if(next.activeId!==activeId)switchProject(next.activeId);
    setDialog(null);setToast(`“${p.name}” was removed from Orqestra. Its folder and Git changes are still on this computer.`);
  }
  function rememberDisconnect(link){
    const sharedId=link.project.id;
    connectTried.current.add(JSON.stringify([syncUserId,sharedId,link.project.link.localProjectId]));
    try{localStorage.setItem(disconnectKey(syncUserId,sharedId),'1');}
    catch{throw new Error('Allow local storage to remember this disconnection on this device.');}
  }
  async function unlinkProject(p){
    const link=teamLinkFor(teamsView,p.id);if(!link)return setDialog(null);
    rememberDisconnect(link);
    setTeamsView(await window.orqestra.teams.unlink(link.project.id));
    setDialog(null);setToast(`Your checkout is unlinked. ${link.project.name} is still shared with ${link.team.name}.`);
  }
  // Takes projects off this computer's list: their work is stopped and their agents go to the library. No file is touched.
  async function dropProjects(list){
    for(const p of list){
      await stopProjectWork(p.id).catch(()=>{});
      await window.orqestra?.team?.appStopProject?.(p.id).catch(()=>{});
      await window.orqestra?.access?.forgetProject?.(p.id).catch(()=>{});
    }
    setAgentLibrary(lib=>list.reduce(retireAgents,lib));
    const ids=list.map(p=>p.id);
    setProjects(ps=>withoutProjects(ps,ids,null,null).projects);
    if(ids.includes(activeIdRef.current))switchProject(GENERAL_ID);
  }
  // Leaves the shared project (never its owner): this person's work here stops first, then the access goes. Nothing is deleted for anyone.
  async function leaveProject(p){
    const link=teamLinkFor(teamsView,p.id);if(!link)return setDialog(null);
    await stopProjectWork(p.id);
    const gone=new Set(link.team.projects.map(x=>x.id));
    const mine=projects.filter(x=>x.id===p.id||gone.has(x.sharedProjectId));
    const view=await window.orqestra.teams.leaveTeam(link.team.id);
    await dropProjects(mine);
    setTeamsView(view);
    setDialog(null);setToast(`You left ${link.project.name}. The files on this computer are still here.`);
  }
  async function projectDeleted(p,r){
    await dropProjects([p]);
    if(r?.view?.status)setTeamsView(r.view);
    setDialog(null);
  }
  // A project the owner deleted while this computer was away is taken off the list when the server says that it is gone (being removed from a
  // project, or a server that does not answer, is not that). Each project is asked about once until it is seen again.
  const askedGone=useRef(new Set());const activeIdRef=useRef(activeId);activeIdRef.current=activeId;
  useEffect(()=>{
    const api=window.orqestra?.teams;if(!teamsView||typeof api?.deletedProjects!=='function')return;
    const missing=missingShared(projects,teamsView);
    if(teamsView.status==='signed_in'&&!teamsView.loadProblem)for(const x of askedGone.current)if(!missing.includes(x))askedGone.current.delete(x);
    const ask=missing.filter(x=>!askedGone.current.has(x));
    if(!ask.length)return;
    for(const x of ask)askedGone.current.add(x);
    void api.deletedProjects(ask).then(async gone=>{
      const list=projects.filter(p=>gone.includes(p.sharedProjectId));if(!list.length)return;
      await dropProjects(list);
      setToast(`${list.map(p=>`“${p.name}”`).join(', ')} ${list.length===1?'was':'were'} deleted by the project’s owner. The files on this computer are still here.`);
    }).catch(()=>{});
  },[teamsView,projects]);
  function switchProject(pid){setBridgeOpen(false);setChecklistOpen(false);setPage('project');setActiveId(pid);setSelected(null);setSelectedEdge(null);setConnecting(null);setHistory([]);}
  function undo(){if(runningTeam){setToast('Stop the team run before editing this tree.');return;}if(!history.length)return;patchProject({graph:history.at(-1)});setHistory(h=>h.slice(0,-1));setSelected(null);setSelectedEdge(null);setToast('Last tree change undone.');}
  function removeNode(nid){const n=graph.nodes.find(n=>n.id===nid);if(!n||n.role==='Manager')return;updateGraph({nodes:graph.nodes.filter(n=>n.id!==nid),edges:graph.edges.filter(e=>e.from!==nid&&e.to!==nid)});setSelected(null);setToast(`${n.name} removed. Its other agents are kept.`);}
  useEffect(()=>{const listener=e=>{if(searchOpen)return;if(e.key==='Escape'){setDialog(null);setConnecting(null);setSelectedEdge(null);} if((e.ctrlKey||e.metaKey)&&e.key==='z'&&!['INPUT','TEXTAREA','SELECT'].includes(e.target.tagName)){e.preventDefault();undo();}const shortcut=appShortcut(e);if(shortcut){e.preventDefault();if(shortcut==='search'){setSearchOpen(true);}else if(shortcut==='newChat')newGeneralChat();else if(shortcut==='sidebar')moveNav(o=>!o);}else if(typesIntoMessage(e,document.activeElement,Boolean(dialog)||modalShown()))composerRef.current?.focus();};window.addEventListener('keydown',listener);return()=>window.removeEventListener('keydown',listener);});
  function selectNode(nid) {if(connecting){const error=canConnect(graph,connecting,nid);if(error){setToast(error);return;}updateGraph({...graph,edges:[...graph.edges,{id:id(),from:connecting,to:nid}]});setConnecting(null);setToast('Agents connected.');}setSelected(nid);setSelectedEdge(null);}
  async function saveAgent(data) {
    // The Manager's setup: this project's Manager becomes a saved Manager (still one Manager per project).
    if(dialog.kind==='edit'&&data.savedManager){const profile=profiles.find(p=>p.id===data.savedManager);const previous=graph.nodes.find(n=>n.id===dialog.node);if(!profile||previous?.role!=='Manager')return;updateGraph(linkManager(graph,profile));setDialog(null);setToast(`${profile.name} is now this project’s Manager, with its skills and instructions.`);return;}
    if(dialog.kind==='edit'&&data.detach){updateGraph(detachNode(graph,dialog.node,profiles));setDialog(null);setToast('This agent no longer follows its saved profile here. The profile and its other projects are unchanged.');return;}
    // A node that follows a saved agent: name and tool go to the profile (every project); priority and backups stay here.
    const linked=dialog.kind==='edit'&&graph.nodes.find(n=>n.id===dialog.node)?.profileId;
    if(linked){const profile=profiles.find(p=>p.id===linked);const api=window.orqestra?.capabilities?.profiles;if(profile&&api){try{const saved=await api.save({...profile,name:data.name,agent:data.agent??null,provider:data.provider||'',model:data.model||''});keepProfile(saved);}catch(e){setToast(errText(e));return;}}data={...data,role:graph.nodes.find(n=>n.id===dialog.node).role};}
    if(dialog.kind==='edit') {const previous=graph.nodes.find(n=>n.id===dialog.node);const next={...data};if(previous.role!=='Manager'&&next.role!==previous.role){next.priority=nextPriority(graph,next.role,previous.id);}else if(previous.role!=='Manager'){const clash=priorityConflict(graph,previous.id,next.role,next.priority);if(clash){setToast(`Priority ${next.priority} is already used by ${clash.name} in the ${next.role} role. Choose a free priority.`);return;}}updateGraph({...graph,nodes:graph.nodes.map(n=>n.id===previous.id?{...n,...next}:n)});setToast(next.role!==previous.role?`Agent updated. It now has priority ${next.priority} in the ${next.role} role.`:linked?'Agent updated. Every project that uses this saved agent gets the change.':'Agent updated.');}
    else {const parent=graph.nodes.find(n=>n.id===dialog.parent);const priority=nextPriority(graph,data.role);const siblings=graph.edges.filter(e=>e.from===parent.id).length;let x=parent.x+(siblings%3-1)*255;let y=parent.y+220+Math.floor(siblings/3)*185; x=Math.max(35,x);while(graph.nodes.some(n=>Math.abs(n.x-x)<235&&Math.abs(n.y-y)<150)){x+=255;if(x>1100){x=35;y+=185;}}if(data.profileId&&graph.nodes.some(n=>n.agentKey===data.profileId)){setToast('That saved agent is already in this tree.');return;}const child={...data,id:id(),agentKey:data.agentKey||id(),x,y,priority};updateGraph({nodes:[...graph.nodes,child],edges:[...graph.edges,{id:id(),from:parent.id,to:child.id}]});setSelected(child.id);setToast(`${child.name} added and connected to ${parent.name}.`);}
    setDialog(null);
  }
  // Only a connected tool answers. Without one nothing is sent, and the box says how to connect one.
  const toolReady=target.provider!=='none'&&Boolean(window.orqestra?.chat);
  // Why nothing can answer, for the card in an empty chat: not before the app knows which it is and has checked the AIs,
  // so a customer never sees a card flash by while Orqestra AI is being checked.
  const aiWaiting=!toolReady&&providersLoaded&&appInfo?notReady(chatProviders,flavor.commercial):null;
  // The start mode (onboarding.mjs): ideas above the message box, only for someone who has not sent a message yet and has an AI that can answer.
  const startIdeas=project.messages.length===0&&toolReady&&isNewUser(projects);
  function retryReply(messageId){if(replying[project.id]||!toolReady)return;const ms=project.messages;const i=ms.findIndex(m=>m.id===messageId);let u=i-1;while(u>=0&&ms[u].kind!=='user')u--;if(u<0)return;const user=ms[u];sendLive(user.text,ms.slice(0,u),(user.attachments||[]).filter(a=>a.id));}
  // Edit on a sent message: the last one, followed only by the Manager's plain reply, is edited in place and asked again
  // (chats.mjs: rewritable), as in ChatGPT. Any other goes back to the message box, as before, and so does an edited text
  // that can no longer be asked again in place (another message was sent meanwhile): nothing typed is lost.
  const [rewriting,setRewriting]=useState(null);
  const canRewrite=m=>!replying[project.id]&&toolReady&&!pendingPermission.current&&rewritable(project.messages,m.id);
  function editUserMessage(m){if(canRewrite(m)){setRewriting(m.id);return;}setInput(m.text);setTimeout(()=>document.querySelector('.composer textarea')?.focus(),0);}
  function rewriteUserMessage(m,text){setRewriting(null);const from=canRewrite(m)?rewriteFrom(project.messages,m.id):null;if(!from||(general&&needsProject(text,wantsTeam))){setInput(text);setTimeout(()=>document.querySelector('.composer textarea')?.focus(),0);return;}const name=nameAfterRewrite(project,m.id,text);if(name)patchProject({name});sendLive(text,from.history,from.attachments);}
  function sendMessage(e){e.preventDefault();const files=pendingFiles[project.id]||[];const text=inputText.current.trim()||(files.length?'Here are the attached files.':'');if(!text)return;if(!toolReady){setToast(aiNote?`${aiNote} Nothing was sent.`:'Connect Claude Code, Codex, Gemini, Copilot or Kimi in AI accounts, then choose it below the message box. Nothing was sent.');return;}if(pendingPermission.current)return;
    // While Orqestra replies, the message waits in the queue and goes out when the reply is done (like Claude's queue).
    if(replying[project.id]){if(waiting.length>=QUEUE_MAX){setToast(`${QUEUE_MAX} messages are already waiting. Send this one when Orqestra is done.`);return;}setQueued(q=>enqueue(q,queueKey(project),{id:id(),text,files}));setInput('');setPendingFiles(all=>({...all,[project.id]:[]}));return;}
    setInput('');setPendingFiles(all=>({...all,[project.id]:[]}));submit(text,files);}
  function submit(text,files=[]){
    // Chats: a request to build something makes this conversation a project in place first (§2), then it is sent there.
    if(general&&needsProject(text,wantsTeam)){const moved=promoteChat({...project,messages:[...project.messages,{id:id(),kind:'user',text,...(files.length?{attachments:files.map(a=>({id:a.id,name:a.name,kind:a.kind,size:a.size,thumb:a.thumb||null}))}:{})}]},project.chatId,makeProject('New project'));if(moved){const sent=moved.project.messages;const last=sent.findLastIndex(m=>m.kind==='user');pendingSend.current={projectId:moved.project.id,text,files,messages:[...sent.slice(0,last),...sent.slice(last+1)]};setProjects(ps=>[...ps.map(x=>x.id===GENERAL_ID?moved.general:x),{...moved.project,name:chatTitle([{kind:'user',text}],moved.project.name).slice(0,50),messages:pendingSend.current.messages}]);switchProject(moved.project.id);setView('split');return;}}
    sendLive(text,project.messages,files);}
  // The message that promoted a conversation is sent once the new project is the open one.
  const pendingSend=useRef(null);
  useEffect(()=>{const q=pendingSend.current;if(!q||project.id!==q.projectId)return;pendingSend.current=null;sendLive(q.text,project.messages,q.files);},[project.id]);
  // The queue: once the reply is done the first waiting message is sent, and the next waits for its reply. A reply that was
  // stopped or failed, an access question or no AI gives every waiting message back to the message box.
  useEffect(()=>{const key=queueKey(project);const pid=project.id;const step=queueStep(queued[key],{replying:Boolean(replying[pid]),last:project.messages.findLast(m=>m.kind==='assistant')||null,blocked:pendingPermission.current?'ask':!toolReady?'no-ai':null});if(step.kind==='wait')return;setQueued(q=>({...q,[key]:step.kind==='send'?step.rest:[]}));if(step.kind==='send'){submit(step.item.text,step.item.files||[]);return;}setInput(v=>restoredText(step.items,v));const files=step.items.flatMap(q=>q.files||[]);if(files.length)setPendingFiles(all=>({...all,[pid]:[...(all[pid]||[]),...files].slice(0,MAX_ATTACHMENTS)}));setToast(restoreNote(step.why,step.items.length));},[queued,replying,project.id,project.chatId,toolReady]);
  function editQueued(q){setQueued(all=>withoutQueued(all,queueKey(project),q.id));setInput(v=>restoredText([q],v));if(q.files?.length)setPendingFiles(all=>({...all,[project.id]:[...(all[project.id]||[]),...q.files].slice(0,MAX_ATTACHMENTS)}));focusComposer();}
  // A real reply: the user's message and an empty Manager reply that fills in as events arrive.
  async function addFiles(files){const projectId=project.id;const current=pendingFiles[projectId]||[];keepFiles(projectId,await attachFiles(files,MAX_ATTACHMENTS-current.length));}
  function keepFiles(projectId,{kept,errors}){if(kept.length)setPendingFiles(all=>({...all,[projectId]:[...(all[projectId]||[]),...kept].slice(0,MAX_ATTACHMENTS)}));if(errors.length)setToast(errors.join(' '));}
  // A real reply: the user's message and an empty Manager reply that fills in as events arrive.
  async function addFiles(files){const projectId=project.id;const current=pendingFiles[projectId]||[];keepFiles(projectId,await attachFiles(files,MAX_ATTACHMENTS-current.length));}
  function keepFiles(projectId,{kept,errors}){if(kept.length)setPendingFiles(all=>({...all,[projectId]:[...(all[projectId]||[]),...kept].slice(0,MAX_ATTACHMENTS)}));if(errors.length)setToast(errors.join(' '));}
  function onPaste(e){const projectId=project.id;handlePaste(e,MAX_ATTACHMENTS-(pendingFiles[projectId]||[]).length,r=>keepFiles(projectId,r));}
  const pasteRef=useRef(onPaste);pasteRef.current=onPaste;
  // Paste anywhere in the chat, like Claude: when nothing else that takes text has focus, the paste goes to the message box.
  useEffect(()=>{const on=e=>{const t=e.target;if(t&&(t.closest?.('textarea,input,[contenteditable="true"]')))return;if(!document.querySelector('.composer textarea'))return;pasteRef.current(e);if(!e.defaultPrevented){const text=e.clipboardData?.getData('text/plain');if(text){e.preventDefault();setInput(v=>v+text);document.querySelector('.composer textarea')?.focus();}}};document.addEventListener('paste',on);return()=>document.removeEventListener('paste',on);},[]);
  const [dropping,setDropping]=useState(false);
  // A file from the project's own folder, attached like a picked file (the main process reads it).
  async function addProjectFile(rel){const projectId=project.id;try{const meta=await window.orqestra.chat.attachProjectFile(projectId,rel);setPendingFiles(all=>({...all,[projectId]:[...(all[projectId]||[]),{...meta,thumb:null}].slice(0,MAX_ATTACHMENTS)}));}catch(error){setToast(String(error?.message||error).replace(/^Error invoking remote method '[^']+': (Error: )?/,''));}}
  function sendLive(text,messages=project.messages,attachments=[],opts={}){
    if(tabElsewhere)return;
    if(!opts.permissionChecked&&pendingPermission.current){setToast('Answer the pending access request first.');return;}
    // The web app has no folder, no commands and no Chrome to give a request, so it never asks for them.
    if(!opts.permissionChecked&&!general&&!opts.team&&!wantsTeam(text)&&!appInfo?.web){
      const needs=requestedAccess(text);
      if(needs){
        const request={projectId:project.id,chatId:project.chatId,text,messages,useCurrent:messages===project.messages,attachments,opts,needs};
        pendingPermission.current=request;setPermissionRequest(request);return;
      }
    }
    // Step 5 of the three-layer plan, behind Settings → AI → Quick fixes: main says whether this new message is one small
    // change for a Builder (the traffic police's rules, no model call); if so the Builder starts on it without the
    // Manager. Anything else, or any doubt, sends it to the Manager as before.
    if(aiSettings.quickFix&&!flavor.commercial&&!general&&!linkedTeam&&quickFixMessage(opts,attachments)&&messages===project.messages&&window.orqestra?.team?.quickFix&&![...teamRuns.current.values()].some(r=>r.projectId===project.id)){
      const again=()=>sendLive(text,messages,attachments,{...opts,quickChecked:true});
      window.orqestra.team.quickFix({projectId:project.id,text,agents:teamAgents(graph,chatProviders),modelsOff:modelsOffFor(project.id)})
        .then(found=>{if(!found?.agentId||!askAgent(found.agentId,text,{quick:true}))again();}).catch(again);
      return;
    }
    const requestId=opts.requestId||id();const messageId=id();const projectId=project.id;const history=historyFor(messages);
    // "…and create a GitHub repo for me": a card asks the person; nothing is created without their click (github-intent.mjs).
    const repoAsk=!general&&!opts.auto&&wantsNewRepo(text)&&Boolean(window.orqestra?.access?.github?.createRepo)&&!messages.some(m=>m.kind==='githubRepo'&&m.status!=='dismissed')&&!hasRepoCard(project);
    const repoCard=repoAsk?[{id:id(),kind:'githubRepo',status:'ask',name:suggestRepoName(text,project.name),description:String(text).replace(/\s+/g,' ').slice(0,200)}]:[];
    patchProject({messages:[...messages,{id:id(),kind:'user',text,...(opts.requirements?.length?{requirements:opts.requirements}:{}),...(opts.chain?{chain:opts.chain}:{}),...(opts.auto?{auto:opts.auto}:{}),...(attachments.length?{attachments:attachments.map(a=>({id:a.id,name:a.name,kind:a.kind,size:a.size,thumb:a.thumb||null,...(a.pasted?{pasted:true,preview:a.preview}:{})}))}:{})},...repoCard,{...newAssistant(messageId,opts.codexOnly?{provider:"codex",model:null,effort:null}:target),codexOnly:Boolean(opts.codexOnly)}]});replies.current.set(requestId,{projectId,messageId});setReplying(x=>({...x,[projectId]:requestId}));window.orqestra.chat.send({requestId,projectId,codexOnly:Boolean(opts.codexOnly),notifyOnCompletion:true,...(linkedTeam?{sharedProjectId:linkedTeam.project.id}:{}),provider:target.provider,model:target.model,effort:target.effort,...(target.family&&target.model==='auto'?{family:target.family}:{}),...(target.agentKey?{agent:{key:target.agentKey}}:{}),...(Object.keys(modelsOff).length?{modelsOff}:{}),history,text:repoAsk?text+REPO_NOTE:text,...(general?(hasAgentTeam(projects,isGeneral)?{teamConfigured:true}:{}):{team:teamMembers(graph,chatProviders,busyAgents(messages)),manager:managerSkillRefs(graph),...(coordinationFor(messages,graph)?{coordination:coordinationFor(messages,graph)}:{}),...(project.lead?{lead:project.lead}:{})}),...(about(projectId)||(project.memory||[]).length?{memory:[about(projectId),...(project.memory||[]).map(m=>m.text)].filter(Boolean).slice(0,40)}:{}),...(attachments.length?{attachments:attachments.map(a=>a.id)}:{}),...(!general&&!opts.team&&opts.approvedAccess?{direct:true,...(opts.approvedAccess.commands?{directCommands:true}:{}),...(opts.approvedAccess.browser?{directBrowser:true}:{})}:{})}).catch(error=>{endReply(requestId,projectId);updateReply(projectId,messageId,{type:'failed',reason:'provider_error',message:String(error?.message||error).replace(/^Error invoking remote method '[^']+': (Error: )?/,''),text:''});});}
  const activePermission=permissionRequest?.projectId===project.id&&permissionRequest?.chatId===project.chatId?permissionRequest:null;
  // A reply that waits for the person to allow a web search (main asks: access/direct-approvals.ts). The answer goes to
  // main, which continues the same reply by itself; the card closes at once.
  const webAsk=replying[project.id]?project.messages.find(m=>m.kind==='assistant'&&m.status==='streaming'&&m.permission?.need==='web'):null;
  function answerWebSearch(answer){
    const requestId=replying[project.id];const projectId=project.id;if(!webAsk||!requestId)return;
    patchMessage(projectId,webAsk.id,m=>({...m,permission:null}));
    window.orqestra?.chat?.answerPermission?.(projectId,requestId,answer).then(ok=>{if(ok===false)setToast('That question was already answered or has ended.');}).catch(()=>setToast('The answer could not be sent. Stop the reply and try again.'));
    if(answer==='standing')setToast('Web search is now always allowed in this project. Turn it off in Settings → Permissions.');
  }
  function answerPermission(allow){
    const request=pendingPermission.current;
    if(!request||request!==activePermission)return;
    pendingPermission.current=null;setPermissionRequest(null);
    if(replying[project.id]){setInput(request.text);setToast('Wait for the current reply, then send again.');return;}
    const messages=request.useCurrent?project.messages:request.messages;
    // The main process keeps the answer and checks it when the request arrives (direct-approvals.ts): Allow covers this
    // one request (its id); Deny also takes back any Allow not yet used. Messages from the window reach main in order.
    const requestId=id();
    if(allow)window.orqestra?.chat?.allowDirect?.(request.projectId,request.needs,'once',requestId)?.catch?.(()=>{});
    else window.orqestra?.chat?.revokeDirect?.(request.projectId)?.catch?.(()=>{});
    sendLive(request.text,messages,request.attachments,{...request.opts,permissionChecked:true,approvedAccess:allow?request.needs:null,requestId});
  }
  useEffect(()=>{const request=pendingPermission.current;if(request&&(request.projectId!==project.id||request.chatId!==project.chatId)){pendingPermission.current=null;setPermissionRequest(null);setToast('The unsent access request was cancelled. No permission was granted.');}},[project.id,project.chatId]);
  // An answer to a Manager question becomes the next message; the question shows what was chosen.
  function answerQuestion(messageId,text,choice){if(replying[project.id]||!window.orqestra?.chat)return;if(!toolReady){setToast(aiNote||'Connect Claude Code, Codex, Gemini, Copilot or Kimi to answer the Manager.');return;}const messages=project.messages.map(m=>m.id===messageId?{...m,answered:{kind:choice.kind,label:choice.label,...(choice.items?{items:choice.items}:{})}}:m);sendLive(text,messages);}
  // Team runs (phase 3): the user starts the Manager's plan; the main process runs it and reports back.
  const teamRuns=useRef(new Map());
  function updateTeamRun(projectId,messageId,fn){setProjects(ps=>ps.map(p=>p.id!==projectId?p:{...p,messages:p.messages.map(m=>m.id===messageId?{...m,run:fn(m.run)}:m)}));}
  useEffect(()=>{const team=window.orqestra?.team;if(!team)return;team.subscribe(message=>{const r=teamRuns.current.get(message?.runId);if(!r)return;updateTeamRun(r.projectId,r.messageId,run=>applyTeamEvent(run,message.event));if(['files','run-finished'].includes(message.event?.type))refreshProducts(r.projectId,true);if(message.event?.type==='run-finished'){teamRuns.current.delete(message.runId);void refreshProviders(false);}});},[]);
  // Decision A6: a brief from the Manager goes to the Planner, whose plan is shown on the same reply.
  function patchMessage(projectId,messageId,fn){setProjects(ps=>ps.map(p=>p.id!==projectId?p:{...p,messages:p.messages.map(m=>m.id===messageId?fn(m):m)}));}
  function requestPlan(projectId,messageId,brief){
    const team=window.orqestra?.team;const proj=projectsRef.current.find(p=>p.id===projectId);if(!team||!proj)return;
    const codexOnly=codexOnlyOf(proj.messages.find(m=>m.id===messageId));
    const planner=codexOnly?teamAgents(proj.graph,providersRef.current).find(a=>a.role==="Planner"&&a.tool==="codex"):plannerOf(proj.graph);
    if(!planner){patchMessage(projectId,messageId,m=>({...m,planning:{status:'failed',error:flavor.commercial?'No Planner has an AI that works right now. Choose Auto or an Orqestra AI model for it in the tree, or ask the Manager to plan.':'No Planner runs on Claude Code, Codex, Gemini, Copilot or Kimi any more. Set one in the tree, or ask the Manager to plan.'}}));return;}
    const requestId=id();
    patchMessage(projectId,messageId,m=>({...m,planning:{status:'running',startedAt:Date.now(),requestId,plannerId:planner.id,plannerName:planner.name}}));
    // The models each ready AI offers: with an Auto Planner, Orqestra chooses its orchestrator among them (main/orchestrator.ts).
    const toolModels=Object.fromEntries(readyProviders(providersRef.current||[]).map(s=>[s.provider,(s.models||[]).map(m=>({id:m.id,efforts:m.efforts||[]}))]));
    team.plan({codexOnly,requestId,projectId,brief,planner,agents:teamAgents(proj.graph,providersRef.current),modelsOff:modelsOffFor(projectId),team:teamMembers(proj.graph,providersRef.current),toolModels})
      .then(result=>patchMessage(projectId,messageId,m=>({...m,planning:{status:'done',plannerId:planner.id,plannerName:planner.name,plan:result.plan,summary:result.summary,usage:result.usage||null,tool:result.tool||planner.tool,model:result.model||null,effort:result.effort||null,elapsedMs:Number.isFinite(result.elapsedMs)?result.elapsedMs:null}})))
      .catch(error=>patchMessage(projectId,messageId,m=>({...m,planning:{status:'failed',plannerName:planner.name,error:String(error?.message||error).replace(/^Error invoking remote method '[^']+': (Error: )?/,'')}})))
      .finally(()=>void refreshProviders(false));
  }
  // A request the user gives one agent directly, from its panel in the tree: no Manager and no plan to approve.
  // opts.quick: a quick fix (Settings → AI, main/team/quick-fix.ts): the Builder's work gets the app's checks, no AI review.
  function askAgent(agentId,request,opts={}){
    const team=window.orqestra?.team;if(!team?.direct){setToast('Direct requests work in the installed app.');return false;}
    const agent=teamAgents(graph,chatProviders).find(a=>a.id===agentId);const node=graph.nodes.find(n=>n.id===agentId);
    if(!agent||!node){setToast(flavor.commercial?'Choose an AI for this agent first: Auto or an Orqestra AI model.':'Set this agent to Claude Code, Codex, Gemini, Copilot or Kimi first.');return false;}
    if([...teamRuns.current.values()].some(r=>r.projectId===project.id)){setToast('The team is already working in this project. Wait for it or stop it.');return false;}
    const plan=directPlanFor(request,agent);if(!plan.goal)return false;
    const runId=`direct-${id()}`.replace(/[^A-Za-z0-9_-]/g,'').slice(0,90);const messageId=id();const projectId=project.id;
    patchProject({messages:[...project.messages,{id:id(),kind:'user',text:request.trim(),to:node.name},{id:messageId,kind:'team',runId,run:newTeamRun(runId,plan,Date.now(),{agentId,name:node.name,...(opts.quick?{quick:true}:{})})}]});
    teamRuns.current.set(runId,{projectId,messageId});
    const notStarted=(summary)=>{teamRuns.current.delete(runId);updateTeamRun(projectId,messageId,run=>applyTeamEvent(run,{type:'run-finished',status:'failed',summary,files:[],calls:0,usage:null}));};
    team.direct({runId,projectId,agentId,request,agents:teamAgents(graph,chatProviders),modelsOff:modelsOffFor(projectId),...(opts.quick?{quick:true}:{})}).then(result=>{if(result&&result.ok===false)notStarted(`${result.message} (Nothing was started.)`);}).catch(error=>notStarted(String(error?.message||error).replace(/^Error invoking remote method '[^']+': (Error: )?/,'')));
    return true;
  }
  // Undo: puts back the files a finished run changed (main/team/history.ts).
  function undoTeamRun(messageId,run){
    const team=window.orqestra?.team;if(!team?.undo){setToast('Undo works in the installed app.');return;}
    if(linkedTeam){setToast('In a shared project, ask the Manager to change it back, so your friends see the change.');return;}
    const projectId=project.id;
    team.undo({projectId,runId:run.id}).then(result=>{updateTeamRun(projectId,messageId,r=>({...r,undone:{at:Date.now(),restored:result.restored,removed:result.removed}}));refreshProducts(projectId,true);const n=result.restored.length+result.removed.length;setToast(n===1?'Undone: 1 file is back as it was.':`Undone: ${n} files are back as they were.`);})
      .catch(error=>setToast(String(error?.message||error).replace(/^Error invoking remote method '[^']+': (Error: )?/,'')));
  }
  // Retry one failed or blocked task from its run card (main/team/team-service.ts prepareRetry). The
  // main process checks the tools and Teams reservations first; { ok:false, reason } means nothing started.
  async function retryTask(messageId,run,taskId,opts={}){
    const team=window.orqestra?.team;if(!team?.retry){setToast('Retry works in the installed app.');return {ok:false,message:'Retry works in the installed app.'};}
    if(retrying)return {ok:false,message:'A retry is already starting.'};
    if([...teamRuns.current.values()].some(r=>r.projectId===project.id))return {ok:false,message:'The team is already working in this project. Wait for it or stop it.'};
    const projectId=project.id;setRetrying(run.id);
    teamRuns.current.set(run.id,{projectId,messageId});
    try{const result=await team.retry({runId:run.id,projectId,taskId,agents:teamAgents(graph,chatProviders),modelsOff:modelsOffFor(projectId),...(opts.switchTo?{switchTo:opts.switchTo}:{})});if(!result||result.ok===false)teamRuns.current.delete(run.id);return result;}
    catch(error){teamRuns.current.delete(run.id);throw error;}
    finally{setRetrying(null);}
  }
  function focusComposer(){setTimeout(()=>{const box=document.querySelector('textarea[aria-label="Message your Manager"]');if(box){box.focus();box.setSelectionRange(box.value.length,box.value.length);}},0);}
  function recoveryFor(m){return {routeRequest:{projectId:project.id,runId:m.run.id,agents:teamAgents(graph,chatProviders)},busy:Boolean(retrying)||Boolean(runningTeam),providerReady:p=>readyProviders(chatProviders).some(s=>s.provider===p),onSignIn:p=>{setAccountsFocus({provider:p});setPage('accounts');},onRecheck:()=>{void refreshProviders(true);},onConfigure:(agentId,role)=>{const node=agentId&&graph.nodes.find(n=>n.id===agentId);if(node){setDialog({kind:'edit',node:node.id});return;}const sameRole=graph.nodes.find(n=>n.role===role);if(sameRole){setDialog({kind:'edit',node:sameRole.id});return;}setPage('project');setView('split');setToast(`Add an agent with the role ${role} in the team tree, then retry.`);},onRetry:(taskId,opts)=>retryTask(m.id,m.run,taskId,opts),onTellManager:text=>{setInput(text);},onAccess:()=>setDialog({kind:'project-access',projectId:project.id})};}
  // After Work directly fetched the material: the team writes the result from the project folder, reviewed by every AI.
  function continueWithTeam(m){
    const i=project.messages.findIndex(x=>x.id===m.id);const asked=[...project.messages.slice(0,i)].reverse().find(x=>x.kind==='user')?.text||'';
    sendLive(`Use the files that are now in the project folder (fetched in the step before). ${asked}\n\nMake a plan for the team that writes the result as a file, and set "panel": true on the task that writes it, so every connected AI reviews it until all approve.`,project.messages,[],{team:true});
  }
  // Live Sync phase 3 (Manager Bridge): in a shared project the newest plan is registered as planned work
  // and checked against teammates' planned and active tasks before it is assigned (main/teams/task-registry.ts).
  // A reserved file blocks Start; a shared file or work area is shown for review. Solo projects skip this.
  // The plan as it starts: the open requirements kept, and a dependency on an earlier round's task checked (resolveDependencies).
  const earlierRuns=m=>{const i=project.messages.findIndex(x=>x.id===m.id);return project.messages.slice(0,i<0?project.messages.length:i).filter(x=>x.kind==='team'&&x.run).map(x=>x.run);};
  const keptPlan=(m,plan)=>{const kept=keepRequirements(plan,requirementsFor(project.messages,m.id));return {...kept,plan:resolveDependencies(kept.plan,earlierRuns(m)).plan};};
  const planOfMessage=m=>!m||m.kind==='user'?null:m.planning?.status==='done'?keptPlan(m,m.planning.plan).plan:m.status==='done'&&!m.readOnly?keptPlan(m,parsePlan(m.text||'').plan).plan:null;
  // queued: check the part of a plan that waits for a teammate's files (its own run id, its answer in m.queued).
  function checkCoordination(projectId,messageId,plan,queued=null){
    const teams=window.orqestra?.teams;if(!teams?.checkPlan||!plan)return;
    const put=(m,c)=>queued?(m.queued?{...m,queued:{...m.queued,coordination:c(m.queued.coordination)}}:m):{...m,coordination:c(m.coordination)};
    patchMessage(projectId,messageId,m=>put(m,c=>({...(c||{}),checking:true})));
    teams.checkPlan({runId:queued?queued.runId:planRunId(messageId),projectId,plan})
      .then(result=>patchMessage(projectId,messageId,m=>put(m,()=>({checking:false,result,at:Date.now()}))))
      .catch(error=>patchMessage(projectId,messageId,m=>put(m,()=>({checking:false,at:Date.now(),result:{kind:'unavailable',advice:['wait'],message:String(error?.message||error).replace(/^Error invoking remote method '[^']+': (Error: )?/,'')}}))));
  }
  function replanAroundTeam(result){if(replying[project.id])return;if(!toolReady){setToast(aiNote||'Connect the Manager to Claude Code, Codex, Gemini, Copilot or Kimi first.');return;}sendLive(`Change the plan so it does not overlap my teammates' work. ${result?.message||''} Keep the same goal; move the overlapping work to other files or to later, or leave it to them.`);}
  const coordChecked=useRef(new Set());
  const lastPlanMessage=linkedTeam&&!general?[...project.messages].reverse().find(m=>m.kind!=='user'&&m.kind!=='team'&&m.kind!=='teamInfo'):null;
  useEffect(()=>{
    const m=lastPlanMessage;if(!m||m.planStarted||coordChecked.current.has(m.id))return;
    const plan=planOfMessage(m);if(!plan)return;
    coordChecked.current.add(m.id);checkCoordination(project.id,m.id,plan);
  },[project.id,lastPlanMessage?.id,lastPlanMessage?.status,lastPlanMessage?.planning?.status]);
  // A teammate's reservation or plan changed (the bridge re-read the register): check the waiting plan again.
  // Waiting for a teammate needs nobody: the plan (or its waiting part) is checked again when the register changes,
  // when this project's run ends, and every 30 s while something waits (one small request, only while waiting).
  const teamWorkKey=linkedTeam?[...(linkedTeam.project.reservations||[]).map(r=>r.id),...(linkedTeam.project.registry||[]).map(r=>`${r.id}:${r.status}`)].join(','):'';
  const queuedMessage=linkedTeam&&!general?project.messages.find(m=>m.queued&&!m.queued.started&&!m.queued.dropped&&(m.queued.tries||0)<3):null;
  const teamBusyHere=project.messages.some(m=>m.kind==='team'&&m.run?.status==='running');
  const [waitTick,setWaitTick]=useState(0);
  const waitingNow=Boolean(linkedTeam&&!general&&((lastPlanMessage&&!lastPlanMessage.planStarted&&lastPlanMessage.coordination?.result?.kind==='blocked')||(queuedMessage&&!teamBusyHere)));
  useEffect(()=>{if(!waitingNow)return;const t=setInterval(()=>setWaitTick(n=>n+1),30000);return ()=>clearInterval(t);},[waitingNow]);
  useEffect(()=>{
    const m=lastPlanMessage;if(!m||m.planStarted||!m.coordination?.result||m.coordination.checking)return;
    if(!['blocked','warn'].includes(m.coordination.result.kind))return;
    const plan=planOfMessage(m);if(plan)checkCoordination(project.id,m.id,plan);
  },[teamWorkKey,waitTick]);
  useEffect(()=>{
    const m=queuedMessage;if(!m||teamBusyHere||m.queued.coordination?.checking)return;
    checkCoordination(project.id,m.id,m.queued.plan,m.queued);
  },[queuedMessage?.id,teamWorkKey,waitTick,teamBusyHere]);
  // The waiting part starts by itself once nothing holds its files and this project's own run has ended.
  useEffect(()=>{
    const m=queuedMessage;if(!m||teamBusyHere||project.autoStart===false)return;
    const r=m.queued.coordination?.result;if(!r||m.queued.coordination.checking)return;
    const split=splitForCoordination(m.queued.plan,r);
    if(split.now&&!split.later)startPlan(m.id,split.now,{queued:true});
  },[queuedMessage?.id,queuedMessage?.queued?.coordination?.result,teamBusyHere,project.autoStart]);
  // "Start plans automatically" (per project): a finished plan starts at once, without clicking Start.
  // In a shared project only when the register found nothing in the way (an overlap needs a person).
  // Phase 5 (Deterministic Orchestration): when a run ends with new decision points, the Manager is asked once about
  // them all, with the compact project status; the same blocker never asks again (pendingDecisions, live-chat.mjs).
  // Phase 6: specialists' questions become cards in the Manager chat (no model call); after a restart the open ones come
  // back from the main process. An answer goes to the tasks that asked it (team:answer).
  useEffect(()=>{if(general||!withQuestionCards(project.messages))return;const projectId=project.id;setProjects(ps=>ps.map(p=>{if(p.id!==projectId)return p;const next=withQuestionCards(p.messages);return next?{...p,messages:next}:p;}));},[project.id,project.messages.length,project.messages.map(m=>(m.run?.questions||[]).map(q=>`${q.key}:${q.askers?.length||0}`).join('|')).join(',')]);
  useEffect(()=>{if(general||!window.orqestra?.team?.questions)return;window.orqestra.team.questions(project.id).then(list=>{if(!Array.isArray(list)||!list.length)return;setProjects(ps=>ps.map(p=>{if(p.id!==project.id)return p;const next=withQuestionCards(p.messages,list);return next?{...p,messages:next}:p;}));}).catch(()=>{});},[project.id]);
  function answerAgent(card,answer){const projectId=project.id;const mark=(note)=>setProjects(ps=>ps.map(p=>p.id!==projectId?p:{...p,messages:p.messages.map(x=>x.id===card.id?{...x,answered:{text:answer,...(note?{note}:{})}}:x)}));mark();if(card.runId&&!teamRuns.current.has(card.runId)){const msg=project.messages.find(x=>x.kind==='team'&&x.run?.id===card.runId);if(msg)teamRuns.current.set(card.runId,{projectId,messageId:msg.id});}window.orqestra?.team?.answer?.({projectId,key:card.key,answer,agents:teamAgents(graph,chatProviders),modelsOff:modelsOffFor(projectId)}).then(r=>{if(r?.status==='waiting')mark(r.reason?.title||'Saved; the tasks wait.');else if(r?.status==='already')mark('Already answered.');else if(r?.status==='nothing')mark('Saved. No task was waiting for this answer; Retry the task to use it.');else if(r?.status==='resumed'&&Array.isArray(r.ids)&&!r.ids.length)mark('Saved. No task was waiting for this answer; Retry the task to use it.');}).catch(e=>{setToast(String(e?.message||e).replace(/^Error invoking remote method '[^']+': (Error: )?/,''));});}
  function changeAgentDecision(card,action,answer){const projectId=project.id;if(card.runId&&!teamRuns.current.has(card.runId)){const msg=project.messages.find(x=>x.kind==='team'&&x.run?.id===card.runId);if(msg)teamRuns.current.set(card.runId,{projectId,messageId:msg.id});}window.orqestra?.team?.changeDecision?.({projectId,key:card.key,action,...(answer?{answer}:{})}).then(()=>setProjects(ps=>ps.map(p=>p.id!==projectId?p:{...p,messages:p.messages.map(x=>x.id!==card.id?x:action==='revoke'?{...x,revoked:true}:{...x,revoked:false,answered:{text:answer,note:'Changed; tasks that need it from now on use this answer.'}})}))).then(()=>{if(action==='replace')return window.orqestra?.team?.answer?.({projectId,key:card.key,answer,agents:teamAgents(graph,chatProviders),modelsOff:modelsOffFor(projectId)});}).catch(e=>setToast(String(e?.message||e).replace(/^Error invoking remote method '[^']+': (Error: )?/,'')));}
  const decisionsSent=useRef(new Set());
  useEffect(()=>{
    if(general||replying[project.id]||!toolReady)return;
    const m=project.messages.at(-1);if(!m||m.kind!=='team'||!m.run)return;
    if(m.run.tasks?.some(t=>t.reason?.kind==="usage_limit"))return;
    const pending=pendingDecisions(m.run,project.messages.flatMap(x=>x.run?.askedDecisions||[]));if(!pending.length||!autoDecisionAllowed(project.messages))return;
    const once=`${project.id}:${m.run.id}:${pending.map(d=>d.key).join(',')}`;if(decisionsSent.current.has(once))return;
    decisionsSent.current.add(once);
    const keys=pending.map(d=>d.key);
    // A decision request plans again, so it counts as one of the chain's re-plans and shares its budget (§4.4).
    const rec=autoRecovery(m.run);if(rec.why==='replans'||rec.why==='budget')return;
    sendLive(decisionMessage(m.run,pending),project.messages.map(x=>x.id===m.id?{...x,run:{...markDecisionsAsked(x.run,keys),autoReplan:'decision'}}:x),[],{codexOnly:m.run.codexOnly,team:true,auto:'decision',...(rec.replan?{requirements:rec.requirements,chain:rec.chain}:{})});
  },[project.id,project.messages.length,project.messages.at(-1)?.run?.status,project.messages.at(-1)?.run?.decisions?.length,replying[project.id],toolReady]);
  // Automatic re-planning (unified-conversation-plan §4.4): a run this window saw working that failed, or finished
  // with work nobody verified, goes back to the Manager with its open requirements, without the person. Bounded by
  // autoRecovery (two re-plans and one request budget per chain, never after Stop or for a problem only the person
  // can solve). A decision request (above) goes first; the run is marked so a restart never re-plans old history.
  const seenRunning=useRef(new Set());const replanSent=useRef(new Set());
  useEffect(()=>{
    const m=project.messages.at(-1);if(!m||m.kind!=='team'||!m.run)return;
    if(m.run.status==='running'){seenRunning.current.add(m.run.id);return;}
    if(general||replying[project.id]||!toolReady||m.run.autoReplan||!seenRunning.current.has(m.run.id)||replanSent.current.has(m.run.id))return;
    if(pendingDecisions(m.run,project.messages.flatMap(x=>x.run?.askedDecisions||[])).length&&autoDecisionAllowed(project.messages))return;
    if(m.run.tasks?.some(t=>t.reason?.kind==="usage_limit"))return;
    const rec=autoRecovery(m.run);const projectId=project.id;
    if(!rec.replan){if(['person','replans','budget'].includes(rec.why))setProjects(ps=>ps.map(p=>p.id!==projectId?p:{...p,messages:p.messages.map(x=>x.id===m.id?{...x,run:{...x.run,autoReplan:{stopped:rec.why,...(rec.task?{task:rec.task}:{})}}}:x)}));return;}
    replanSent.current.add(m.run.id);
    sendLive(replanMessage(m.run,project.messages.flatMap(x=>x.kind==='team'&&x.run&&x.run.id!==m.run.id?runFiles(x.run):[])),project.messages.map(x=>x.id===m.id?{...x,run:{...markDecisionsAsked(x.run,(x.run.decisions||[]).map(d=>d.key)),autoReplan:'sent'}}:x),[],{team:true,codexOnly:m.run.codexOnly,requirements:rec.requirements,chain:rec.chain,auto:'replan'});
  },[project.id,project.messages.length,project.messages.at(-1)?.run?.status,replying[project.id],toolReady]);
  const autoStarted=useRef(new Set());
  useEffect(()=>{
    if(project.autoStart===false||general)return;
    const m=project.messages.at(-1);if(!m||m.kind==='user'||m.planStarted||autoStarted.current.has(m.id))return;
    const plan=planOfMessage(m);
    if(!plan)return;
    if(!linkedTeam){autoStarted.current.add(m.id);startPlan(m.id,plan);return;}
    // Shared project: what nothing holds starts now, the rest waits for the teammate and starts by itself (splitForCoordination).
    const split=splitForCoordination(plan,m.coordination?.result);if(!split.now)return;
    autoStarted.current.add(m.id);startPlan(m.id,split.now,split.later?{queue:{plan:split.later,waitingFor:split.waitingFor}}:{});
  },[project.messages.length,project.messages.at(-1)?.status,project.messages.at(-1)?.planning?.status,project.messages.at(-1)?.coordination?.result?.kind,project.autoStart]);
  function planControls(msg, plan){
    const codexOnly=codexOnlyOf(msg);
    const tools=forTeam(chatProviders,aiSettings).filter(s=>!codexOnly||s.provider==="codex");
    const shaped=teamForPlan(graph,plan,tools,i=>"preview"+i);
    return {
      codexOnly,
      // The customer app offers no Codex (providers/customer.ts), so it has no "Codex only" and shows a shorter route.
      ...(flavor.commercial?{customer:true}:{onCodexOnly:on=>patchMessage(project.id,msg.id,m=>({...m,codexOnly:on}))}),
      plannedBy:[msg.planning?.plannerName || 'Manager', msg.planning?.tool || msg.providerName || msg.provider].filter(Boolean).join(' · '),
      refused:msg.startRefused||null,
      preview:{projectId:project.id,runId:planRunId(msg.id),plan:shaped.plan,codexOnly,modelsOff:modelsOffFor(project.id),mode:aiSettings.teamSize||"auto",
        agents:teamAgents(shaped.graph,chatProviders),panelTools:readyProviders(tools).map(s=>s.provider)}
    };
  }
  // The plan's work in the cloud: queued in the account's database and followed from there, so it goes on with
  // the window closed and shows on every device signed in to the account (CloudRun.jsx).
  function startCloudPlan(assistantId,plan){
    const api=window.orqestra?.cloud;const projectId=project.id;
    if(!api){setToast('Cloud work needs an Orqestra account.');return;}
    const source=project.messages.find(m=>m.id===assistantId);
    const chain=startChain(chainFor(project.messages,assistantId),planRunId(assistantId),source);
    const messageId=id();
    patchProject({messages:project.messages.map(m=>m.id===assistantId?{...m,planStarted:messageId,startRefused:undefined}:m)});
    api.start({projectId,goal:cloudGoal(plan),budgetMicros:cloudBudget(CHAIN_MICROS,chain.spentMicros)}).then(runId=>{
      setProjects(ps=>ps.map(p=>p.id!==projectId?p:{...p,messages:[...p.messages,{id:messageId,kind:'cloud',cloud:{runId,startedAt:Date.now()}}]}));
    }).catch(error=>{
      // The reason stays on the plan card (a toast was gone in seconds and left only a Start that failed again).
      const said=String(error?.message||error).replace(/^Error invoking remote method '[^']+': (Error: )?/,'').slice(0,400);
      setProjects(ps=>ps.map(p=>p.id!==projectId?p:{...p,messages:p.messages.map(m=>m.id===assistantId?{...m,planStarted:undefined,startRefused:said}:m)}));
    });
  }
  // opts.queue: the part of the plan that waits for a teammate (kept on the plan message, started later with queued).
  // opts.queued: this start is that waiting part; it has its own run id, so the first part's reservations stay apart.
  function startPlan(assistantId,plan,opts={}){
    if(tabElsewhere)return;
    if(flavor.commercial&&runsOn(project,cloudDefaults)==='cloud'&&window.orqestra?.cloud){startCloudPlan(assistantId,plan);return;}
    const team=window.orqestra?.team;if(!team){setToast('Team runs work in the installed app.');return;}
    if([...teamRuns.current.values()].some(r=>r.projectId===project.id)){setToast('The team is already working in this project.');return;}
    // A stable run id per approved plan: retrying a start that was refused reuses it, so a
    // coordinated start can never hold two reservations for the same plan.
    const source=project.messages.find(m=>m.id===assistantId);
    const runId=opts.queued&&source?.queued?source.queued.runId:planRunId(assistantId);const messageId=id();const projectId=project.id;
    // One budget for the chain: earlier rounds, this plan's own planning, the run, its reviews and its tests (startChain).
    const chain=startChain(chainFor(project.messages,assistantId),runId,source);const mark=m=>opts.queued?{...m,queued:{...m.queued,started:runId}}:{...m,planStarted:runId,...(opts.queue?{queued:{plan:opts.queue.plan,waitingFor:opts.queue.waitingFor||[],runId:`${runId.slice(0,96)}-q`}}:{})};
    patchProject({messages:[...project.messages.map(m=>m.id===assistantId?mark(m):m),{id:messageId,kind:'team',runId,run:{...newTeamRun(runId,plan,Date.now(),null,planningUsage(source),chain),codexOnly:codexOnlyOf(source)}}]});
    teamRuns.current.set(runId,{projectId,messageId});
    // A refused or failed start ran nothing: the plan can be started again (retry) or changed.
    const notStarted=(summary)=>{teamRuns.current.delete(runId);updateTeamRun(projectId,messageId,run=>applyTeamEvent(run,{type:'run-finished',status:'failed',summary,files:[],calls:0,usage:null}));setProjects(ps=>ps.map(p=>p.id!==projectId?p:{...p,messages:p.messages.map(m=>m.id!==assistantId?m:opts.queued?{...m,queued:{...m.queued,started:undefined,tries:(m.queued.tries||0)+1,coordination:undefined}}:{...m,planStarted:undefined})}));};
    // Refused by coordination (Live Sync phase 3): the plan card shows the register's answer again.
    // The team for this work: the agents the plan names are added, ones the app made earlier and this work does not need go.
    const shaped=teamForPlan(graph,plan,forTeam(chatProviders,aiSettings).filter(s=>!codexOnlyOf(source)||s.provider==="codex"));const runGraph={...shaped.graph,nodes:shaped.graph.nodes.map(n=>shaped.added.includes(n.id)?withAgentKey(n,projectId):n)};const runPlan=shaped.plan;
    if(shaped.added.length||shaped.removed.length){const at=arrangeTree(runGraph);const placed={...runGraph,nodes:runGraph.nodes.map(n=>at[n.id]?{...n,...at[n.id]}:n)};saveProfileEdits(graph,placed);const change=teamChangeText(graph,placed,runPlan);const info=change?{id:id(),kind:'teamInfo',infoType:'team',text:change}:null;setProjects(ps=>ps.map(p=>{if(p.id!==projectId)return p;const at=p.messages.findIndex(m=>m.id===messageId);const messages=info&&at>=0?[...p.messages.slice(0,at),info,...p.messages.slice(at)]:p.messages;return {...p,graph:placed,teamBuilt:true,messages};}));setFitKey(k=>k+1);}
    team.start({codexOnly:codexOnlyOf(source),runId,projectId,plan:about(projectId)?{...runPlan,rules:[...(runPlan.rules||[]),about(projectId)]}:runPlan,mode:aiSettings.teamSize||'auto',...(chain.spentCalls?{spentCalls:chain.spentCalls}:{}),budget:{maxMicros:CHAIN_MICROS,spentMicros:chain.spentMicros},agents:teamAgents(runGraph,chatProviders),modelsOff:modelsOffFor(projectId),panelTools:readyProviders(forTeam(chatProviders,aiSettings)).map(s=>s.provider),routing:flavor.commercial?'automatic':aiSettings.mode,toolModels:Object.fromEntries(readyProviders(chatProviders).map(s=>[s.provider,(s.models||[]).map(m=>({id:m.id,efforts:m.efforts||[]}))]))}).then(result=>{if(result&&result.ok===false){notStarted(`${result.message} (Nothing was started; press Start on the plan to try again.)`);if(linkedTeam&&!opts.queued)checkCoordination(projectId,assistantId,runPlan);}}).catch(error=>notStarted(String(error?.message||error).replace(/^Error invoking remote method '[^']+': (Error: )?/,'')));
  }
  const runningTeam=[...project.messages].reverse().find(m=>m.kind==='team'&&m.run?.status==='running');
  // What still runs in this chat (chats.mjs chatWork): the Stop button in the message box stops all of it, as in other AI
  // chats; the cards in the chat have no Stop of their own.
  const stoppable=chatWork(project.messages,replying[project.id]);
  function stopChatWork(){const api=window.orqestra;
    if(stoppable.reply)void Promise.resolve(api?.chat?.stop?.(stoppable.reply)).catch(()=>{});
    for(const r of stoppable.plans)void Promise.resolve(api?.team?.stopPlan?.(r)).catch(()=>{});
    for(const r of stoppable.runs)void Promise.resolve(api?.team?.stop?.(r)).catch(()=>{});}
  const planningNow=project.messages.find(m=>m.planning?.status==='running');
  const liveActivity=runningTeam?nodeActivity(runningTeam.run):null;
  // A reviewer at work shows as working in the tree too (the run's tasks name only their authors).
  const reviewing=Object.fromEntries(Object.entries(liveActivity||{}).filter(([,a])=>a.kind==='review').map(([nid])=>[nid,'reviewing']));
  const liveStates=runningTeam||planningNow?{...reviewing,...(runningTeam?nodeStates(runningTeam.run):{}),...(planningNow?{[planningNow.planning.plannerId]:'planning'}:{})}:null;
  const aiTools=teamTools(forTeam(chatProviders,aiSettings));
  const aiOn=treeView==='ai'&&hasAIView(graph,aiTools);
  // Shared work (WorkPulse.jsx): who works in this project, in which colour. This computer counts as working from the message sent until the run is done.
  const meBusy=replying[project.id]||runningTeam||planningNow?{title:runningTeam?.run?.title||String([...project.messages].reverse().find(m=>m.role==='user')?.text||'').slice(0,40)}:null;
  const work=useWork({view:teamsView,linked:linkedTeam,busy:meBusy});
  const myWorkLinks=Boolean(liveStates&&Object.values(liveStates).some(isWorking));
  const PANEL_NAME={'panel-claude':'Claude reviewer','panel-codex':'Codex reviewer','panel-gemini':'Gemini reviewer'};
  const nameOf=nodeId=>graph.nodes.find(n=>n.id===nodeId)?.name||PANEL_NAME[nodeId]||'an agent no longer in the tree';
  const productInfo=productsByProject[project.id]||{host:null,products:[]};
  const placedProducts=placeProducts(mergeProducts(productInfo.products,project.messages).map(p=>({...p,projectId:project.id,...(p.kind==='app'?{app:appsByProject[project.id]?.[p.id]||null}:{})})),project.messages,graph,project.productPos||{}).map(p=>({...p,problems:problemsFor(p,previewProblems[project.id]),progress:productProgress(p,project.messages)}));
  const treePeople=peopleFor({linked:linkedTeam,selfName:(teamsView?.status==='signed_in'&&(teamsView.displayName||teamsView.username))||(profileName&&profileName!=='My workspace'?profileName:'You'),selfId:teamsView?.status==='signed_in'?teamsView.userId:null,selfPresence:teamsView?.status!=='signed_in'?'none':teamsView.myStatus?.state==='away'?'away':'online',status:uid=>memberStatus(teamsView,linkedTeam?.project.id,uid),label:m=>memberLabel(teamsView,m),busy:isRunning(project)});
  // Tidy the tree in one step (tree-layout.mjs). Only places change, so it also works while the team runs, and Undo brings the old places back.
  const [fitKey,setFitKey]=useState(0);
  function arrangeTeam(){const at=arrangeTree(graph);/* Shared project: the bridge and each teammate's tree go back to their places beside my Manager. */const teamPos=linkedTeam?{}:project.teamPos;setHistory(h=>[...h.slice(-29),clone(graph)]);patchProject({graph:{...graph,nodes:graph.nodes.map(n=>at[n.id]?{...n,...at[n.id]}:n)},productPos:{},...(linkedTeam?{teamPos}:{})});setFitKey(k=>k+1);}
  function askToEdit(product,picked,request){if(replying[project.id]){setToast('Wait for the Manager to finish its reply.');return;}if(!toolReady){setToast(aiNote||'Connect the Manager to Claude Code, Codex, Gemini, Copilot or Kimi first.');return;}sendLive(editMessage(product,picked,request));setToast('The Manager got your change and will plan it.');}
  // Conversations (chats.mjs): not while a reply or the team is working here, so nothing lands in the wrong one.
  const busyHere=Boolean(activePermission)||Boolean(replying[project.id])||Boolean(runningTeam)||project.messages.some(m=>m.planning?.status==='running');
  // The sidebar's Chats are the Ask anything conversations, wherever you are in the app.
  const generalProject=projects.find(isGeneral);const generalChats=generalProject?chatList(generalProject):[];
  const newChatId=()=>`c${id()}`.replace(/[^A-Za-z0-9_-]/g,'').slice(0,40);
  function openGeneralChat(chatId){if(general){openChat(chatId);return;}if(replying[GENERAL_ID]&&generalProject&&chatId!==generalProject.chatId){setToast('Wait until the reply is done, then switch chats.');return;}setProjects(ps=>ps.map(p=>p.id===GENERAL_ID?switchChat(p,chatId):p));switchProject(GENERAL_ID);setView('chat');}
  // Export the open chat as Markdown; import chats from a file (0rqestra, or Claude's or ChatGPT's data export).
  function exportChat(){if(!project.messages.length){setToast('This chat is empty, so there is nothing to export.');return;}const title=chatTitle(project.messages,project.name);const text=chatToMarkdown(title,exportMessages(project.messages,teamRunText));const api=window.orqestra?.chat?.exportChat;if(!api||appInfo?.web){/* The web app has no save dialog (its shim answers "cancelled"): the browser downloads the file. */downloadText(document,URL,exportFileName(title),text);setToast(`Downloaded ${exportFileName(title)}`);return;}api(exportFileName(title),text).then(p=>{if(p)setToast(`Exported to ${p}`);}).catch(e=>setToast(String(e?.message||e).replace(/^Error invoking remote method '[^']+': (Error: )?/,'')));}
  // Chats brought in (from the Import chat dialog or a Markdown file): added under Chats in Ask anything; the first one opens.
  function addImported(parsed){const chats=toAppChats(parsed,id);const open=!replying[GENERAL_ID];setProjects(ps=>ps.map(p=>p.id===GENERAL_ID?(open?switchChat(addChats(p,chats),chats[0].id):addChats(p,chats)):p));if(open){switchProject(GENERAL_ID);setView('chat');}setDialog(null);setToast(`Imported ${chats.length} ${chats.length===1?'chat':'chats'}${parsed.source==='markdown'||parsed.source==='0rqestra'?'':` from ${parsed.source}`}${parsed.skipped?`. ${parsed.skipped} left out: too many or too large to keep in the app`:''}.`);}
  async function importChats(file){if(!file)return;try{if(file.size>300_000_000)throw new Error('The file is too large.');addImported(parseImport(await file.text(),file.name));}catch(e){setToast(`Nothing was imported: ${String(e?.message||e)}`);}}
  function newStandaloneChat(pinned=false){
    if(project.standaloneChat&&project.autoTitle&&!project.messages.length&&!pendingPermission.current&&!replying[project.id]&&!pendingFiles[project.id]?.length&&Boolean(project.pinned)===pinned){setPage('project');setDialog(null);setView('chat');focusComposer();return;}
    const p={...makeProject('New chat'),standaloneChat:true,autoTitle:true,pinned};
    setProjects(ps=>[...ps,p]);switchProject(p.id);setView('chat');setDialog(null);setInput('');setTimeout(()=>document.querySelector('.composer textarea')?.focus(),0);
  }
  function newGeneralChat(){newStandaloneChat(false);}
  // Actions in Ctrl+K, as in Linear and VS Code: type "settings", "dark" or "new" and press Enter.
  function paletteActions(){
    const dark=theme==='dark'||(theme==='system'&&Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches));
    return [
      {id:'new-chat',label:'New chat',icon:'plus',keys:shortcutLabel('newChat')},
      {id:'new-project',label:'New project',icon:'folder',words:'create start'},
      {id:'friends',label:'Friends',icon:'user',words:'people add friend'},
      {id:'agents',label:'Agents',icon:'robot',words:'saved'},
      {id:'settings',label:'Settings',icon:'settings',words:'preferences options account'},
      {id:'theme',label:dark?'Switch to light theme':'Switch to dark theme',icon:'sun',words:'appearance mode theme',to:dark?'light':'dark'},
      {id:'sidebar',label:navOpen?'Hide sidebar':'Show sidebar',icon:'panel',keys:shortcutLabel('sidebar')},
      {id:'help',label:'Help and keyboard shortcuts',icon:'info',words:'keys'},
    ];
  }
  function runAction(id){
    if(id==='new-chat')newGeneralChat();
    else if(id==='new-project')setDialog({kind:'new-project'});
    else if(id==='friends'){setFriendFocus(null);setPage('friends');}
    else if(id==='agents'){setAgentsFocus(null);setPage('agents');}
    else if(id==='settings')setShellDialog({kind:'settings',tab:'general'});
    else if(id==='theme')changeTheme(paletteActions().find(a=>a.id==='theme').to);
    else if(id==='sidebar')moveNav(o=>!o);
    else if(id==='help')setShellDialog({kind:'help'});
  }
  function deleteGeneralChat(chatId){if(general){deleteChat(chatId);return;}if(replying[GENERAL_ID]&&generalProject&&chatId===generalProject.chatId){setToast('Wait until the reply is done.');return;}setProjects(ps=>ps.map(p=>p.id===GENERAL_ID?removeChat(p,chatId,newChatId()):p));}
  function openChat(chatId){if(chatId===project.chatId){setPage('project');showChat();return;}if(busyHere){setToast('Wait until the Manager and the team are done, then switch chats.');return;}patchProject(switchChat(project,chatId));setPage('project');showChat();}
  function openSearchResult(result){
    const target=projects.find(p=>p.id===result.projectId);
    if(!target)return 'That project is no longer available.';
    if(result.kind==='chat'&&result.chatId!==target.chatId){
      if(replying[target.id]||isRunning(target)||target.messages.some(m=>m.planning?.status==='running'))return 'Wait until the Manager and the team are done, then switch chats.';
      setProjects(ps=>ps.map(p=>p.id===target.id?switchChat(p,result.chatId):p));
    }
    switchProject(target.id);if(isGeneral(target))setView('chat');else showChat();
    return true;
  }
  function deleteChat(chatId){if(busyHere&&chatId===project.chatId){setToast('Wait until the Manager and the team are done.');return;}patchProject(removeChat(project,chatId,`c${id()}`.replace(/[^A-Za-z0-9_-]/g,'').slice(0,40)));}
  // The sidebar, like Codex: Pinned, Projects and Recent, a search over all of them, and a pin on every row.
  const pinnedIds=new Set(generalProject?.pinnedChats||[]);
  const localProjects=projects.filter(p=>!isGeneral(p));
  const pinnedProjects=localProjects.filter(p=>p.pinned);const otherProjects=localProjects.filter(p=>!p.pinned&&!p.standaloneChat);const recentProjects=localProjects.filter(p=>!p.pinned&&p.standaloneChat).reverse();
  const shownChats=generalChats;
  const pinnedChats=shownChats.filter(c=>pinnedIds.has(c.id));const otherChats=shownChats.filter(c=>!pinnedIds.has(c.id));
  function togglePinChat(chatId){setProjects(ps=>ps.map(p=>{if(p.id!==GENERAL_ID)return p;const list=p.pinnedChats||[];return {...p,pinnedChats:list.includes(chatId)?list.filter(x=>x!==chatId):[chatId,...list].slice(0,30)};}));}
  function togglePinProject(id){setProjects(ps=>ps.map(p=>p.id===id?{...p,pinned:!p.pinned}:p));}
  const renderNavChat=c=><div key={c.id} className={`nav-chat ${c.current&&general&&page==='project'?'is-active':''}`}><button className="nav-chat-open" aria-current={c.current&&general&&page==='project'?'page':undefined} title={c.title} onClick={()=>openGeneralChat(c.id)}><span className="nav-chat-title">{c.title}</span><ChatState busy={c.current&&Boolean(replying[GENERAL_ID])} unread={unread[`${GENERAL_ID}:${c.id}`]}/></button><button className={`nav-row-pin ${pinnedIds.has(c.id)?'is-pinned':''}`} title={pinnedIds.has(c.id)?'Unpin':'Pin'} aria-label={`${pinnedIds.has(c.id)?'Unpin':'Pin'} ${c.title}`} onClick={()=>togglePinChat(c.id)}><Icon name="pin" size={13}/></button><button className="nav-chat-rename" title="Rename chat" aria-label={`Rename ${c.title}`} onClick={()=>setDialog({kind:'chat-rename',chatId:c.id,title:c.title})}><Icon name="edit" size={13}/></button><button className="nav-chat-remove" title="Delete this chat" aria-label={`Delete ${c.title}`} onClick={()=>deleteGeneralChat(c.id)}>×</button><ChatMenu title={c.title} pinned={pinnedIds.has(c.id)} Icon={Icon} onAction={kind=>kind==='pin'?togglePinChat(c.id):kind==='rename'?setDialog({kind:'chat-rename',chatId:c.id,title:c.title}):deleteGeneralChat(c.id)}/></div>;
  const sharedMarkFor=p=>{const link=teamLinkFor(teamsView,p.id);return link?sharedMark(teamsView,link.team,link.project.id):{};};
  const isShared=p=>{if(p.sharedProjectId)return true;const link=teamLinkFor(teamsView,p.id);return Boolean(link&&(link.team.members||[]).some(m=>m.userId!==teamsView?.userId));};
  const renderNavProject=p=><div key={p.id} className={`nav-project ${p.id===project.id&&page==='project'?'nav-project-current':''}`}><button className="project-button" aria-current={p.id===project.id&&page==='project'?'page':undefined} title={p.name} onClick={()=>{switchProject(p.id);setPage('project');if(p.standaloneChat)setView('chat');else showChat();}}><span className="project-color"/><span className="project-name">{p.name}</span>{isShared(p)&&<SharedMark {...sharedMarkFor(p)}/>}<ChatState busy={Boolean(replying[p.id])||isRunning(p)} unread={Object.keys(unread).some(k=>k.startsWith(`${p.id}:`))}/></button><button className={`nav-row-pin ${p.pinned?'is-pinned':''}`} title={p.pinned?'Unpin':'Pin'} aria-label={`${p.pinned?'Unpin':'Pin'} ${p.name}`} onClick={()=>togglePinProject(p.id)}><Icon name="pin" size={13}/></button><ProjectMenu project={p} link={teamLinkFor(teamsView,p.id)} Icon={Icon} web={Boolean(appInfo?.web)} onAction={kind=>projectAction(kind,p)}/></div>;
  function moveTeamBox(key,x,y){patchProject({teamPos:{...(project.teamPos||{}),[key]:{x,y}}});}
  function moveProduct(productId,x,y){patchProject({productPos:{...(project.productPos||{}),[productId]:{x,y}}});}
  function clearProblems(product){setPreviewProblems(all=>({...all,[project.id]:(all[project.id]||[]).filter(p=>!problemsFor(product,[p]).length)}));}
  function askToFix(product){if(replying[project.id]){setToast('Wait for the Manager to finish its reply.');return;}if(!toolReady){setToast(aiNote||'Connect the Manager to Claude Code, Codex, Gemini, Copilot or Kimi first.');return;}sendLive(fixMessage(product,product.problems));setToast('The Manager got the problems and will plan a fix.');}
  const previewed=previewId?placedProducts.find(p=>p.id===previewId)||null:null;
  useEffect(()=>{setPreviewId(null);setAgentPanelId(null);refreshProducts(project.id,false);const team=window.orqestra?.team;if(team?.appStatus)team.appStatus(project.id).then(map=>{if(map&&typeof map==='object')setAppsByProject(all=>({...all,[project.id]:{...(all[project.id]||{}),...map}}));}).catch(()=>{});},[project.id]);
  useEffect(()=>{const team=window.orqestra?.team;if(!team?.onAppEvent)return;team.onAppEvent(message=>{if(!message||typeof message.projectId!=='string'||typeof message.productId!=='string'||!message.status)return;setAppsByProject(all=>({...all,[message.projectId]:{...(all[message.projectId]||{}),[message.productId]:{host:message.host,status:message.status}}}));});},[]);
  // kind: what the preview shows it as (web, api, mobile-web, desktop); confirmed: the exact command the user confirmed for a desktop app.
  function startApp(product,kind,confirmed){const team=window.orqestra?.team;if(!team?.appStart){setToast('Apps run in the installed app.');return Promise.resolve(null);}return team.appStart({projectId:project.id,productId:product.id,kind,...(confirmed?{confirmed}:{})}).catch(error=>{setToast(String(error?.message||error).replace(/^Error invoking remote method '[^']+': (Error: )?/,''));return null;});}
  function stopApp(product){return window.orqestra?.team?.appStop?.({projectId:project.id,productId:product.id}).catch(()=>{});}
  useEffect(()=>{const team=window.orqestra?.team;if(!team?.onPreviewProblem)return;team.onPreviewProblem(message=>{const problem=readProblem(message);if(!problem||typeof message?.projectId!=='string')return;setPreviewProblems(all=>({...all,[message.projectId]:addProblem(all[message.projectId],problem)}));});},[]);
  // Work directly writes files itself (no team events): products are read again while it answers, when it is
  // done, and whenever the tree is opened, so a report it writes shows up and fills in.
  useEffect(()=>{if(!replying[project.id])return undefined;const t=setInterval(()=>refreshProducts(project.id,true),4000);return()=>{clearInterval(t);refreshProducts(project.id,true);};},[project.id,Boolean(replying[project.id])]);
  useEffect(()=>{if(view!=='chat')refreshProducts(project.id,false);},[view]);
  useEffect(()=>{const onFocus=()=>refreshProducts(project.id,false);window.addEventListener('focus',onFocus);return()=>window.removeEventListener('focus',onFocus);},[project.id]);
  // The product a run worked on, if its files make one.
  const productFor=run=>placedProducts.find(p=>run.tasks.some(t=>[...(t.deliverables||[]),...(t.files||[]).map(f=>f.path)].some(f=>p.files.includes(f))));
  function openProduct(productId){setPreviewId(productId);setView('split');}
  function closePreview(){setPreviewId(null);}
  const splitFits=!narrow&&(!panelsWidth||fitsSplit(panelsWidth));
  const shown=shownView(view,{hasTree:true,containerWidth:panelsWidth||Infinity,narrow,chatFirst:general||touchOnly()});
  autoPreviewSlot.current=shown==='split'&&!previewId&&!general?project.id:null;
  // Chats has the Orchestra too (Circle and Row, from what really happened); the classic tree is for building a project's team.
  const panelShown=panelFor(panelView,{general});
  // Working together from the project tree (docs/project-view-plan.md, phase 4): every action is a real one.
  const plainError=e=>new Error(String(e?.message||e).replace(/^Error invoking remote method '[^']+': (Error: )?/,''));
  const treeCollab={
    shared:Boolean(linkedTeam&&window.orqestra?.teams),
    canAsk:agentId=>{const node=graph.nodes.find(n=>n.id===agentId);return Boolean(node&&isRealAgent(node)&&!runningTeam&&window.orqestra?.team?.direct);},
    onMessage:async(person,text,about)=>{
      if(!linkedTeam)return false;const body=addressed(person?.name,text,about);if(!body)throw new Error('Write a message of at most 4,000 characters.');
      try{const v=await window.orqestra.teams.sendMessage(linkedTeam.project.id,body);if(v)setTeamsView(v);}catch(e){throw plainError(e);}
      return `Sent to the group chat of ${linkedTeam.team.name}.`;
    },
    onTask:async(person,text)=>{
      if(!linkedTeam||!person)return false;const title=taskTitle(text);if(!title)throw new Error('Write a task title of at most 200 characters.');
      try{const v=await window.orqestra.teams.checklist.add(linkedTeam.project.id,{title,assigneeId:person.personId});if(v)setTeamsView(v);}catch(e){throw plainError(e);}
      return `Added to the shared tasks, held by ${person.you?'you':person.name}.`;
    },
    onAsk:(agentId,text)=>askAgent(agentId,text)?'Sent. The request and its result show in the chat.':false,
    onChat:w=>{setInput(cur=>{const head=chatAddress(w);return cur.startsWith('To ')||!cur.trim()?head:`${head}${cur}`;});if(shown==='tree')setView('split');focusComposer();},
  };
  const chatPx=panelsWidth?chatWidth(chatRatio,panelsWidth):0;
  const chatShare=panelsWidth>DIVIDER?Math.round(chatPx/(panelsWidth-DIVIDER)*100):Math.round(chatRatio*100);
  // Show a hidden pane again. A split that cannot fit the window shows that pane alone instead.
  function showChat(){setView(splitFits?'split':'chat');}
  function showTree(){setView(splitFits?'split':'tree');}
  function panelsLeft(){const el=panelsEl.current;const rect=el.getBoundingClientRect();return rect.left+(parseFloat(getComputedStyle(el).paddingLeft)||0);}
  // Dragging moves the chat's width straight on the element (no re-render per frame); the ratio is kept on release.
  function startResize(e){if(e.button!==0||!panelsEl.current||!panelsWidth)return;e.preventDefault();e.currentTarget.focus();e.currentTarget.setPointerCapture(e.pointerId);resizing.current={left:panelsLeft(),ratio:chatRatio};document.body.classList.add('pane-resizing');}
  function moveResize(e){const r=resizing.current;if(!r)return;r.ratio=ratioAt(e.clientX-r.left,panelsWidth);const px=chatWidth(r.ratio,panelsWidth);if(chatPanelEl.current){chatPanelEl.current.style.flexBasis=px+'px';chatPanelEl.current.style.width=px+'px';}e.currentTarget.setAttribute('aria-valuenow',String(Math.round(px/(panelsWidth-DIVIDER)*100)));}
  function endResize(){const r=resizing.current;if(!r)return;resizing.current=null;document.body.classList.remove('pane-resizing');setChatRatio(r.ratio);}
  function resizeKey(e){const next=ratioForKey(chatShare/100,e.key,e.shiftKey,panelsWidth);if(next===null)return;e.preventDefault();setChatRatio(next);}
  const selectedNode=graph.nodes.find(n=>n.id===selected);
  return <ImageGalleryProvider scope={`${project.id}:${project.chatId}`}><WorkMotion.Provider value={workAnimated}><WorkAnnouncer text={work.said}/><AvatarsContext.Provider value={teamsView?.status==='signed_in'?teamsView.avatars||{}:{}}><div className={`application ${navOpen?'nav-open':'nav-closed'}`}>
    {searchOpen&&<SearchDialog projects={projects} actions={paletteActions()} Icon={Icon} onOpen={openSearchResult} onAction={runAction} onClose={()=>setSearchOpen(false)}/>}
    {navOpen&&<aside className="navigation nav-simple" aria-label="Workspace navigation" onClick={narrow?e=>{if(e.target.closest?.('.nav-chat-open,.project-button'))setNavOpen(false);}:undefined}><div className="nav-brand"><span className="nav-brand-name">Orqestra{flavor.dev&&<span className="dev-badge" title="Orqestra Dev: your own app with your AI subscriptions. The customer app is called Orqestra.">Dev</span>}</span><button className="icon-button nav-search-button" onClick={()=>setSearchOpen(true)} title={`Search chats, projects and actions (${shortcutLabel('search')})`} aria-label="Search chats, projects and actions" aria-haspopup="dialog" aria-expanded={searchOpen}><Icon name="search" size={16}/></button><button className="icon-button nav-collapse" onClick={()=>moveNav(false)} title={`Hide sidebar (${shortcutLabel('sidebar')})`} aria-label="Hide sidebar"><Icon name="panel"/></button></div><button className="nav-new-chat" title={`New chat (${shortcutLabel('newChat')})`} onClick={newGeneralChat}><span className="nav-new-icon"><Icon name="plus" size={15}/></span> New chat</button><button className="nav-new-chat nav-new-project" title="New project: name, where the files live, repository, friends and team" onClick={()=>setDialog({kind:'new-project'})}><span className="nav-new-icon"><Icon name="plus" size={15}/></span> New project</button><button className={`nav-item ${page==='friends'?'nav-item-active':''}`} aria-current={page==='friends'?'page':undefined} onClick={()=>{setFriendFocus(null);setPage('friends');}}><Icon name="user" size={17}/>
 Friends{(()=>{const c=teamsView?friendsTabCounts(teamsView):null;const n=c?c.requests+c.invites:0;return n>0?<span className="nav-invite-badge" aria-label={`${n} waiting for your answer`}
>{n}</span>:null;})()}</button><button className={`nav-item ${page==='agents'?'nav-item-active':''}`} aria-current={page==='agents'?'page':undefined} onClick={()=>{setAgentsFocus(null);setPage('agents');}}><Icon name="robot" size={17}/> Agents{profiles.length>0&&<span className="nav-count">{profiles.length}</span>}</button><div className="nav-scroll"><div className="nav-section-heading"><span className="nav-section-label">Pinned</span></div>{pinnedChats.length>0&&<div className="nav-pinned">{pinnedChats.map(renderNavChat)}</div>}<div className="project-list">{pinnedProjects.map(renderNavProject)}{pinnedChats.length===0&&pinnedProjects.length===0&&<p className="nav-empty">Pin a chat to keep it here.</p>}</div><div className="nav-section-heading nav-projects-heading"><button type="button" className="nav-section-toggle" aria-expanded={projectsOpen} aria-controls="nav-projects-list" onClick={()=>setProjectsOpen(!projectsOpen)}><span className="nav-section-label">Projects</span><Icon name="chevron" size={13} className={`nav-chevron ${projectsOpen?'is-open':''}`}/></button><button type="button" className="icon-button" title="Join with an invite link or code" aria-label="Join with an invite link or code" onClick={()=>setDialog({kind:'join-link'})}><Icon name="link" size={15}/></button><button type="button" className="icon-button" title="New project" aria-label="New project" onClick={()=>setDialog({kind:'new-project'})}><Icon name="plus" size={15}/></button></div><div className="project-list" id="nav-projects-list">{shownProjects(otherProjects,projectsOpen,page==='project'?project.id:null).map(renderNavProject)}{pinnedProjects.length===0&&otherProjects.length===0&&<button type="button" className="nav-empty nav-empty-button" onClick={()=>setDialog({kind:'new-project'})}>Start a project: a team builds apps, sites and more.</button>}</div>{(recentProjects.length>0||otherChats.length>0)&&<><div className="nav-section-heading"><span className="nav-section-label">Recent</span></div><div className="nav-chats">{recentProjects.map(renderNavProject)}{otherChats.map(renderNavChat)}</div></>}</div><div className="nav-bottom"><ProfileMenu avatar={avatar||(teamsView?.status==='signed_in'?teamsView.avatars?.[teamsView.userId]:null)||null} name={profileName} updates={updates} onSettings={tab=>setShellDialog({kind:'settings',tab})} onHelp={()=>setShellDialog({kind:'help'})} account={accountLabel(teamsView)} accountAvailable={Boolean(window.orqestra?.teams)&&teamsView?.status!=='unconfigured'} onSignOut={signOutAccount} onSignIn={()=>setGateOpen(true)} friendsWaiting={waitingCount(teamsView)} onPlan={flavor.commercial?()=>setPage('accounts'):null}/><UsageButton statuses={chatProviders} commercial={Boolean(flavor.commercial)} Icon={Icon} onAccounts={()=>setPage('accounts')}/></div></aside>}{narrow&&navOpen&&<div className="nav-scrim" aria-hidden="true" onClick={()=>moveNav(false)}/>}
    <header className="titlebar">
      <div className="brand">{!navOpen&&<><button className="icon-button" onClick={()=>moveNav(true)} title="Show sidebar" aria-label="Show sidebar"><Icon name="panel"/></button><span className="nav-brand-name">Orqestra{flavor.dev&&<span className="dev-badge">Dev</span>}</span></>}</div>
      {narrow&&page==='project'&&shown!=='split'&&<button type="button" className="title-pane-toggle" onClick={()=>movePanes(shown==='tree'?showChat:showTree)} title={shown==='tree'?'Show the Manager chat':general?'Show the Orchestra':'Show the team tree'} aria-label={shown==='tree'?'Show Chat':'Show Tree'}><Icon name={shown==='tree'?'chat':'tree'} size={15}/><span>{shown==='tree'?'Chat':'Tree'}</span></button>}
    </header>
    <div className="workspace">
      <main className={`main-area view-${page==='project'?shown:view} ${
page==='accounts'||page==='friends'||page==='agents'?'accounts-main':''}
 ${page==='friends'?'friends-main':''}`}>{connection&&<div className={`connection-notice is-${connection.level}`} role="status" aria-live="polite"><Icon name={connection.level==='offline'?'globe':'info'} size={15}/><span><strong>{connection.title}.</strong> {connection.text}</span></div>}{!connection&&webNewer&&!Object.values(replying).some(Boolean)&&<div className="connection-notice is-update" role="status" aria-live="polite"><Icon name="refresh" size={15}/><span><strong>Orqestra has been updated.</strong> Reload the page to use the new version. Your chats are kept.</span><button type="button" className="connection-notice-button" onClick={()=>window.location.reload()}>Reload</button><button type="button" className="connection-notice-close" title="Not now" aria-label="Not now" onClick={()=>setWebNewer(false)}><Icon name="close" size={13}/></button></div>}{
page==='agents'?<AgentsPage profiles={profiles} projects={projects.filter(p=>!isGeneral(p))} statuses={chatProviders} modelsOff={modelsOff} Icon={Icon} notify={setToast} onTest={testAgent} focusId={agentsFocus}
          onSaved={(saved,before)=>{keepProfile(saved);if(before?.id===saved.id&&before.role!==saved.role)setProjects(ps=>applyRoleChange(ps,saved.id,saved.role));}}
          onDeleted={p=>{setProjects(ps=>unlinkProfile(ps,p));setProfiles(list=>list.filter(x=>x.id!==p.id));}}
          onOpenProject={pid=>{if(!projects.some(p=>p.id===pid))return;switchProject(pid);setView('split');}} onBack={()=>setPage('project')}/>:page==='friends'?<FriendsPage focus={friendFocus} key={
teamsView?.userId||'signed-out'} view={teamsView} onView={setTeamsView} projects={projects.filter(p=>!isGeneral(p))} onCreateProject={createLinkedProject} onOpenProject={pid=>{if(!projects.some(p=>p.id===pid)){setToast('That project is no longer on this computer. Link your checkout again.');return;}switchProject(pid);setView('split');}} onBack={()=>setPage('project')} notify={setToast} />
:page==='accounts'?<AddAIPage projects={projects} sharedProjects={sharedProjectsOf(teamsView)} nodes={graph.nodes} chatTool={chatTarget?.provider||null} notify={setToast} onChanged={()=>refreshProviders(true)} onUseForManager={useToolForManager} onUseForAgent={useToolForAgent}
 backLabel={accountsFocus?'Back to the run':null} onBack={()=>{setPage('project');if(accountsFocus){setAccountsFocus(null);void refreshProviders(true);}}} focus={accountsFocus?.provider||null} onProvidersChanged={list=>setChatProviders(prev=>mergeStatuses(prev,list))} managerProvider={target.provider} agents={graph.nodes} flavor={flavor} aiSettings={aiSettings} onAISettings={changeAISettings}/>:<>
        <div className="project-header"><div><h1>{general?(generalChats.find(c=>c.current)?.title||'New chat'):project.name}</h1></div><div className="project-actions">{narrow&&project.messages.length>0&&<button type="button" className="icon-button chat-export" title="Export chat as Markdown" aria-label="Export chat" onClick={exportChat}><Icon name="download" size={16}/></button>}{linkedTeam&&<ProjectPeople people={projectPeople(teamsView,linkedTeam.team,linkedTeam.project.id)} onOpen={()=>projectAction('share',project)}/>}{!general&&<button type="button" className="button environment-button" onClick={()=>setDialog({kind:'environment',projectId:project.id})} aria-haspopup="dialog">Environment <span aria-hidden="true">⌄</span></button>}{!general&&linkedTeam?.project?.workspace?.kind==='managed'&&window.orqestra?.teams?.live&&<button type="button" className="button" onClick={()=>setDialog({kind:'project-live',projectId:project.id})}><Icon name="spark" size={14}/> Live</button>}{linkedTeam&&<button type="button" className="button group-chat-button" title={`Chat with ${linkedTeam.team.name} about this project`} onClick={()=>{setChecklistOpen(false);setBridgeOpen(true);markChatSeen(linkedTeam.project.id);}}><Icon name="chat" size={14}/> Group chat{(()=>{const n=unreadCount(teamsView,linkedTeam.project.id,chatSeen[linkedTeam.project.id]);return n>0?<span className="nav-invite-badge">{n}</span>:null;})()}</button>}{!saved&&<span className="save-state"><span className="unsaved-dot"/>Not saved</span>}</div></div>
        {!general&&<ProjectNotices project={project} waiting={linkedTeam?null:sharedWaiting(teamsView,project)} teamsApi={window.orqestra?.teams} notify={setToast} onTeamsView={setTeamsView}/>}
        <div className={`content-panels ${shown==='split'?'split-panels':''}`} ref={panelsRef}>
          {shown==='tree'&&<button type="button" className="pane-reveal pane-reveal-left" onClick={()=>movePanes(showChat)} title="Show the Manager chat" aria-label="Show Chat"><Icon name="chat" size={16}/><span>Show Chat</span></button>}
          {shown!=='tree'&&<section className={`chat-panel ${dropping?'is-dropping':''} ${project.messages.length===0?'is-empty':''} ${general?'is-general':''}`} onDragEnter={e=>{if(e.dataTransfer?.types?.includes('Files'))setDropping(true);}} onDragOver={e=>{if(e.dataTransfer?.types?.includes('Files')){e.preventDefault();setDropping(true);}}} onDragLeave={e=>{if(!e.currentTarget.contains(e.relatedTarget))setDropping(false);}} onDrop={e=>{setDropping(false);if(e.dataTransfer?.files?.length){e.preventDefault();void addFiles([...e.dataTransfer.files]);}}} id="manager-chat-panel" data-gallery-scope aria-label="Manager chat" ref={chatPanelEl} style={shown==='split'&&chatPx?{flexBasis:chatPx,width:chatPx}:undefined}>
            {(!narrow||chatTabs)&&<div className="panel-header chat-header-minimal"><div className="panel-heading"><div><strong>{general?'':'Manager'}</strong></div></div>{!general&&window.orqestra?.library&&<button className="checklist-tab" title="Workspace Library: the project's files" aria-pressed={libraryOpen} onClick={()=>{const toggle=()=>{setChecklistOpen(false);setBridgeOpen(false);setLibraryOpen(!libraryOpen);};if(libraryOpen)closeDrawer(toggle);else toggle();}}>Files</button>}{linkedTeam&&(()=>{const pr=checklistProgress(teamsView,linkedTeam.project.id);return <button className="checklist-tab" title="Shared checklist" aria-pressed={checklistOpen} onClick={()=>{const toggle=()=>{setBridgeOpen(false);setLibraryOpen(false);setChecklistOpen(!checklistOpen);};if(checklistOpen)closeDrawer(toggle);else toggle();}}>Checklist <span>{pr.done}/{pr.total}</span></button>;})()}{!narrow&&project.messages.length>0&&<button className="icon-button" title="Export chat as Markdown" aria-label="Export chat" onClick={exportChat}><Icon name="download" size={15}/></button>}{!general&&shown==='split'&&<button className="icon-button pane-expand" title="Expand chat" aria-label="Expand chat" onClick={()=>movePanes(()=>setView('chat'))}><Icon name="expand" size={15}/></button>}{!general&&shown==='chat'&&<button className="icon-button pane-expand" title="Show workspace" aria-label="Show workspace" onClick={()=>movePanes(showTree)}><Icon name="expand" size={15}/></button>}</div>}
            {dropping&&<div className="drop-overlay" aria-hidden="true"><Icon name="clip" size={30}/><strong>Drop files here to add them to the chat</strong><span>Images, PDFs and text files</span></div>}<div className="chat-scroll" ref={chatScroll} onScroll={onChatScroll} tabIndex={0} role="region" aria-label="Conversation">
              {project.messages.length===0?<div className="welcome welcome-hello"><ConductorFigure/><h2><span>{general||project.autoTitle?greeting(profileName):project.name}</span></h2>{aiWaiting&&window.orqestra?.chat&&<div className="connect-card"><div><strong>{aiWaiting.title}</strong><span>{aiWaiting.text}</span></div>{aiWaiting.button&&<button type="button" className="button primary-button" disabled={aiWaiting.action==='retry'&&providersLoading} onClick={()=>{if(aiWaiting.action==='retry')void refreshProviders(true);else setPage('accounts');}}>{aiWaiting.button}</button>}</div>}</div>:<div className="messages" ref={messagesList}>{shownFrom>0&&<button type="button" className="messages-earlier" onClick={showEarlier}>Show earlier messages</button>}{project.messages.slice(shownFrom).map(m=>m.kind==='agentQuestion'?<AgentQuestionCard key={m.id} m={m} busy={false} onAnswer={answerAgent} onChange={changeAgentDecision}/>:m.kind==='teamInfo'?<TeamInfoMessage key={m.id} m={m} Icon={Icon}/>:m.kind==='githubRepo'?<GithubRepoCard key={m.id} m={m} projectId={project.id} onChange={patch=>patchMessage(project.id,m.id,x=>({...x,...patch}))} onOpenLink={window.orqestra?.chat?.openLink?url=>window.orqestra.chat.openLink(url):null}/>:m.kind==='cloud'&&m.cloud?.runId?<CloudRunCard key={m.id} runId={m.cloud.runId} startedAt={m.cloud.startedAt} notify={setToast} onOpenLink={window.orqestra?.chat?.openLink?url=>window.orqestra.chat.openLink(url):null}/>:m.kind==='team'&&m.run?<TeamRunCard key={m.id} run={m.run} nameOf={nameOf} toolOf={nid=>graph.nodes.find(n=>n.id===nid)?.agent?.tool||null} onUndo={m.run.id===undoableRunId(project.messages)?()=>undoTeamRun(m.id,m.run):null} changes={reviewable?runChanges[m.run.id]:undefined} recovery={recoveryFor(m)} onReview={reviewable?()=>setDialog({kind:'run-review',projectId:project.id,runId:m.run.id}):null} onUsage={flavor.commercial?()=>setPage('accounts'):null} onDetails={window.orqestra?.access?.runDetails?()=>window.orqestra.access.runDetails(project.id,m.run.id):null} onPreview={productFor(m.run)?()=>openProduct(productFor(m.run).id):null} onGithubApprove={m.run.github?.state==='ask'&&window.orqestra?.access?.github?.approveRun?()=>window.orqestra.access.github.approveRun(project.id,m.run.id).then(ok=>{if(!ok)setToast('That run can no longer be published from here.');}).catch(e=>setToast(String(e?.message||e))):null} onOpenLink={window.orqestra?.chat?.openLink?url=>window.orqestra.chat.openLink(url):null} onPause={window.orqestra?.team?.pause?paused=>window.orqestra.team.pause(m.run.id,paused):null} onOpenFolder={appInfo?.web?null:()=>window.orqestra?.team?.openFolder(project.id)} onReplan={()=>{if(replying[project.id])return;if(!toolReady){setToast(aiNote||'Connect the Manager to Claude Code, Codex, Gemini, Copilot or Kimi first.');return;}sendLive(replanMessage(m.run,project.messages.flatMap(x=>x.kind==='team'&&x.run&&x.run.id!==m.run.id?runFiles(x.run):[])),project.messages.map(x=>x.id===m.id?{...x,run:{...markDecisionsAsked(x.run,(x.run.decisions||[]).map(d=>d.key)),autoReplan:'sent'}}:x),[],{team:true,codexOnly:m.run.codexOnly,requirements:outstandingRequirements(m.run),auto:'replan'});}}/>:m.kind==='assistant'?<AssistantMessage key={m.id} m={m} projectId={project.id} notify={setToast} Icon={Icon} who={general?null:'Manager'} onContinueTeam={general||busyHere?null:()=>continueWithTeam(m)} onShare={linkedTeam&&!m.readOnly&&m.status==='done'&&m.text?()=>{const body=parseRemember(m.text).text.trim().slice(0,4000);window.orqestra.teams.sendMessage(linkedTeam.project.id,body,'summary').then(v=>{if(v)setTeamsView(v);setToast(`Shared with ${linkedTeam.team.name}.`);}).catch(e=>setToast(String(e?.message||e).replace(/^Error invoking remote method '[^']+': (Error: )?/,'')));}:null} onRetry={m.id===project.messages[project.messages.length-1]?.id&&!replying[project.id]&&!m.readOnly?()=>retryReply(m.id):null} onAccounts={()=>{setPage('accounts');}} onAnswer={answerQuestion} busy={Boolean(replying[project.id])} renderPlan={(raw,msg)=>{const kept=keptPlan(msg,raw);const plan=kept.plan;return <PlanCard {...planControls(msg,plan)} kept={kept.added} plan={plan} coordination={linkedTeam?msg.coordination:null} queued={linkedTeam?msg.queued:null} onRecheck={()=>checkCoordination(project.id,msg.id,plan)} onReplan={()=>replanAroundTeam(msg.coordination?.result)} assignments={planAssignments(plan,graph,chatProviders)} startedRunId={msg.planStarted} busy={Boolean(runningTeam)} onStart={()=>startPlan(msg.id,plan)} autoStart={project.autoStart!==false} onAutoStart={on=>patchProject({autoStart:on})} onTree={()=>{setPage('project');setView('split');}}/>;}} renderPlanRequest={(brief,msg)=>msg.planning?.status==='done'?<PlanCard {...planControls(msg,keptPlan(msg,msg.planning.plan).plan)} kept={keptPlan(msg,msg.planning.plan).added} plan={keptPlan(msg,msg.planning.plan).plan} coordination={linkedTeam?msg.coordination:null} queued={linkedTeam?msg.queued:null} onRecheck={()=>checkCoordination(project.id,msg.id,keptPlan(msg,msg.planning.plan).plan)} onReplan={()=>replanAroundTeam(msg.coordination?.result)} plannedBy={keptPlan(msg,msg.planning.plan).plannerName} summary={msg.planning.summary} assignments={planAssignments(keptPlan(msg,msg.planning.plan).plan,graph,chatProviders)} startedRunId={msg.planStarted} busy={Boolean(runningTeam)} onStart={()=>startPlan(msg.id,keptPlan(msg,msg.planning.plan).plan)} autoStart={project.autoStart!==false} onAutoStart={on=>patchProject({autoStart:on})} onTree={()=>{setPage('project');setView('split');}}/>:<PlannerCard planning={msg.planning} brief={brief} onRetry={()=>requestPlan(project.id,msg.id,brief)}/>}/>:m.kind==='user'&&m.auto?<AutoStep key={m.id} m={m} Icon={Icon}/>:<div className={`message message-${m.kind}${m.kind==='user'&&rewriting===m.id?' is-rewriting':''}`} key={m.id}>{m.kind==='manager'&&<div className="message-author"><span className="mini-avatar green"><Icon name="tree" size={14}/></span>Manager<span>Earlier preview reply · no model was used</span></div>}<SentAttachments items={m.attachments} Icon={Icon}/>{m.to&&<div className="message-to">To {m.to}</div>}{m.kind==='user'&&rewriting===m.id?<MessageRewrite text={m.text} onCancel={()=>setRewriting(null)} onSend={t=>rewriteUserMessage(m,t)}/>:<><div className="message-body">{m.text}</div>{m.kind==='user'&&<MessageActions text={m.text} Icon={Icon} onEdit={()=>editUserMessage(m)} editTitle={canRewrite(m)?'Edit this message and ask again':undefined}/>}</>}</div>)}<div ref={chatEnd}/></div>}{!atBottom&&project.messages.length>0&&<button type="button" className="jump-latest" title="Jump to latest" aria-label="Jump to latest" onClick={()=>toBottom(true)}>↓</button>}
            </div>
            <div className="composer-wrap">{webAsk&&<WebSearchCard ask={webAsk.permission} onAnswer={answerWebSearch}/>}{activePermission&&<section className="chat-access-request" role="group" aria-label="Permission request"><p className="chat-access-prompt">{activePermission.text}</p><strong>Allow access for this request?</strong><p>This request needs permission to {activePermission.needs.browser?'use your Chrome session and ':''}{activePermission.needs.commands?'run commands and ':''}read or edit the project's working folder. Access applies only to this request. {activePermission.needs.browser?'Chrome may be signed in to your accounts. ':''}{activePermission.needs.commands?'Commands may change files and run tests or git operations. ':''}Deny continues with normal chat without these direct permissions.</p><div className="chat-access-actions"><button type="button" className="button" onClick={()=>answerPermission(false)}>Deny</button><button type="button" className="button primary-button" onClick={()=>answerPermission(true)}>Allow once</button></div></section>}{!general&&!teamNeedsSetup(graph,chatProviders)&&usesOneTool(graph,chatProviders)&&<div className="team-setup-banner" role="note"><span><strong>Your whole team runs on one tool.</strong> Both Claude Code and Codex are connected: let them work together, each on what it does best.</span><button type="button" className="shell-button primary" onClick={mixTools}>Use both</button></div>}{waiting.length>0&&<div className="queued" role="group" aria-label="Messages waiting to be sent"><div className="queued-head"><Icon name="clock" size={14}/><span>Queued · sent when Orqestra is done</span></div><ol>{waiting.map(q=><li key={q.id}><span className="queued-text">{q.text}</span>{q.files?.length?<span className="queued-files">{q.files.length===1?'1 file':`${q.files.length} files`}</span>:null}<button type="button" className="queued-action" title="Edit" aria-label={`Edit the waiting message: ${q.text.slice(0,40)}`} onClick={()=>editQueued(q)}><Icon name="edit" size={14}/></button><button type="button" className="queued-action" title="Remove" aria-label={`Remove the waiting message: ${q.text.slice(0,40)}`} onClick={()=>setQueued(all=>withoutQueued(all,queueKey(project),q.id))}><Icon name="close" size={14}/></button></li>)}</ol></div>}{startIdeas&&<div className="start-ideas"><div className="start-ideas-row" role="group" aria-label="Ideas to start from">{START_IDEAS.map(idea=><button type="button" key={idea.id} onClick={()=>{setInput(idea.text);focusComposer();}}><Icon name={idea.icon} size={15}/>{idea.label}</button>)}</div><p>Pick an idea or describe your own. Orqestra plans the work and a team of AI agents builds it.</p></div>}<form className="composer" onSubmit={sendMessage}><PendingAttachments items={pendingFiles[project.id]||[]} Icon={Icon} onRemove={fid=>setPendingFiles(all=>({...all,[project.id]:(all[project.id]||[]).filter(a=>a.id!==fid)}))}/><ComposerBox textRef={inputText} setterRef={composerSetter} onEmpty={setInputEmpty} boxRef={composerRef} onPaste={onPaste} aria-label="Message your Manager" placeholder={project.messages.length===0?(startIdeas?'Describe what you want to build…':'How can I help you today?'):(replying[project.id]?(touchOnly()?'Queue a message…':`${shortcutLabel('queue')} to queue`):'Reply…')} onKeyDown={e=>{if(sendsOnEnter(e)){e.preventDefault();sendMessage(e);}}} rows={2}/><div className="composer-footer"><AttachMenu Icon={Icon} projectId={general?null:project.id} disabled={(pendingFiles[project.id]||[]).length>=MAX_ATTACHMENTS} onFiles={files=>void addFiles(files)} onProjectFile={addProjectFile} onMemory={()=>setDialog({kind:'memory'})} onImport={()=>setDialog({kind:'import-chats'})}/><ChatTargetPicker target={target} statuses={chatProviders} commercial={Boolean(flavor.commercial)} profiles={profiles} modelsOff={modelsOff} onToggleModel={toggleModel} note={agentChoice?.note||null} Icon={Icon} onChange={changeTarget} onAccounts={()=>{setPage('accounts');}}/><span className="composer-actions"><VoiceInput onText={insertSpoken} disabled={Boolean(activePermission)} watch={teamsView?.status}/>{stoppable.any&&!inputEmpty&&replying[project.id]&&<button key="queue" className="send-button" type="submit" disabled={Boolean(activePermission)||!toolReady} title="Queue the message: it is sent when the reply is done" aria-label="Queue the message"><Icon name="arrow" size={17}/></button>}{(!stoppable.any||(!inputEmpty&&!replying[project.id]))&&<button key="send" className="send-button" type="submit" disabled={Boolean(activePermission)||(inputEmpty&&!(pendingFiles[project.id]||[]).length)||!toolReady} title={toolReady?'Send message':(aiNote||'Connect Claude Code, Codex, Gemini, Copilot or Kimi first')} aria-label="Send message"><Icon name="arrow" size={17}/></button>}{stoppable.any&&<button key="stop" className="send-button stop-button" type="button" onClick={stopChatWork} title={stopLabel(stoppable)} aria-label={stopLabel(stoppable)}><span className="stop-square"/></button>}</span></div></form></div>
          </section>}
          {shown==='chat'&&<button type="button" className="pane-reveal pane-reveal-right" onClick={()=>movePanes(showTree)} title={general?'Show the Orchestra':'Show the team tree'} aria-label="Show Tree"><Icon name="tree" size={16}/><span>Show Tree</span></button>}
          {shown==='split'&&<div className="pane-divider" role="separator" tabIndex={0} aria-orientation="vertical" aria-controls="manager-chat-panel" aria-label="Resize chat and team tree" aria-valuemin={0} aria-valuemax={100} aria-valuenow={chatShare} aria-valuetext={`Chat ${chatShare}% of the width`} title="Drag or use the arrow keys to resize. Double-click to reset." onPointerDown={startResize} onPointerMove={moveResize} onPointerUp={endResize} onPointerCancel={endResize} onLostPointerCapture={endResize} onKeyDown={resizeKey} onDoubleClick={()=>setChatRatio(DEFAULT_RATIO)}><span/></div>}
          {shown!=='chat'&&previewId&&<ProductPreview key={`${project.id}:${previewId}`} onOpenFiles={linkedTeam?()=>setDialog({kind:'project-live',projectId:project.id}):undefined} canHost={!linkedTeam?.team.members.some(m=>m.isYou&&m.role==='viewer')} startsHosting={configOf(project.id)?.hosting==='cloud'&&Boolean(linkedTeam?.team.isOwner)} notify={setToast} product={previewed} host={productInfo.host} version={previewVersion} nameOf={nameOf} Icon={Icon} onFix={()=>previewed&&askToFix(previewed)} onEdit={(picked,request)=>previewed&&askToEdit(previewed,picked,request)} onStartApp={(kind,confirmed)=>previewed?startApp(previewed,kind,confirmed):Promise.resolve(null)} onStopApp={()=>previewed?stopApp(previewed):Promise.resolve()} busy={Boolean(replying[project.id])} onClearProblems={()=>previewed&&clearProblems(previewed)} onTree={closePreview} onClose={closePreview} onOpenFolder={appInfo?.web?null:()=>window.orqestra?.team?.openFolder(project.id)}/>}
          {shown!=='chat'&&!previewId&&<section className="tree-panel" aria-label="Project team tree"><div className="panel-header"><div className="tree-panel-title"/><div className="inline-actions">{shown==='tree'?<button className="icon-button" title="Show chat beside tree" aria-label="Show chat beside tree" onClick={()=>movePanes(showChat)}><Icon name="minimize" size={15}/></button>:<button className="icon-button" title="Tree only (hide chat)" aria-label="Tree only" onClick={()=>movePanes(()=>setView('tree'))}><Icon name="expand" size={15}/></button>}<button className="icon-button" title="Hide team tree (chat only)" aria-label="Hide team tree" onClick={()=>movePanes(()=>setView('chat'))}><Icon name="hideRight" size={16}/></button></div></div>
            {panelShown==='circle'&&<Orchestra key={`orch:${project.id}`} tools={aiTools} messages={project.messages} lead={project.lead||null} leadLog={project.leadLog||[]} graph={graph} view={panelShown} Mark={AppMark}/>}{panelShown==='row'&&<ProjectTree key={`ptree:${project.id}:${project.chatId||''}`} host={productInfo.host} customer={Boolean(flavor.commercial)} tools={aiTools} messages={project.messages} graph={graph} lead={project.lead||null} products={placedProducts} people={treePeople} liveProjectId={linkedTeam?.project.id||null} collab={treeCollab} selfId={teamsView?.status==='signed_in'?teamsView.userId:null} Mark={AppMark} onOpenProduct={openProduct} onOpenLink={window.orqestra?.chat?.openLink?url=>window.orqestra.chat.openLink(url):null}/>}
            {panelShown==='tree'&&<><TreeCanvas key={project.id} work={work} lead={project.lead||null} managerTarget={target} savedCamera={cameras.current[project.id]} onCamera={c=>{cameras.current[project.id]=c;}} graph={graph} extraBoxes={overlayBoxes(graph,linkedTeam,teamsView,{showLegacy:Boolean(linkedTeam&&showLegacy[linkedTeam.project.id])})} overlay={linkedTeam?(at,team)=><TeamOverlay shared={work} myLinks={myWorkLinks} graph={graph} linked={linkedTeam} view={teamsView} managerAt={at} team={team} showLegacy={Boolean(showLegacy[linkedTeam.project.id])} onPerson={p=>setDialog({kind:'logbook',person:{userId:p.userId,name:p.name},you:Boolean(p.you)})} onOpen={()=>{setChecklistOpen(false);setBridgeOpen(true);markChatSeen(linkedTeam.project.id);}} Icon={Icon} unread={unreadCount(teamsView,linkedTeam.project.id,chatSeen[linkedTeam.project.id])}/>:null} liveStates={liveStates} liveActivity={liveActivity} aiView={aiOn} aiTools={aiTools} teamRun={runningTeam?.run||null} products={placedProducts} productHost={productInfo.host} productVersion={previewVersion} onOpenProduct={openProduct} onMoveProduct={moveProduct} onMoveTeam={moveTeamBox} fitKey={fitKey} onInspect={setAgentPanelId} selected={selected} selectedEdge={selectedEdge} connecting={connecting} onSelect={selectNode} onSelectEdge={eid=>{setSelectedEdge(eid);setSelected(null);}} onBackground={()=>{setSelected(null);setSelectedEdge(null);}} onAdd={parent=>setDialog({kind:'add',parent})} onEdit={node=>setDialog({kind:'edit',node})} onMove={(nid,x,y)=>updateGraph({...graph,nodes:graph.nodes.map(n=>n.id===nid?{...n,x,y}:n)})}>
              <div className="canvas-toolbar">{canSetUpTeam&&<><button className="toolbar-text" title="Connect every agent without a tool to a signed-in tool" onClick={setupTeam}><Icon name="link" size={15}/> Use connected tools</button><span className="toolbar-divider"/></>}{usesOneTool(graph,chatProviders)&&<><button className="toolbar-text" title="Move builders to Codex and planning and reviews to Claude, so both tools work" onClick={mixTools}><Icon name="link" size={15}/> Use both tools</button><span className="toolbar-divider"/></>}<button className="tool" title="Undo last tree change" aria-label="Undo last tree change" disabled={!history.length} onClick={()=>{undo();setFitKey(k=>k+1);}}><Icon name="undo" size={17}/></button><span className="toolbar-divider"/>{hasAIView(graph,aiTools)&&<><button className={`toolbar-text ${aiOn?'tool-active':''}`} title={aiOn?'Showing each AI with the agents on it. Click to place agents yourself.':'Show the Manager, each AI and the agents on it, with arms while they work together'} aria-pressed={aiOn} onClick={()=>pickTreeView(aiOn?'roles':'ai')}><Icon name="spark" size={15}/> AI view</button><span className="toolbar-divider"/></>}{!aiOn&&<button className="toolbar-text" title="Place every agent and product in neat rows" onClick={arrangeTeam}><Icon name="arrange" size={15}/> Arrange</button>}{linkedTeam&&teamsView.trees?.[linkedTeam.project.id]?.legacy?.graph&&<><span className="toolbar-divider"/><button className={`toolbar-text ${showLegacy[linkedTeam.project.id]?'tool-active':''}`} title="The one shared tree from before each person had their own. Read-only; it belongs to nobody." aria-pressed={Boolean(showLegacy[linkedTeam.project.id])} onClick={()=>setShowLegacy(v=>({...v,[linkedTeam.project.id]:!v[linkedTeam.project.id]}))}><Icon name="tree" size={15}/> Earlier tree</button></>}{!aiOn&&<><span className="toolbar-divider"/><button className={`tool ${connecting?'tool-active':''}`} title="Connect selected agent" aria-label="Connect selected agent" onClick={()=>{if(!selectedNode){setToast('Select an agent, then click Connect.');return;}setConnecting(connecting?null:selectedNode.id);setToast('Click the agent this connection should lead to.');}}><Icon name="link" size={17}/></button></>}{selectedNode&&<><span className="toolbar-divider"/><button className="toolbar-text" onClick={()=>setDialog({kind:'edit',node:selectedNode.id})}><Icon name="settings" size={15}/> Configure</button>{selectedNode.role!=='Manager'&&<button className="tool danger" title="Remove selected agent" aria-label="Remove selected agent" onClick={()=>removeNode(selectedNode.id)}><Icon name="trash" size={16}/></button>}</>}{selectedEdge&&<button className="toolbar-text danger" onClick={()=>{updateGraph({...graph,edges:graph.edges.filter(e=>e.id!==selectedEdge)});setSelectedEdge(null);}}>Remove connection</button>}</div>
              {linkedTeam&&legacyPending.includes(linkedTeam.project.id)&&<div className="legacy-tree-note" role="note"><span>Each person now has their own tree in a shared project. This tree came from the earlier shared tree, so it is not saved as yours until you choose.</span><button type="button" className="button primary-button" onClick={()=>legacyChoice(linkedTeam.project.id,project.id,true)}>Keep it as my tree</button><button type="button" className="button" onClick={()=>legacyChoice(linkedTeam.project.id,project.id,false)}>Start with my Manager only</button></div>}
              {connecting&&<div className="connection-banner"><Icon name="link" size={14}/> Select the next agent <button onClick={()=>setConnecting(null)}>Cancel</button></div>}
            </TreeCanvas>
            {agentPanelId&&graph.nodes.find(n=>n.id===agentPanelId)&&<AgentPanel key={agentPanelId} onOpenAccess={()=>setDialog({kind:'project-access',projectId:project.id})} node={graph.nodes.find(n=>n.id===agentPanelId)} state={liveStates?.[agentPanelId]||'idle'} messages={project.messages} Icon={Icon} canAsk={isRealAgent(graph.nodes.find(n=>n.id===agentPanelId))} busy={Boolean(runningTeam)} onAsk={text=>askAgent(agentPanelId,text)} onClose={()=>setAgentPanelId(null)} onConfigure={()=>setDialog({kind:'edit',node:agentPanelId})} graph={graph} projectId={project.id} notify={setToast} onPatchNode={patch=>patchProject({graph:{...graph,nodes:graph.nodes.map(n=>n.id===agentPanelId?{...n,...patch}:n)}})} onPatchProjectSkills={skills=>patchProject({graph:{...graph,skills}})}/>}</>}
            
          </section>}
        </div>
      </>}
      {page==='project'&&libraryOpen&&!general&&window.orqestra?.library&&<LibraryPanel project={project} Icon={Icon} onChanged={()=>refreshProducts(project.id,false)} onClose={()=>closeDrawer(()=>setLibraryOpen(false))}/>}{page==='project'&&checklistOpen&&linkedTeam&&<ChecklistPanel linked={linkedTeam} view={teamsView} runs={project.messages.filter(m=>m.kind==='team'&&m.run).map(m=>m.run)} onView={setTeamsView} notify={setToast} Icon={Icon} onClose={()=>closeDrawer(()=>setChecklistOpen(false))} onPlan={item=>{setChecklistOpen(false);setPage('project');if(view==='tree')setView('split');setInput(planPrompt(item));focusComposer();setToast('The task is in the message box. Send it to plan with your Manager; agents start only after you press Start on the plan.');}}/>}{page==='project'&&bridgeOpen&&linkedTeam&&<BridgePanel linked={linkedTeam} view={teamsView} manager={target} onView={setTeamsView} notify={setToast} onClose={()=>closeDrawer(()=>{setBridgeOpen(false);markChatSeen(linkedTeam.project.id);})} Icon={Icon} onSend={async body=>{const v=await window.orqestra.teams.sendMessage(linkedTeam.project.id,body);if(v)setTeamsView(v);markChatSeen(linkedTeam.project.id);}} onSort={()=>{if(replying[project.id]){setToast('Wait for the Manager to finish its reply.');return;}if(!toolReady){setToast(aiNote||'Connect the Manager to Claude Code, Codex, Gemini, Copilot or Kimi first.');return;}markChatSeen(linkedTeam.project.id);setBridgeOpen(false);setPage('project');setView(view==='tree'?'split':view);sendLive(SORT_REQUEST);}}/>}
      </main>
      
    </div>
    {elsewhere&&<div className="modal-scrim tab-elsewhere-scrim"><div className="modal confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="tab-elsewhere-title" aria-describedby="tab-elsewhere-body"><h2 id="tab-elsewhere-title">Orqestra is open in another tab</h2><div id="tab-elsewhere-body" className="dialog-description"><p>Orqestra works in one tab at a time, so that two tabs never save over each other's chats. Choose Use here to continue in this tab instead.</p>{elsewhere.stopped&&<p>What was still running here has stopped. The other tab shows it as it was when that tab opened.</p>}</div><div className="dialog-footer"><button type="button" className="button primary-button" autoFocus onClick={()=>window.location.reload()}>Use here</button></div></div></div>}
    {dialog&&<Modal onClose={()=>setDialog(null)}>{dialog.kind==='join-confirm'&&joinCode?<JoinConfirmDialog key={dialog.revision} onJoin={()=>redeemJoin(joinCode)} onCancel={leaveJoin}/>:dialog.kind==='join-link'?<JoinWithLinkDialog onJoin={redeemJoin} onClose={()=>setDialog(null)}/>:dialog.kind==='logbook'&&linkedTeam?<LogbookDialog api={window.orqestra?.teams} project={linkedTeam.project} person={dialog.person} you={dialog.you} Icon={Icon} onClose={()=>setDialog(null)}/>:dialog.kind==='memory'?<MemoryDialog memory={project.memory||[]} Icon={Icon} onClose={()=>setDialog(null)} onChange={memory=>patchProject({memory})}/>:['add','edit'].includes(dialog.kind)?<AgentForm graph={graph} statuses={chatProviders} tools={chatProviders.filter(t=>t.installed&&t.subscription)} onTest={testAgent} existing={dialog.kind==='add'?existingAgents(projects,project,agentLibrary,profiles):[]} saved={dialog.kind==='add'?savedSpecialists(profiles,graph):[]} managers={savedManagers(profiles)} profiles={profiles} onSaveToAgents={general?null:saveToAgents} onOpenAgents={pid=>{setDialog(null);setAgentsFocus(pid);setPage('agents');}} key={`${dialog.kind}-${dialog.node||dialog.parent}`} node={dialog.kind==='edit'?graph.nodes.find(n=>n.id===dialog.node):null} parent={dialog.kind==='add'?graph.nodes.find(n=>n.id===dialog.parent):null} onSave={saveAgent} onClose={()=>setDialog(null)}/>:dialog.kind==='chat-rename'?<RenameProjectForm key={dialog.chatId} project={{name:dialog.title}} entity="chat" Icon={Icon} onClose={()=>setDialog(null)} onSave={name=>{setProjects(ps=>ps.map(p=>isGeneral(p)?renameChat(p,dialog.chatId,name):p));setDialog(null);}}/>:dialog.kind==='project-rename'&&projects.find(p=>p.id===dialog.projectId)?<RenameProjectForm project={projects.find(p=>p.id===dialog.projectId)} entity={projects.find(p=>p.id===dialog.projectId)?.standaloneChat?'chat':'project'} Icon={Icon} onClose={()=>setDialog(null)} onSave={name=>{setProjects(ps=>renameProject(ps,dialog.projectId,name));setDialog(null);}}/>:dialog.kind==='environment'&&projects.find(p=>p.id===dialog.projectId)?<ProjectEnvironment project={projects.find(p=>p.id===dialog.projectId)} runsOn={window.orqestra?.cloud&&flavor.commercial?runsOn(projects.find(p=>p.id===dialog.projectId),cloudDefaults):null} localAvailable={!appInfo?.web} onRunsOn={where=>setProjects(ps=>ps.map(p=>p.id===dialog.projectId?{...p,runsOn:where}:p))} Icon={Icon} notify={setToast} onClose={()=>setDialog(null)} onOpen={()=>setDialog({kind:'project-access',projectId:dialog.projectId,back:dialog})} onShare={()=>setDialog({kind:'project-share',projectId:dialog.projectId,back:dialog})} onAddAgent={()=>setDialog({kind:'add',parent:managerNode?.id})} onConfigureAgent={node=>setDialog({kind:'edit',node})} onRemoveAgent={node=>removeNode(node)} onGithub={()=>setDialog({kind:'github-setup',projectId:project.id})} onNetwork={()=>setDialog({kind:'network-setup',projectId:project.id})}/>:dialog.kind==='project-access'&&projects.find(p=>p.id===dialog.projectId)?<ComputerAccess project={projects.find(p=>p.id===dialog.projectId)} link={teamLinkFor(teamsView,dialog.projectId)} Icon={Icon} notify={setToast} onBack={dialog.back?()=>setDialog(dialog.back):null} backLabel={dialog.back?.kind==='environment'?'Environment':'Review changes'} onClose={()=>setDialog(dialog.back||null)}/>:dialog.kind==='project-live'&&teamLinkFor(teamsView,dialog.projectId)?<LiveDialog api={window.orqestra.teams.live} sharedProjectId={teamLinkFor(teamsView,dialog.projectId).project.id} Icon={Icon} notify={setToast} onClose={()=>setDialog(null)}/>:dialog.kind==='project-canvas'&&projects.find(p=>p.id===dialog.projectId)?<CanvasImport project={projects.find(p=>p.id===dialog.projectId)} Icon={Icon} notify={setToast} onClose={()=>setDialog(null)}/>:dialog.kind==='project-share'&&projects.find(p=>p.id===dialog.projectId)?<ShareProjectDialog key={dialog.projectId} project={projects.find(p=>p.id===dialog.projectId)} view={teamsView} onView={v=>{if(v?.status)setTeamsView(v);}} notify={setToast} onClose={()=>setDialog(dialog.back||null)} onFriends={()=>{setDialog(null);setFriendFocus(null);setPage('friends');}} backLabel={dialog.back?.kind==='environment'?'Environment':null}/>:dialog.kind==='run-review'&&projects.find(p=>p.id===dialog.projectId)?<RunReview key={dialog.runId} projectId={dialog.projectId} runId={dialog.runId} run={projects.find(p=>p.id===dialog.projectId).messages.find(m=>m.kind==='team'&&m.run?.id===dialog.runId)?.run} Icon={Icon} notify={setToast} onClose={()=>setDialog(null)} onOpenAccess={()=>setDialog({kind:'project-access',projectId:dialog.projectId,back:{kind:'run-review',projectId:dialog.projectId,runId:dialog.runId}})}/>:['project-remove','project-unlink','project-leave'].includes(dialog.kind)&&projects.find(p=>p.id===dialog.projectId)?(()=>{const p=projects.find(x=>x.id===dialog.projectId);const kind=dialog.kind.slice(8);return <ProjectActionDialog kind={kind} project={p} link={teamLinkFor(teamsView,p.id)} running={isRunning(p)||Boolean(replying[p.id])} Icon={Icon} onStop={()=>stopProjectWork(p.id)} onConfirm={()=>kind==='remove'?removeProject(p):kind==='unlink'?unlinkProject(p):leaveProject(p)} onClose={()=>setDialog(null)}/>;})():dialog.kind==='project-settings'&&projects.find(p=>p.id===dialog.projectId)?(()=>{const p=projects.find(x=>x.id===dialog.projectId);return <ProjectSettings project={p} link={teamLinkFor(teamsView,p.id)} view={teamsView} Icon={Icon} notify={setToast} onView={setTeamsView} onAccess={()=>setDialog({kind:'project-share',projectId:p.id})} onLeave={()=>setDialog({kind:'project-leave',projectId:p.id})} onDelete={target=>setDialog({kind:'project-delete',projectId:p.id,target})} onClose={()=>setDialog(null)}/>;})():dialog.kind==='project-delete'&&projects.find(p=>p.id===dialog.projectId)?(()=>{const p=projects.find(x=>x.id===dialog.projectId);return <DeleteProjectDialog key={p.id} project={p} target={dialog.target} running={isRunning(p)||Boolean(replying[p.id])} Icon={Icon} onStop={()=>stopProjectWork(p.id)} onDeleted={r=>projectDeleted(p,r)} onClose={()=>setDialog(null)}/>;})():dialog.kind==='new-project'?<NewProjectWizard Icon={Icon} web={Boolean(appInfo?.web)} commercial={flavor.commercial} teamsStatus={window.orqestra?.teams?(teamsView?.status||null):null} teamReady={readyProviders(chatProviders).length>0} onClose={()=>setDialog(null)} onSignIn={()=>{setDialog(null);setGateOpen(true);}} onBegin={beginNewProject} onStorage={newProjectStorage} onTeam={newProjectTeam} onFinish={finishNewProject}/>:dialog.kind==='project-add-repo'&&projects.find(p=>p.id===dialog.projectId)?<NewProjectWizard mode="repo" web={Boolean(appInfo?.web)} project={projects.find(p=>p.id===dialog.projectId)} Icon={Icon} teamsStatus={window.orqestra?.teams?(teamsView?.status||null):null} onClose={()=>setDialog(null)} onFinish={(pid,r)=>{setDialog(null);setToast(r.outcome||'The repository is connected to the project.');}}/>:dialog.kind==='network-setup'&&projects.find(p=>p.id===dialog.projectId)?<NetworkSetup projectId={dialog.projectId} Icon={Icon} notify={setToast} onClose={()=>setDialog(null)}/>:dialog.kind==='import-chats'?<ImportChats Icon={Icon} web={Boolean(appInfo?.web)} onClose={()=>setDialog(null)} onImport={picked=>addImported(picked)} onFile={f=>{setDialog(null);void importChats(f);}}/>:dialog.kind==='github-setup'&&projects.find(p=>p.id===dialog.projectId)?<GithubSetup project={projects.find(p=>p.id===dialog.projectId)} Icon={Icon} onClose={()=>setDialog({kind:'environment',projectId:dialog.projectId})} onCloned={info=>{const name=String(info.repo||'').split('/')[1];if(name)setProjects(ps=>ps.map(p=>p.id===dialog.projectId&&!p.standaloneChat&&!p.messages.length?{...p,name:name.slice(0,50)}:p));setDialog({kind:'folder-setup',projectId:dialog.projectId,initial:info});}}/>:dialog.kind==='folder-setup'&&projects.find(p=>p.id===dialog.projectId)?<FolderSetup key={dialog.initial?.folderId||'pick'} initial={dialog.initial||null} project={projects.find(p=>p.id===dialog.projectId)} Icon={Icon} notify={setToast} onClose={()=>setDialog(null)} onDone={()=>{setDialog(null);focusComposer();}}/>:null}</Modal>}
    <UpdateDialog updates={updates} Icon={Icon}/>
    {shellDialog?.kind==='settings'&&<SettingsDialog projects={projects.map(p=>({id:p.id,name:p.name}))} tab={shellDialog.tab} onTab={tab=>setShellDialog({kind:'settings',tab})} onClose={()=>setShellDialog(null)} theme={theme} onTheme={changeTheme} motion={motion} onMotion={setMotion} name={profileName} onName={setProfileName} updates={updates} appInfo={appInfo} synced={Boolean(window.orqestra?.sync&&syncUserId)} profile={{account:accountLabel(teamsView),summary:accountSummary(teamsView),avatar:avatar||(teamsView?.status==='signed_in'?teamsView.avatars?.[teamsView.userId]:null)||null,onAvatar:setAvatar,myStatus:teamsView?.status==='signed_in'?teamsView.myStatus:null,onSetAway:window.orqestra?.teams?.setAway?(on=>{void window.orqestra.teams.setAway(on).then(v=>{if(v?.status)setTeamsView(v);}).catch(e=>setToast(errText(e)));}):null}} statuses={chatProviders} aiSettings={aiSettings} onAISettings={changeAISettings} usage={<UsagePanel statuses={chatProviders} commercial={Boolean(flavor.commercial)} onCheck={checkClaudeUsage} Icon={Icon} onAccounts={()=>{setShellDialog(null);setPage('accounts');}}/>} onAccounts={()=>setPage('accounts')}/>}
    {shellDialog?.kind==='help'&&<HelpDialog web={Boolean(appInfo?.web||appInfo?.platform==='web')} customer={Boolean(flavor.commercial)} onClose={()=>setShellDialog(null)}/>}
    {gate==='loading'&&<AccountLoading/>}
    {gate==='app'&&dockerStep&&appInfo&&!flavor.commercial&&<DockerWelcome onDone={()=>setDockerStep(false)}/>}
    {joinCode&&gate==='welcome'&&<JoinInviteBanner/>}{(gate==='welcome'||gate==='username'||gate==='password')&&window.orqestra?.teams&&<AccountWelcome api={window.orqestra.teams} view={teamsView} onView={setTeamsView} onContinueLocal={flavor.commercial?null:continueLocal} onDismissEnded={()=>setDismissedEnd(true)} onSignOut={signOutAccount}/>}
    {bootDone&&launch?.kind==='update'&&<UpdateIntro version={appInfo?.appVersion} previous={launch.previous} onDone={()=>setLaunch(l=>({...l,kind:'start'}))}/>}
    {!saved&&!saveNoticeHidden&&<div className="save-alert" role="alert"><span><strong>Your latest changes are not saved.</strong> {saveBlocked?'Your earlier projects could not be read or copied, so Orqestra will not save over them. Restart the app; if this stays, free up disk space.':'Storage on this computer is full. Changes are kept until you close Orqestra; remove old chats or large images and they are saved again.'}</span><button type="button" aria-label="Hide this notice" onClick={()=>setSaveNoticeHidden(true)}><Icon name="close" size={13}/></button></div>}
    {unreadableNotice&&<div className="save-alert" role="alert"><span><strong>Your earlier projects could not be read.</strong> A copy was kept on this computer ({unreadableNotice}) and a fresh workspace was started.</span><button type="button" aria-label="Hide this notice" onClick={()=>setUnreadableNotice(null)}><Icon name="close" size={13}/></button></div>}
    {teamsView?.status==='signed_in'&&<LifecycleNotices view={teamsView} onView={setTeamsView} notify={setToast}/>}
    {teamsView?.status&&<ProjectJoin view={teamsView} onView={setTeamsView} onSignIn={()=>setGateOpen(true)} notify={setToast} Icon={Icon}/>}
    {toast&&<div key={toast} className={`toast ${isNotice(toast)?'toast-notice':''} ${toastLeaving?'is-leaving':''}`} role="status" onMouseEnter={()=>setToastHeld(true)} onMouseLeave={()=>setToastHeld(false)}><Icon name={isNotice(toast)?'info':'check'} size={15}/>{toast}<button aria-label="Dismiss notification" onClick={()=>setToast('')}><Icon name="close" size={13}/></button></div>}
  <ConfirmHost/></div></AvatarsContext.Provider></WorkMotion.Provider></ImageGalleryProvider>;
}

const TREE_VIEW_KEY='orqestra-tree-view';

// Step 10 of the three-layer plan: while an agent works, its box shows the model and level of this attempt instead of its
// settings. They can differ: a retry runs one level higher, the Manager picks a level per task, a free AI can do the work
// of an agent without its own. The box is narrow: the logo stands for the company, and a long model name is cut short
// before the level is.
function LiveModel({node:n,live}){
  const tool=live.tool||n.agent?.tool||null;
  const own=Boolean(tool)&&tool===n.agent?.tool;
  // The name the agent was saved with when it is the same model ("Opus" rather than the alias spelled out).
  const model=own&&live.id&&live.id===n.agent?.model&&n.model?n.model:live.model;
  const name=model||(own?n.provider:TOOL_NAMES[tool]||null);
  return <span className="node-now-on node-live-model" title={live.title}>{AILogo({id:live.vendor||tool,size:12,className:'node-logo'})||<span className={`provider-dot provider-${tool}`}/>}{name&&<span className="node-live-text">{name}</span>}{name&&live.level&&<span className="dot-separator">·</span>}{live.level&&<span className="node-live-level">{live.level}</span>}</span>;
}

function TreeCanvas({work=null,lead=null,savedCamera=null,onCamera,onInspect,graph,extraBoxes=[],overlay=null,products=[],productHost=null,productVersion=0,onOpenProduct,onMoveProduct,onMoveTeam,fitKey=0,selected,selectedEdge,connecting,onSelect,onSelectEdge,onBackground,onAdd,onEdit,onMove,children,liveStates,liveActivity=null,managerTarget=null,aiView=false,aiTools=[],teamRun=null}) {
  const viewport=useRef(null);
  const gesture=useRef(null);
  const justDragged=useRef(false);
  const [camera,setCamera]=useState(()=>savedCamera?.camera||{x:0,y:0,zoom:.7});
  const [drag,setDrag]=useState(null);
  // AI view: its own places for the boxes (never saved), no connections between roles, and the arms of the work going on now.
  const ai=aiView?aiLayout(graph,aiTools):null;
  const shown=ai?{...graph,nodes:graph.nodes.map(n=>ai.positions[n.id]?{...n,...ai.positions[n.id]}:n),edges:[]}:graph;
  const shownProducts=ai?aiProducts(products,shown.nodes,ai.boxes):products;
  const shownExtra=ai?ai.boxes:extraBoxes;
  const {arms,busy,nowOn}=ai?aiActivity(graph,teamRun):{arms:[],busy:{},nowOn:{}};
  // Fit once per set of boxes, not on every resize: resizing the pane keeps the zoom and position.
  const boxSignature=`${ai?'ai:':''}${shown.nodes.length}:${shownExtra.length}:${shownProducts.length}`;
  const fittedFor=useRef(savedCamera?.signature??null);
  const lastFitKey=useRef(fitKey);
  useEffect(()=>{onCamera?.({camera,signature:fittedFor.current});},[camera]);
  useEffect(()=>{
    const el=viewport.current;
    function wheel(event){
      if(event.target.closest?.('.canvas-toolbar,.zoom-controls,.connection-banner'))return;
      event.preventDefault();
      if(gesture.current)return;
      const rect=el.getBoundingClientRect();
      const point={x:event.clientX-rect.left,y:event.clientY-rect.top};
      setCamera(c=>wheelCamera(c,event,point,el.clientHeight));
    }
    el.addEventListener('wheel',wheel,{passive:false});
    return()=>el.removeEventListener('wheel',wheel);
  },[]);
  function fit(){const el=viewport.current;if(!el)return;const boxes=[...shown.nodes,...shownExtra,...shownProducts];if(!boxes.length)return;const maxX=Math.max(...boxes.map(n=>n.x+224+30));const maxY=Math.max(...boxes.map(n=>n.y+159+24));const minX=Math.min(...boxes.map(n=>n.x))-30;const minY=Math.min(...boxes.map(n=>n.y))-24;const top=66,bottom=44;const z=Math.max(.25,Math.min(1.3,(el.clientWidth-24)/(maxX-minX),(el.clientHeight-top-bottom)/(maxY-minY)));setCamera({zoom:z,x:(el.clientWidth-(maxX-minX)*z)/2-minX*z,y:top-minY*z});}
  useEffect(()=>{const observer=new ResizeObserver(()=>{const el=viewport.current;if(!el||!el.clientWidth||!el.clientHeight||fittedFor.current===boxSignature)return;fittedFor.current=boxSignature;fit();});observer.observe(viewport.current);return()=>observer.disconnect();},[boxSignature]);
  useEffect(()=>{if(fitKey!==lastFitKey.current){lastFitKey.current=fitKey;fit();}},[fitKey]);
  const nodeAt=n=>drag?.id===n.id?{...n,x:drag.x,y:drag.y}:n;
  // Pulses in waves along every link that carries work now (WorkPulse.jsx), in the colour of whoever works (this computer's person in a shared project).
  const mine=work?.phases?.[work.me];
  const trailColor=mine&&mine.phase!=='idle'?mine.color:{light:'#5b5b5b',dark:'#a4a4a4'};
  const trailLinks=(()=>{const out=[];const bez=(x1,y1,x2,y2,min)=>{const dy=Math.max(min,Math.abs(y2-y1)/2);return `M ${x1} ${y1} C ${x1} ${y1+dy},${x2} ${y2-dy},${x2} ${y2}`;};
    for(const edge of shown.edges){if(!isWorking(liveStates?.[edge.to]))continue;const a=shown.nodes.find(n=>n.id===edge.from),b=shown.nodes.find(n=>n.id===edge.to);if(!a||!b)continue;const n=nodeAt(a),m=nodeAt(b);out.push({id:`edge:${edge.id}`,d:bez(n.x+112,n.y+158,m.x+112,m.y,60)});}
    if(ai){const at=id=>{const b=ai.boxes.find(x=>x.id===id);if(b)return {x:b.x,y:b.y,h:AI_BOX_HEIGHT};const n=shown.nodes.find(x=>x.id===id);return n?{x:n.x,y:n.y,h:159}:null;};const curve=(a,b)=>bez(a.x+112,a.y+a.h-1,b.x+112,b.y,40);
      for(const l of ai.links){if(!busy[l.to])continue;const a=at(l.from),b=at(l.to);if(a&&b)out.push({id:`lead:${l.id}`,d:curve(a,b)});}
      for(const a of arms){const f=at(a.from),t=at(a.to);if(f&&t)out.push({id:`arm:${a.id}`,d:curve(f,t)});}}
    return out;})();
  const trails=useLinger(trailLinks);
  const teamDrag={at:(key,pos)=>drag?.id===`team:${key}`?{x:drag.x,y:drag.y}:pos,down:(e,key,pos)=>down(e,{id:`team:${key}`,x:pos.x,y:pos.y}),move,up,wasDragged:()=>justDragged.current};
  function down(e,node){justDragged.current=false;if(e.button!==0||e.target.closest('button'))return;if(node&&connecting){onSelect(node.id);return;}e.preventDefault();e.currentTarget.setPointerCapture(e.pointerId);gesture.current={kind:node?'node':'pan',id:node?.id,startX:e.clientX,startY:e.clientY,x:node?.x??camera.x,y:node?.y??camera.y,moved:false};if(!node)onBackground();else if(!String(node.id).startsWith('product:')&&!String(node.id).startsWith('team:'))onSelect(node.id);}
  function move(e){const g=gesture.current;if(!g)return;const dx=e.clientX-g.startX,dy=e.clientY-g.startY;if(Math.abs(dx)+Math.abs(dy)>3)g.moved=true;if(g.kind==='node')setDrag({id:g.id,x:Math.max(0,g.x+dx/camera.zoom),y:Math.max(0,g.y+dy/camera.zoom)});else setCamera(c=>({...c,x:g.x+dx,y:g.y+dy}));}
  function up(){const g=gesture.current;justDragged.current=Boolean(g?.moved);gesture.current=null;if(g?.kind==='node'&&g.moved&&drag){if(drag.id.startsWith('product:'))onMoveProduct?.(drag.id.slice(8),Math.round(drag.x),Math.round(drag.y));else if(drag.id.startsWith('team:'))onMoveTeam?.(drag.id.slice(5),Math.round(drag.x),Math.round(drag.y));else onMove(drag.id,Math.round(drag.x),Math.round(drag.y));}setDrag(null);}
  function zoom(delta){const el=viewport.current;setCamera(c=>zoomAt(c,{x:el.clientWidth/2,y:el.clientHeight/2},c.zoom+delta));}
  return <div ref={viewport} className={`canvas ${connecting?'canvas-connecting':''}`} onPointerDown={e=>{if(e.target===e.currentTarget||e.target.classList.contains('canvas-ground'))down(e,null);}} onPointerMove={move} onPointerUp={up} onPointerCancel={()=>{gesture.current=null;setDrag(null);}}>
    <div className="canvas-ground"/>{children}<div className="canvas-world" style={{transform:`translate(${camera.x}px,${camera.y}px) scale(${camera.zoom})`}}><svg className="edges" width="5000" height="4000">{shown.edges.map(edge=>{const a=shown.nodes.find(n=>n.id===edge.from),b=shown.nodes.find(n=>n.id===edge.to);if(!a||!b)return null;const n=nodeAt(a),m=nodeAt(b);const x1=n.x+112,y1=n.y+158,x2=m.x+112,y2=m.y;const dy=Math.max(60,Math.abs(y2-y1)/2);const d=`M ${x1} ${y1} C ${x1} ${y1+dy},${x2} ${y2-dy},${x2} ${y2}`;return <g key={edge.id} className={`edge ${isWorking(liveStates?.[edge.to])?'edge-flowing':''} ${selectedEdge===edge.id?'edge-selected':''}`} onPointerDown={e=>e.stopPropagation()} onClick={()=>onSelectEdge(edge.id)}><path className="edge-hit" d={d}/><path className="edge-line" d={d}/><circle cx={x2} cy={y2} r="3.5"/></g>;})}{shownProducts.flatMap(p=>p.agents.map(agentId=>{const a=shown.nodes.find(n=>n.id===agentId);if(!a)return null;const n=nodeAt(a);const q=nodeAt({id:`product:${p.id}`,x:p.x,y:p.y});const x1=n.x+112,y1=n.y+159,x2=q.x+112,y2=q.y;const dy=Math.max(60,Math.abs(y2-y1)/2);const d=`M ${x1} ${y1} C ${x1} ${y1+dy},${x2} ${y2-dy},${x2} ${y2}`;return <g key={`${p.id}:${agentId}`} className={`edge edge-product ${p.building&&liveStates?.[agentId]==='working'?'edge-flowing':''}`}><path className="edge-line" d={d}/><circle cx={x2} cy={y2} r="3.5"/></g>;}))}{ai&&(()=>{const at=id=>{const b=ai.boxes.find(x=>x.id===id);if(b)return {x:b.x,y:b.y,h:AI_BOX_HEIGHT};const n=shown.nodes.find(x=>x.id===id);return n?{x:n.x,y:n.y,h:159}:null;};const curve=(a,b)=>{const x1=a.x+112,y1=a.y+a.h-1,x2=b.x+112,y2=b.y;const dy=Math.max(40,Math.abs(y2-y1)/2);return {d:`M ${x1} ${y1} C ${x1} ${y1+dy},${x2} ${y2-dy},${x2} ${y2}`,x2,y2};};const name=id=>ai.boxes.find(b=>b.id===id)?.name||'An AI';return <>{ai.links.map(l=>{const a=at(l.from),b=at(l.to);if(!a||!b)return null;const c=curve(a,b);const lc=colorFor(String(l.to).slice(3));return <g key={l.id} className={`edge ai-link ${busy[l.to]?'edge-flowing':''}`} style={lc?{'--ai-color':lc}:undefined}><path className="edge-line" d={c.d}/><circle cx={c.x2} cy={c.y2} r="3.5"/></g>;})}{arms.map(a=>{const from=at(a.from),to=at(a.to);if(!from||!to)return null;const c=curve(from,to);const ac=colorFor(String(a.from).slice(3));return <g key={a.id} className={`edge edge-flowing ai-arm ai-arm-${a.kind}`} style={ac?{'--ai-color':ac}:undefined}><title>{a.kind==='review'?`${name(a.from)} reviews “${a.task}”`:`${name(a.from)} ${a.reviewing?'reviews':'works on'} “${a.task}” as ${shown.nodes.find(n=>n.id===a.to)?.name||'this agent'}`}</title><path className="edge-line" d={c.d}/><circle cx={c.x2} cy={c.y2} r="3.5"/></g>;})}</>;})()}<g className="work-trails">{trails.map(l=><WorkTrail key={l.id} d={l.d} color={trailColor} leaving={l.leaving}/>)}</g></svg>{shownProducts.map(p=>{const box={id:`product:${p.id}`,x:p.x,y:p.y};const at=nodeAt(box);return <ProductNode key={box.id} product={{...p,x:at.x,y:at.y}} host={productHost} version={productVersion} Icon={Icon} dragging={drag?.id===box.id} onPointerDown={e=>{e.stopPropagation();if(!connecting)down(e,box);}} onPointerMove={move} onPointerUp={e=>{e.stopPropagation();up();}} onOpen={()=>{if(!justDragged.current)onOpenProduct?.(p.id);}}/>;})}{shown.nodes.map(original=>{const n=nodeAt(original);const state=liveStates?.[n.id]||'idle';const working=isWorking(state);const real=isRealAgent(n);const viaChat=!real&&n.role==='Manager'&&managerTarget&&managerTarget.provider!=='none';const live=liveModel(liveActivity?.[n.id]);return <div key={n.id} className={`agent-node agent-state-${state} ${real?'':'node-no-tool'} ${selected===n.id?'node-selected':''} ${connecting&&n.id!==connecting?'node-connect-target':''}`} style={{left:n.x,top:n.y}} onPointerDown={e=>{e.stopPropagation();if(ai){justDragged.current=false;if(e.button===0&&!e.target.closest('button'))onSelect(n.id);return;}down(e,original);}} onPointerMove={move} onPointerUp={e=>{e.stopPropagation();up();}} onClick={e=>{if(!justDragged.current&&!connecting&&!e.target.closest('button'))onInspect?.(n.id);}} onDoubleClick={()=>onEdit(n.id)}>{working&&<span className="working-halo"/>}<span className="node-port top-port"/><div className="node-heading"><span className={`node-avatar ${ROLE_COLOR[n.role]}`}><Icon name={ROLE_ICON[n.role]} size={19}/></span><div><span className="node-role">{n.role}</span><strong>{n.name}</strong></div><button className="node-menu" title={`Configure ${n.name}`} aria-label={`Configure ${n.name}`} onPointerDown={e=>e.stopPropagation()} onClick={()=>onEdit(n.id)}><Icon name="more" size={16}/></button></div><div className="node-model">{ai&&n.role!=='Manager'&&!tiedToOwnAI(graph,n)?(nowOn[n.id]?<span className="node-now-on">{AILogo({id:nowOn[n.id],size:12,className:'node-logo'})}Now on {ai.boxes.find(b=>b.tool===nowOn[n.id])?.name||nowOn[n.id]}</span>:<span className="node-any-ai" title="In a team run, the first free AI does this agent's work">Any free AI</span>):live?<LiveModel node={n} live={live}/>:isAutoManager(n)&&lead?<span className="node-lead" title="Orqestra chose this model to lead the project's work for now. It changes when the work needs another model.">{AILogo({id:vendorOf(lead.model,lead.provider)||lead.provider,size:12,className:'node-logo'})}Lead now: {modelLabel(lead.model)||lead.model}</span>:real?<>{AILogo({id:n.agent.tool,size:12,className:'node-logo'})||<span className={`provider-dot provider-${n.agent.tool}`}/>}{n.provider}<span className="dot-separator">·</span>{n.model}{n.agent.effort&&<><span className="dot-separator">·</span>{effortLabel(n.agent.effort)||n.agent.effort}</>}</>:viaChat?<span title="The Manager answers with the AI chosen under the chat box">{managerTarget.name}<span className="dot-separator">·</span>{managerTarget.modelLabel} <span className="node-via-chat">from the chat</span></span>:<span className="node-no-tool-label">No AI chosen</span>}</div><div className="node-bottom"><span><span className="status-dot"/>{liveActivity?.[n.id]?{work:'Working','in-review':'In review',review:'Reviewing'}[liveActivity[n.id].kind]:state!=='idle'?state.replaceAll('_',' ').replace(/^./,c=>c.toUpperCase()):real||viaChat?'Ready':'Not set up'}{liveActivity?.[n.id]&&<span className="node-task" title={liveActivity[n.id].task}> · {liveActivity[n.id].task}</span>}</span>{liveActivity?.[n.id]?.line&&<span className="node-live-line" title={liveActivity[n.id].line}>{liveActivity[n.id].line}</span>}</div><button className="node-add" title={`Add child agent to ${n.name}`} aria-label={`Add child agent to ${n.name}`} onPointerDown={e=>e.stopPropagation()} onClick={()=>onAdd(n.id)}><Icon name="plus" size={14}/></button></div>;})}{!ai&&overlay?.(nodeAt,teamDrag)}{ai&&ai.boxes.map(b=><div key={b.id} className={`ai-box ${busy[b.id]?'ai-box-busy':''}`} style={{left:b.x,top:b.y,height:AI_BOX_HEIGHT,...(colorFor(b.tool)?{'--ai-color':colorFor(b.tool)}:{})}} onPointerDown={e=>e.stopPropagation()}><span className={`ai-box-mark provider-${b.tool}`}>{AILogo({id:b.tool,size:20})||b.name.slice(0,1)}</span><div><strong>{b.name}</strong><span>{busy[b.id]?`${busy[b.id]} at work now`:'Free'}</span></div></div>)}</div>{ai&&arms.length>0&&<div className="ai-legend" aria-label="What the lines mean"><span><i className="ai-legend-work"/>Works on a task</span><span><i className="ai-legend-review"/>Reviews another agent’s work</span></div>}{connecting&&<div className="canvas-help"><Icon name="tree" size={14}/>Click an agent to connect</div>}<div className="zoom-controls"><button title="Zoom out" aria-label="Zoom out" onClick={()=>zoom(-.1)}>−</button><span>{Math.round(camera.zoom*100)}%</span><button title="Zoom in" aria-label="Zoom in" onClick={()=>zoom(.1)}>+</button><span className="toolbar-divider"/><button title="Fit tree to view" aria-label="Fit tree to view" onClick={fit}><Icon name="expand" size={14}/></button></div>
  </div>;
}

// Codex-style: a turning circle while a chat answers, a blue dot when an answer is waiting unread.
function ChatState({busy,unread}){if(busy)return <span className="chat-state chat-busy" role="img" aria-label="Answering"/>;if(unread)return <span className="chat-state chat-unread" role="img" aria-label="New answer"/>;return null;}
// A dialog that keeps keys to itself is open (Settings, Help, search, a confirmation).
const modalShown=()=>Boolean(document.querySelector('[aria-modal="true"],dialog[open]'));

function Modal({children,onClose}) {const ref=useRef(null);useEffect(()=>{const previous=document.activeElement;const el=ref.current;el.querySelector('input,select,button')?.focus();const trap=e=>{if(e.key!=='Tab')return;const items=[...el.querySelectorAll('button:not([disabled]),input,select,textarea')];if(e.shiftKey&&document.activeElement===items[0]){e.preventDefault();items.at(-1)?.focus();}else if(!e.shiftKey&&document.activeElement===items.at(-1)){e.preventDefault();items[0]?.focus();}};el.addEventListener('keydown',trap);return()=>{el.removeEventListener('keydown',trap);previous?.focus();};},[]);return <div className="modal-scrim" onMouseDown={e=>{if(e.target===e.currentTarget)onClose();}}><div className="modal" role="dialog" aria-modal="true" aria-labelledby="dialog-title" ref={ref}>{children}</div></div>;}
// Agents in other projects that can be added here with their skills (not ones already in this tree).
// Agents of removed projects stay in the agent library, so they can still be added (with their skills).
function existingAgents(projects,project,library=[],profiles=[]){const here=new Set([...project.graph.nodes.map(n=>n.agentKey).filter(Boolean),...profiles.map(p=>p.id)]);const seen=new Map();for(const p of projects){if(p.id===project.id)continue;for(const n of p.graph?.nodes||[]){if(n.role==='Manager'||!n.agentKey||here.has(n.agentKey)||seen.has(n.agentKey))continue;seen.set(n.agentKey,{...n,projectName:p.name});}}for(const a of library){if(!a?.agentKey||a.role==='Manager'||here.has(a.agentKey)||seen.has(a.agentKey))continue;seen.set(a.agentKey,{...a,projectName:`${a.projectName} (removed)`});}return [...seen.values()];}
// What an agent can and may do (phase 3, main/team/assignment.ts). The role's own capabilities are always on.
function SpecialistFields({role,value,onChange}){const own=roleCapabilities(role);const perms=value.permissions??rolePermissions(role);const flip=(list,item)=>list.includes(item)?list.filter(x=>x!==item):[...list,item];return <div className="field specialist-fields"><span className="field-label">Can do</span><div className="check-row">{CAPABILITIES.map(c=><label key={c} className="check"><input type="checkbox" checked={own.includes(c)||value.capabilities.includes(c)} disabled={own.includes(c)} onChange={()=>onChange({...value,capabilities:flip(value.capabilities,c)})}/> {CAPABILITY_LABEL[c]}</label>)}</div><span className="field-label">May</span><div className="check-row">{PERMISSIONS.map(p=><label key={p} className="check"><input type="checkbox" checked={perms.includes(p)} onChange={()=>onChange({...value,permissions:flip(perms,p)})}/> {PERMISSION_LABEL[p]}</label>)}</div></div>;}

function AgentForm({node,parent,onSave,onClose,tools=[],onTest,existing=[],graph=null,statuses=[],saved=[],managers=[],profiles=[],onSaveToAgents=null,onOpenAgents=null}) {
  // Backup agents for a usage limit (BackupAgents.jsx), saved on the agent.
  const [backup,setBackup]=useState({backups:Array.isArray(node?.backups)?node.backups:[],mode:node?.backupMode==='ask'?'ask':'auto'});
  // Phase 3: what the agent can do beyond its role, and what it may do (a declared list replaces the role's).
  const [spec,setSpec]=useState({capabilities:Array.isArray(node?.capabilities)?node.capabilities:[],permissions:Array.isArray(node?.permissions)?node.permissions:null});
  // Adding an agent you already have (from another project) keeps its permanent key, so the skills
  // installed on it come along (Capabilities). Two agents with the same name stay separate.
  const [reuse,setReuse]=useState(null);
  // A saved agent (Agents page) chosen in the "+" picker, or as this project's Manager.
  const [reuseProfile,setReuseProfile]=useState(null);
  const linkedProfile=node?.profileId?profiles.find(p=>p.id===node.profileId)||null:null;
  const [managerPick,setManagerPick]=useState(node?.role==='Manager'?(node.profileId||''):'');
  const pickedManager=managerPick&&managerPick!==(node?.profileId||'')?managers.find(m=>m.id===managerPick)||null:null;
  const [role,setRole]=useState(node?.role||'');const [name,setName]=useState(node?.name||'');const [priority,setPriority]=useState(node?.priority||1);const [run,setRun]=useState(()=>agentTarget(node)||{provider:'none',model:null,effort:null});const toolStatus=tools.find(t=>t.provider===run.provider);const isAuto=run.provider==='auto'&&node?.role==='Manager';const real=Boolean(toolStatus)||isAuto;
  return <form onSubmit={e=>{e.preventDefault();if(node?.role==='Manager'&&managerPick!==(node.profileId||'')){onSave(managerPick?{savedManager:managerPick}:{detach:true});return;}if(!node&&reuseProfile){onSave(nodeFromProfile(reuseProfile));return;}if(!role)return;const keepTool=!node&&reuse&&(agentTarget(reuse)?.provider||'none')===run.provider;onSave({name:name.trim()||role,role,...(keepTool?{agent:reuse.agent??null,...(reuse.provider?{provider:reuse.provider}:{}),...(reuse.model?{model:reuse.model}:{})}:agentFieldsToSave(node,run,toolStatus,role)),...(node?{priority:Number(priority)}:{}),...(node&&node.role!=='Manager'?{backups:backup.backups,backupMode:backup.mode}:{}),...(role!=='Manager'?{capabilities:spec.capabilities,permissions:spec.permissions??undefined}:{}),...(!node&&reuse?{agentKey:reuse.agentKey}:{})});}}><div className="dialog-heading"><span className="dialog-icon"><Icon name={node?'settings':'plus'} size={21}/></span><button className="icon-button" type="button" aria-label="Close agent editor" onClick={onClose}><Icon name="close"/></button></div><h2 id="dialog-title">{node?'Configure agent':'A new teammate.'}</h2><p className="dialog-description">{node?'Give this agent a clear role in your project.':'Choose a role and the tool it runs on. Your tree takes care of the connection.'}</p>{parent&&<div className="parent-chip"><Icon name="tree" size={14}/>{parent.name}<Icon name="chevron" size={12}/><span>New agent</span><span className="auto-label">Auto-connected</span></div>}<div className="form-fields">{!node&&(existing.length>0||saved.length>0)&&<label>Add an agent you already have<select value={reuseProfile?`profile:${reuseProfile.id}`:reuse?.agentKey||''} onChange={e=>{const v=e.target.value;const p=v.startsWith('profile:')?saved.find(x=>x.id===v.slice(8))||null:null;const a=p?null:existing.find(x=>x.agentKey===v)||null;setReuseProfile(p);setReuse(a);const from=p||a;if(from){setRole(from.role);setName(from.name);setRun(agentTarget(from)||{provider:'none',model:null,effort:null});}}}><option value="">No, a new agent</option>{saved.length>0&&<optgroup label="Your saved agents">{saved.map(p=><option key={p.id} value={`profile:${p.id}`}>{p.name} ({p.role}) · {runsOnText(p)}</option>)}</optgroup>}{existing.length>0&&<optgroup label="From other projects">{existing.map(a=><option key={a.agentKey} value={a.agentKey}>{a.name} ({a.role}) · from {a.projectName}</option>)}</optgroup>}</select><small>{reuseProfile?`Follows your saved agent ${reuseProfile.name}: its name, AI, instructions and skills. Its place, connections and priority here are this project’s.`:'It keeps the skills installed on it.'}</small></label>}{node?.role==='Manager'&&(managers.length>0||node.profileId)&&<label>Manager<select value={managerPick} onChange={e=>setManagerPick(e.target.value)}><option value="">{node.profileId?'This project’s own Manager (stop following the saved one)':'This project’s own Manager'}</option>{managers.map(m=><option key={m.id} value={m.id}>{m.name} · saved Manager · {runsOnText(m)}</option>)}</select><small>{pickedManager?`${pickedManager.name} becomes this project’s one Manager, with its AI, instructions and skills. The tree and its agents stay as they are.`:'A project has one Manager. Choose a saved Manager from the Agents page to use it here.'}</small></label>}{linkedProfile&&<div className="form-note saved-agent-note"><Icon name="link" size={14}/><span>Follows the saved agent <strong>{linkedProfile.name}</strong>. Name and AI changes here reach every project that uses it; its role, instructions and skills are on the Agents page. Priority{node.role!=='Manager'?' and backups stay':' stays'} with this project.{' '}{onOpenAgents&&<button type="button" className="provider-text-link" onClick={()=>onOpenAgents(linkedProfile.id)}>Open in Agents</button>}{' '}{node.role!=='Manager'&&<button type="button" className="provider-text-link" onClick={()=>onSave({detach:true})}>Stop following it here</button>}</span></div>}<label>Role<select value={role} disabled={node?.role==='Manager'||Boolean(linkedProfile)||Boolean(reuseProfile)} required onChange={e=>setRole(e.target.value)}><option value="" disabled>Choose a role</option>{(node?.role==='Manager'?['Manager']:node&&!isAgreedRole(node.role)?[node.role,...ROLES]:ROLES).map(r=><option key={r} value={r}>{isAgreedRole(r)?r:`${r} (not an agreed role)`}</option>)}</select></label><AgentRunsOn run={run} onChange={setRun} tools={tools} customer={isCustomerApp(statuses)} canAuto={node?.role==='Manager'} problem={runProblem(run,statuses,agentTarget(node)?.provider===run.provider?node?.provider:'')} savedName={agentTarget(node)?.provider===run.provider?node?.provider:''}/>{toolStatus&&<TryAgent run={run} onTest={onTest}/>}<label>Agent name <span className="optional">Optional</span><input maxLength={48} placeholder={role?`e.g. ${role==='Builder'?'Frontend builder':role}`:'Give your agent a name'} value={name} onChange={e=>setName(e.target.value)}/></label>{node&&<label>Role priority<input type="number" min="1" max="9999" required value={priority} onChange={e=>setPriority(e.target.value)}/></label>}</div><div className="form-note"><Icon name="link" size={14}/><span>{
agentBillingNote({real,isAuto,billing:toolStatus?.billing,customer:isCustomerApp(statuses)})}
</span></div>{role&&role!=='Manager'&&<SpecialistFields role={role} value={spec} onChange={setSpec}/>}{node&&role!=='Manager'&&graph&&<BackupAgents node={node} role={role} graph={graph} statuses={statuses} value={backup} onChange={setBackup}/>}<div className="dialog-footer">{node&&!node.profileId&&node.agentKey&&onSaveToAgents&&<button className="button save-to-agents" type="button" title="Keep this agent on the Agents page to reuse it in other projects. Its skills come along." onClick={()=>onSaveToAgents(node)}><Icon name="robot" size={14}/>Save to Agents</button>}<button className="button" type="button" onClick={onClose}>Cancel</button><button className="button primary-button" type="submit" disabled={!role&&!reuseProfile}>{node?(pickedManager?`Use ${pickedManager.name}`:'Save changes'):<><Icon name="plus" size={15}/>Add agent</>}</button></div></form>;
}
// New project, with the workspace selector (Universal Workspace phase 6): where the project's files live.
// Providers that cannot be used now are disabled with the reason (workspaceProviders in workspace-ui.mjs).
createRoot(document.getElementById('root')).render(<App/>);
