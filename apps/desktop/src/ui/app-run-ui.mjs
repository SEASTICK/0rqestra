// Small decisions for running and viewing the apps the team builds: what the Docker setup step shows in
// each state (DockerSetup.jsx), and how each kind of app is shown in the preview (Preview.jsx).

export const DOCKER_WHY = 'Apps the team builds run locked in a container, so they can’t touch your files or keys. Docker Desktop runs those containers on this computer.';
export const DOCKER_LICENSE = 'Docker Desktop is free for personal use, education and small businesses (under 250 employees and $10 million revenue); larger companies need a paid Docker plan.';
export const DOCKER_STEP_KEY = 'orqestra-docker-step';

const BUSY = ['starting', 'downloading', 'verifying', 'installing'];

// What the Docker card shows: a title, one line, and the one button to press (null when there is nothing to do).
export function dockerCard(view) {
  if (!view) return { tone: 'busy', title: 'Checking Docker…', text: '', action: null, busy: true, license: false };
  const busy = BUSY.includes(view.state);
  if (view.state === 'ready') return { tone: 'done', title: 'Docker is ready', text: 'Apps the team builds can run and show in the preview.', action: null, busy: false, license: false };
  if (busy) {
    const title = { starting: 'Starting Docker…', downloading: 'Downloading Docker Desktop…', verifying: 'Checking the installer…', installing: 'Installing Docker Desktop…' }[view.state];
    return { tone: 'busy', title, text: view.message || '', action: null, busy: true, license: false, progress: view.state === 'downloading' ? view.progress ?? 0 : null };
  }
  if (view.state === 'not_running') return { tone: 'todo', title: 'Docker is installed but not running', text: view.restartNeeded ? view.message : 'Start Docker Desktop; 0rqestra waits until it is ready.', action: { kind: 'start', label: 'Start Docker' }, busy: false, license: false };
  if (view.state === 'not_installed') {
    return view.canInstall
      ? { tone: 'todo', title: 'Docker is not installed', text: 'Install Docker Desktop from docker.com. Windows asks for your approval, and Docker’s installer shows each step.', action: { kind: 'install', label: 'Install Docker' }, busy: false, license: true }
      : { tone: 'todo', title: 'Docker is not installed', text: 'Install Docker Desktop from Docker’s page, open it once, then press Check again.', action: { kind: 'docs', label: 'Open Docker’s install page' }, busy: false, license: true, secondary: { kind: 'check', label: 'Check again' } };
  }
  return { tone: 'problem', title: 'Docker is not ready yet', text: view.message || 'Something went wrong.', action: { kind: 'check', label: 'Check again' }, busy: false, license: false };
}

// Should the first-time setup show the Docker step? Once, until it was finished or put off.
export function showDockerStep(storage, hasApi) {
  if (!hasApi) return false;
  try { return !storage.getItem(DOCKER_STEP_KEY); } catch { return false; }
}

// ---- App kinds in the preview ----

export const KIND_LABEL = { web: 'Website or web app', api: 'Backend / API', 'mobile-web': 'Mobile app (web)', 'mobile-native': 'Mobile app (phone only)', desktop: 'Desktop app', unknown: 'Not sure' };
export const KINDS = Object.keys(KIND_LABEL);
// Kinds that run in a Docker container (the rest: on a phone, on this computer, or not yet chosen).
export const inContainer = (kind) => kind === 'web' || kind === 'api' || kind === 'mobile-web';
// Kinds shown as a page in the preview frame.
export const inFrame = (kind) => kind === 'web' || kind === 'mobile-web';

const kindKey = (projectId, productId) => `orqestra-app-kind:${projectId}:${productId}`;
export function savedKind(storage, projectId, productId) {
  try { const v = storage.getItem(kindKey(projectId, productId)); return KINDS.includes(v) ? v : null; } catch { return null; }
}
export function saveKind(storage, projectId, productId, kind) {
  try { if (KINDS.includes(kind)) storage.setItem(kindKey(projectId, productId), kind); } catch { /* kept for this session */ }
}

// Preview widths: the switch for web apps, and a phone frame (portrait or landscape) for mobile web apps.
export const WIDTHS = { desktop: null, tablet: 820, phone: 390 };
export function frameSize(kind, device, landscape) {
  if (kind === 'mobile-web') return landscape ? { width: 844, height: 390 } : { width: 390, height: 844 };
  return WIDTHS[device] ? { width: WIDTHS[device], height: null } : null;
}

// How to run a phone-only project, by what it is made with.
export function nativeHelp(reason) {
  if (/expo/i.test(reason || '')) return ['Install Expo Go on your phone.', 'In the project folder run: npx expo start', 'Scan the QR code it shows with your phone’s camera (or Expo Go).'];
  if (/react native/i.test(reason || '')) return ['Install Android Studio (Android) or Xcode on a Mac (iPhone).', 'Start an emulator, or connect your phone with USB debugging on.', 'In the project folder run: npx react-native run-android (or run-ios)'];
  return ['Open the project in its own tool (Android Studio, Xcode or Flutter).', 'Start an emulator or connect your phone.', 'Run it from there.'];
}

// ---- The endpoint tester ----

export const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

// The tester's form is ready to send: a path on the app, and JSON (or nothing) as the body.
export function requestProblem({ method, path, body }) {
  if (!METHODS.includes(method)) return 'Choose a method.';
  if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) return 'The path starts with /, for example /api/items.';
  if (body && body.trim() && method !== 'GET') {
    try { JSON.parse(body); } catch { return 'The body is not valid JSON.'; }
  }
  return null;
}

// The answer, pretty-printed when it is JSON.
export function showBody(text, type) {
  if (!text) return '';
  if (/json/i.test(type || '') || /^\s*[[{]/.test(text)) {
    try { return JSON.stringify(JSON.parse(text), null, 2); } catch { /* not JSON after all */ }
  }
  return text;
}
