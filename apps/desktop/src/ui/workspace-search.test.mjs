import { describe, expect, it } from 'vitest';
import { searchIndex, searchWorkspace } from './workspace-search.mjs';

const project = {
  id: 'p1', name: 'Matloggen', chatId: 'live',
  messages: [{ kind: 'user', text: 'Spara blåbär i kylskåpet' }, { kind: 'assistant', text: 'En hemlig sökfras långt efter titeln.' }],
  chats: [{ id: 'live', title: 'Veckans mat', named: true, messages: [{ text: 'Gammal ersatt text' }] },
    { id: 'saved', title: 'Inköp', messages: [{ kind: 'assistant', text: 'Köp också havregryn' }] }],
};
const general = { id: 'general', name: 'Ask anything', chatId: 'c0', chats: [{ id: 'c0', title: 'En fråga' }], messages: [{ kind: 'user', text: 'Hur fungerar en cykel?' }] };

describe('sökning i hela arbetsytan', () => {
  it('hittar projekt samt öppna och sparade chattar i varje projekt', () => {
    const index = searchIndex([project, general]);
    expect(searchWorkspace(index, 'matloggen', 'project').map(r => r.projectId)).toEqual(['p1']);
    expect(searchWorkspace(index, 'havregryn').map(r => r.chatId)).toEqual(['saved']);
    expect(searchWorkspace(index, 'cykel').map(r => r.projectId)).toEqual(['general']);
    expect(index.filter(r => r.kind === 'project')).toHaveLength(1);
  });
  it('söker i aktuell meddelandetext i stället för en gammal kopia', () => {
    const index = searchIndex([project]);
    expect(searchWorkspace(index, 'hemlig sökfras')[0]).toMatchObject({ chatId: 'live', snippet: expect.stringContaining('hemlig sökfras') });
    expect(searchWorkspace(index, 'ersatt')).toEqual([]);
  });
  it('hittar flera ord oberoende av ordning, versaler och extra mellanslag', () => {
    const index = searchIndex([project]);
    expect(searchWorkspace(index, '  KYLSKÅPET   blåbär ')[0].chatId).toBe('live');
    expect(searchWorkspace(index, 'blåbär saknas')).toEqual([]);
  });
  it('prioriterar titelträffar och filtrerar mellan projekt och chattar', () => {
    const p = { ...general, messages: [{ text: 'Veckans mat' }] };
    const index = searchIndex([p, project]);
    expect(searchWorkspace(index, 'veckans')[0].chatId).toBe('live');
    expect(searchWorkspace(index, '', 'project').every(r => r.kind === 'project')).toBe(true);
    expect(searchWorkspace(index, '', 'chat')).toHaveLength(3);
  });
  it('behåller chattidentitet även när olika projekt har samma chattid', () => {
    const index = searchIndex([project, { ...project, id: 'p2' }]);
    const found = searchWorkspace(index, 'havregryn');
    expect(found).toHaveLength(2);
    expect(new Set(found.map(r => r.key)).size).toBe(2);
    expect(found.map(r => r.projectId)).toEqual(['p1', 'p2']);
  });
  it('lägger utdraget vid träffen även långt inne i en chatt och lämnar rå text säker för React', () => {
    const p = { ...project, messages: [{ text: `${'Tidigare meddelande. '.repeat(80)}<script>needle</script>` }] };
    const found = searchWorkspace(searchIndex([p]), 'needle');
    expect(found[0].snippet).toContain('<script>needle</script>');
    expect(found[0].snippet.startsWith('…')).toBe(true);
    expect(found[0].snippet.length).toBeLessThan(183);
  });
});
