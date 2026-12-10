let counter = 0;
const newId = () => `${Date.now().toString(36)}-${(counter++).toString(36)}`;
export function addTodo(list, text) {
  const t = String(text ?? "").trim();
  if (!t) return [...list];
  return [...list, { id: newId(), text: t, done: false }];
}
export const toggleTodo = (list, id) => list.map((t) => (t.id === id ? { ...t, done: !t.done } : t));
export const removeTodo = (list, id) => list.filter((t) => t.id !== id);
export const remaining = (list) => list.filter((t) => !t.done).length;
