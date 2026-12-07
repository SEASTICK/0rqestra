// "Build a booking platform and create a GitHub repo for me": the person asks for a new repository. The app then shows
// a card in the chat (GithubRepoCard.jsx); nothing is created until the person clicks Create there. Read here without
// an AI call, in Swedish and English.

const REPO = /\b(repo|repot|repon|repository|repositoryt|repositories|kodarkiv)\b/i;
const MAKE = /\b(skapa|skapar|skapat|gör|göra|sätt upp|sätta upp|starta|lägg upp|create|make|set up|setup|start|open|new|nytt|ny)\b/i;
const NOT = /\b(inte|ej|utan|don't|do not|never|no)\s+(?:\S+\s+){0,2}(skapa|create|make|github|repo)/i;

export function wantsNewRepo(text) {
  const t = String(text || '').slice(0, 4000);
  return /github/i.test(t) && REPO.test(t) && MAKE.test(t) && !NOT.test(t);
}

export function repoSlug(text) {
  return String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
}

const GENERIC = /^(general|new project|nytt projekt|untitled|project|projekt)( \d+)?$/i;
const WHAT = /\b(?:bygg|bygga|bygger|skapa|gör|build|make|create|develop|utveckla)\s+(?:mig\s+|me\s+)?(?:en|ett|an?|the|min|mitt|my)?\s*([\p{L}\d][\p{L}\d -]{2,40}?)(?=\s+(?:och|and|som|that|med|with|för|for|i|in|på|on)\b|[.,!?;:]|$)/iu;

// A name for the new repository: what the person asked to build, else the project's own name.
export function suggestRepoName(text, projectName) {
  const asked = WHAT.exec(String(text || ''))?.[1];
  const fromText = asked && !REPO.test(asked) && !/github/i.test(asked) ? repoSlug(asked) : '';
  if (fromText.length >= 3) return fromText;
  const fromProject = projectName && !GENERIC.test(String(projectName).trim()) ? repoSlug(projectName) : '';
  return fromProject.length >= 3 ? fromProject : 'orqestra-project';
}

export const validRepoName = (name) => /^[A-Za-z0-9_.-]{1,100}$/.test(String(name || '')) && !/^\.+$/.test(name);

// What the Manager is told alongside such a message, so it plans the work and does not refuse or try to make the
// repository itself.
export const REPO_NOTE = '\n\n[Orqestra: the app is offering the person a card to create a private GitHub repository for this project. Do not create it yourself and do not say you cannot; plan and do the work as usual. When the repository exists, the team\'s finished work is published there on its own branch with a pull request.]';
