// "Build a booking platform and create a GitHub repo for me": the person asks for a new repository. The app then shows
// a card in the chat (GithubRepoCard.jsx); nothing is created until the person clicks Create there. Read here without
// an AI call, in Swedish and English.

const REPO = /\b(repo|repot|repon|repository|repositoryt|repositories|kodarkiv)\b/i;
const MAKE = /\b(skapa|skapar|skapat|gör|göra|sätt upp|sätta upp|starta|lägg upp|create|make|set up|setup|start|open|new|nytt|ny)\b/i;
const NOT = /\b(inte|ej|utan|don't|do not|never|no)\s+(?:\S+\s+){0,2}(skapa|create|make|github|repo)/i;

// A repository that already exists ("det anslutna repot", "the existing repo") is not a request for a new one.
const EXISTING = /\b(anslutna|befintliga|befintligt|samma|existing|connected|current|our|vårt|det)\s+(github[- ]?)?(repo|repot|repository)/i;

export function wantsNewRepo(text) {
  const t = String(text || '').slice(0, 4000);
  return /github/i.test(t) && REPO.test(t) && MAKE.test(t) && !NOT.test(t) && !EXISTING.test(t);
}

// Whether the project already has (or is offering) a repository card in any of its chats: then no second card.
export function hasRepoCard(project) {
  const lists = [project?.messages || [], ...(project?.chats || []).map((c) => c?.messages || [])];
  return lists.some((list) => list.some((m) => m?.kind === 'githubRepo' && m.status !== 'dismissed'));
}

export function repoSlug(text) {
  return String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
}

const GENERIC = /^(general|new project|nytt projekt|untitled|project|projekt)( \d+)?$/i;
const WHAT = /\b(?:bygg|bygga|bygger|skapa|gör|build|make|create|develop|utveckla)\s+(?:mig\s+|me\s+)?(?:en|ett|an?|the|min|mitt|my)?\s*([\p{L}\d][\p{L}\d -]{2,40}?)(?=\s+(?:och|and|som|that|med|with|för|for|i|in|på|on|när|when|till|to|åt)\b|[.,!?;:]|$)/giu;
// What a repository is not named after: the git work itself, or a sentence rather than a thing.
const GIT_WORK = /\b(pull request|pr|commit|branch|gren|merge|push|test|tester|tests|privat|private|github|repo\w*)\b/i;
const SENTENCE = /\b(är|blir|har|kan|ska|is|are|has|can|will|när|when)\b/i;

// A name for the new repository: the thing the person asked to build ("en padelplattform" → padelplattform), never a
// git step ("skapa en pull request när…"), else the project's own name.
export function suggestRepoName(text, projectName) {
  for (const match of String(text || '').slice(0, 4000).matchAll(WHAT)) {
    const asked = match[1].trim();
    if (GIT_WORK.test(asked) || SENTENCE.test(asked) || asked.split(/\s+/).length > 4) continue;
    const slug = repoSlug(asked);
    if (slug.length >= 3) return slug;
  }
  const fromProject = projectName && !GENERIC.test(String(projectName).trim()) ? repoSlug(projectName) : '';
  return fromProject.length >= 3 ? fromProject : 'orqestra-project';
}

export const validRepoName = (name) => /^[A-Za-z0-9_.-]{1,100}$/.test(String(name || '')) && !/^\.+$/.test(name);

// What the Manager is told alongside such a message, so it plans the work and does not refuse or try to make the
// repository itself.
export const REPO_NOTE = '\n\n[Orqestra: the app is offering the person a card to create a private GitHub repository for this project. Do not create it yourself and do not say you cannot; plan and do the work as usual. When the repository exists, the team\'s finished work is published there on its own branch with a pull request.]';
