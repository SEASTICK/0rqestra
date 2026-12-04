// The question of the app's confirm dialog (Confirm.jsx): the first paragraph is the heading,
// the paragraphs after it (split on a blank line) explain it.
export function splitQuestion(question) {
  const [title = '', ...rest] = String(question).split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  return { title, body: rest };
}
