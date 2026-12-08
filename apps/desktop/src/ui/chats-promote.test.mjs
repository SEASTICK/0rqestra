import { describe, expect, it } from 'vitest';
import { needsProject, promoteChat, PROMOTED_NOTE, startChat } from './chats.mjs';

const general = { id: 'general', name: 'Chats', lead: { provider: 'claude' }, memory: [{ text: 'private' }], chatId: 'c1', chats: [{ id: 'c1', title: 'New chat', updatedAt: 1 }], messages: [{ id: 'u1', kind: 'user', text: 'Build the padel booking app', attachments: [{ id: 'a'.repeat(24), name: 'sketch.png' }] }] };

describe('promoteChat', () => {
  it('moves the open conversation with its history, attachments and id', () => {
    const r = promoteChat(general, 'c1', { id: 'p1', graph: {}, messages: [] }, 5);
    expect(r.project).toMatchObject({ id: 'p1', name: 'Build the padel booking app', chatId: 'c1', promotedFrom: { projectId: 'general', chatId: 'c1', at: 5 }, lead: { provider: 'claude' } });
    expect(r.project.messages[0]).toEqual(general.messages[0]);
    expect(r.project.messages.at(-1)).toMatchObject({ kind: 'teamInfo', text: PROMOTED_NOTE });
    // Gone from Chats; the private memory of Chats does not travel.
    expect(r.general.chats.some((c) => c.id === 'c1')).toBe(false);
    expect(r.general.messages).toEqual([]);
    expect(r.project.memory).toBeUndefined();
  });
  it('moves a stored conversation and leaves the open one alone', () => {
    const two = startChat(general, 'c2', 9);
    const r = promoteChat(two, 'c1', { id: 'p2', messages: [] }, 10);
    expect(r.project.messages[0].text).toBe('Build the padel booking app');
    expect(r.general.chatId).toBe('c2');
    expect(r.general.chats.map((c) => c.id)).toEqual(['c2']);
  });
  it('promotes the open conversation of a Chats that never had a conversation list', () => {
    const bare = { id: 'general', name: 'Chats', messages: general.messages };
    const r = promoteChat(bare, undefined, { id: 'p3', messages: [] }, 7);
    expect(r.project.messages[0].text).toBe('Build the padel booking app');
    expect(r.general.messages).toEqual([]);
  });
  it('refuses an empty or unknown conversation', () => {
    expect(promoteChat({ ...general, messages: [] }, 'c1', { id: 'p' })).toBe(null);
    expect(promoteChat(general, 'nope', { id: 'p' })).toBe(null);
  });
});

describe('needsProject', () => {
  it('promotes requests to build something', () => {
    expect(needsProject('Build the padel booking app')).toBe(true);
    expect(needsProject('Bygg en hemsida för min padelklubb')).toBe(true);
    expect(needsProject('Skapa ett enkelt spel i webbläsaren')).toBe(true);
  });
  it('keeps questions, explanations and charts in Chats', () => {
    expect(needsProject('Vad är huvudstaden i Norge?')).toBe(false);
    expect(needsProject('Förklara hur appen useEffect fungerar')).toBe(false);
    expect(needsProject('Make a chart of these numbers')).toBe(false);
    expect(needsProject('Ge mig koden för en debounce-funktion')).toBe(false);
  });
  it('follows the team words', () => {
    expect(needsProject('låt teamet skriva rapporten', () => true)).toBe(true);
  });
});
