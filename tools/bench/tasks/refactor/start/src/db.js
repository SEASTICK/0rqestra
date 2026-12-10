// A small in-memory database with a Node-style callback API: every call answers later with cb(err, result).
export function createDb(seed = {}) {
  const tables = { users: new Map(), orders: new Map(), outbox: [] };
  for (const u of seed.users ?? []) tables.users.set(u.id, { ...u });
  for (const o of seed.orders ?? []) tables.orders.set(o.id, { ...o });
  let next = 1000;
  const later = (fn) => setImmediate(fn);
  return {
    get(table, id, cb) {
      later(() => {
        if (!tables[table] || table === "outbox") return cb(new Error(`No table ${table}`));
        const row = tables[table].get(id);
        cb(null, row ? { ...row } : null);
      });
    },
    put(table, row, cb) {
      later(() => {
        if (!tables[table] || table === "outbox") return cb(new Error(`No table ${table}`));
        const saved = { ...row, id: row.id ?? `${table[0]}${next++}` };
        tables[table].set(saved.id, saved);
        cb(null, { ...saved });
      });
    },
    all(table, cb) {
      later(() => {
        if (table === "outbox") return cb(null, tables.outbox.map((m) => ({ ...m })));
        if (!tables[table]) return cb(new Error(`No table ${table}`));
        cb(null, [...tables[table].values()].map((r) => ({ ...r })));
      });
    },
    send(message, cb) {
      later(() => {
        tables.outbox.push({ ...message });
        cb(null);
      });
    },
  };
}
