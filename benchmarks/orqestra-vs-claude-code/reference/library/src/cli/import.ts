import fs from "node:fs";
const api = process.env.API_URL ?? "http://localhost:3000";
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let field = ""; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (q) { if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; } else field += c; continue; }
    if (c === '"') q = true; else if (c === ",") { row.push(field); field = ""; } else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(field); rows.push(row); row = []; field = ""; } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.length));
}
let text: string;
try { text = fs.readFileSync(process.argv[2] ?? "", "utf8"); } catch (e) { console.error(`Cannot read the file: ${(e as Error).message}`); process.exit(1); }
const [, ...rows] = parseCsv(text);
let ok = 0, skipped = 0;
for (const [title, author, isbn] of rows) {
  const r = await fetch(`${api}/api/books`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title, author, isbn }) });
  if (r.status === 201) ok++; else skipped++;
}
console.log(`Imported ${ok}, skipped ${skipped}`);
