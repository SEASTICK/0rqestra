export function createDb(seed = {}) {
  const tables = { users: new Map(), orders: new Map(), outbox: [] };
  for (const u of seed.users ?? []) tables.users.set(u.id, { ...u });
  for (const o of seed.orders ?? []) tables.orders.set(o.id, { ...o });
  let next = 1000;
  const later = (fn) => new Promise((resolve, reject) => setImmediate(() => { try { resolve(fn()); } catch (e) { reject(e); } }));
  const table = (name) => { if (!tables[name] || name === "outbox") throw new Error(`No table ${name}`); return tables[name]; };
  return {
    get: (name, id) => later(() => { const row = table(name).get(id); return row ? { ...row } : null; }),
    put: (name, row) => later(() => { const saved = { ...row, id: row.id ?? `${name[0]}${next++}` }; table(name).set(saved.id, saved); return { ...saved }; }),
    all: (name) => later(() => (name === "outbox" ? tables.outbox.map((m) => ({ ...m })) : [...table(name).values()].map((r) => ({ ...r })))),
    send: (message) => later(() => { tables.outbox.push({ ...message }); }),
  };
}
