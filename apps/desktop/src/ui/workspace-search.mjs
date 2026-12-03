import { chatList, isGeneral } from './chats.mjs';

const plain = value => String(value || '').replace(/\s+/g, ' ').trim();
const lower = value => plain(value).normalize('NFC').toLocaleLowerCase();

// Den öppna chattens meddelanden finns på projektet; sparade chattar har egna meddelanden.
export function searchIndex(projects) {
  return projects.flatMap(project => {
    const projectName = isGeneral(project) ? 'Ask anything' : project.name;
    const entries = isGeneral(project) ? [] : [{ key: `project:${project.id}`, kind: 'project', projectId: project.id, title: project.name, projectName, text: '' }];
    for (const chat of chatList(project)) {
      const messages = chat.current ? project.messages : project.chats?.find(c => c.id === chat.id)?.messages;
      entries.push({ key: `chat:${project.id}:${chat.id}`, kind: 'chat', projectId: project.id, chatId: chat.id, title: chat.title, projectName,
        text: plain((messages || []).map(m => typeof m.text === 'string' ? m.text : '').join(' ')) });
    }
    return entries.map(entry => ({ ...entry, titleLower: lower(entry.title), textLower: lower(entry.text), projectLower: lower(entry.projectName) }));
  });
}

export function searchWorkspace(index, query, kind = 'all') {
  const words = lower(query).split(' ').filter(Boolean);
  return index.filter(entry => (kind === 'all' || entry.kind === kind) && words.every(word =>
    `${entry.titleLower} ${entry.projectLower} ${entry.textLower}`.includes(word)))
    .map(entry => {
      const at = words.length ? entry.textLower.indexOf(words.find(word => entry.textLower.includes(word)) || '\0') : -1;
      const start = Math.max(0, at - 55);
      return { ...entry, score: words.length && words.every(word => entry.titleLower.includes(word)) ? 2 : words.some(word => entry.titleLower.includes(word)) ? 1 : 0,
        snippet: entry.text ? `${start ? '…' : ''}${entry.text.slice(start, start + 180)}${entry.text.length > start + 180 ? '…' : ''}` : '' };
    }).sort((a, b) => b.score - a.score);
}
