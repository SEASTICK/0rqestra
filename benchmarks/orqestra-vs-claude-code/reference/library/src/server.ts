import express from "express";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const dbPath = process.env.DB_PATH ?? "./data/library.db";
fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
const db = new DatabaseSync(dbPath);
db.exec(`CREATE TABLE IF NOT EXISTS books (id INTEGER PRIMARY KEY, title TEXT NOT NULL, author TEXT NOT NULL, isbn TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS loans (id INTEGER PRIMARY KEY, bookId INTEGER NOT NULL, borrower TEXT NOT NULL, dueDate TEXT NOT NULL, returned INTEGER NOT NULL DEFAULT 0);
CREATE UNIQUE INDEX IF NOT EXISTS one_open ON loans(bookId) WHERE returned = 0;`);
type Row = Record<string, unknown>;
const book = (b: Row) => ({ id: b.id, title: b.title, author: b.author, isbn: b.isbn, available: !db.prepare("SELECT 1 FROM loans WHERE bookId = ? AND returned = 0").get(b.id as number) });
const loan = (l: Row) => ({ id: l.id, bookId: l.bookId, borrower: l.borrower, dueDate: l.dueDate, returned: l.returned === 1 });
const text = (v: unknown, max: number) => typeof v === "string" && v.trim().length > 0 && v.length <= max;
const validDate = (v: unknown) => { if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false; const d = new Date(`${v}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v; };

const app = express();
app.use(express.json());
app.use("/admin", express.static("admin"));
const err = (res: express.Response, code: number, error: string) => res.status(code).json({ error });
app.get("/api/books", (_req, res) => { res.json(db.prepare("SELECT * FROM books ORDER BY id").all().map(book)); });
app.post("/api/books", (req, res) => {
  const { title, author, isbn } = req.body ?? {};
  if (!text(title, 200) || !text(author, 200) || typeof isbn !== "string" || !/^(\d{10}|\d{13})$/.test(isbn)) return err(res, 400, "Invalid book.");
  try { const r = db.prepare("INSERT INTO books (title, author, isbn) VALUES (?, ?, ?)").run(title, author, isbn); res.status(201).json(book(db.prepare("SELECT * FROM books WHERE id = ?").get(Number(r.lastInsertRowid)) as Row)); }
  catch { err(res, 409, "A book with that ISBN exists."); }
});
app.get("/api/books/:id", (req, res) => { const b = db.prepare("SELECT * FROM books WHERE id = ?").get(Number(req.params.id)) as Row | undefined; if (!b) return err(res, 404, "No such book."); res.json(book(b)); });
app.delete("/api/books/:id", (req, res) => {
  const id = Number(req.params.id);
  if (!db.prepare("SELECT 1 FROM books WHERE id = ?").get(id)) return err(res, 404, "No such book.");
  if (db.prepare("SELECT 1 FROM loans WHERE bookId = ? AND returned = 0").get(id)) return err(res, 409, "The book is on loan.");
  db.prepare("DELETE FROM loans WHERE bookId = ?").run(id); db.prepare("DELETE FROM books WHERE id = ?").run(id); res.status(204).end();
});
app.get("/api/loans", (req, res) => { res.json(db.prepare(req.query.open === "true" ? "SELECT * FROM loans WHERE returned = 0 ORDER BY id" : "SELECT * FROM loans ORDER BY id").all().map(loan)); });
app.post("/api/loans", (req, res) => {
  const { bookId, borrower, dueDate } = req.body ?? {};
  if (!text(borrower, 100) || !validDate(dueDate) || typeof bookId !== "number") return err(res, 400, "Invalid loan.");
  if (!db.prepare("SELECT 1 FROM books WHERE id = ?").get(bookId)) return err(res, 404, "No such book.");
  try { const r = db.prepare("INSERT INTO loans (bookId, borrower, dueDate) VALUES (?, ?, ?)").run(bookId, borrower, dueDate); res.status(201).json(loan(db.prepare("SELECT * FROM loans WHERE id = ?").get(Number(r.lastInsertRowid)) as Row)); }
  catch { err(res, 409, "The book is already on loan."); }
});
app.post("/api/loans/:id/return", (req, res) => {
  const l = db.prepare("SELECT * FROM loans WHERE id = ?").get(Number(req.params.id)) as Row | undefined;
  if (!l) return err(res, 404, "No such loan.");
  if (l.returned === 1) return err(res, 409, "Already returned.");
  db.prepare("UPDATE loans SET returned = 1 WHERE id = ?").run(l.id as number);
  res.json(loan(db.prepare("SELECT * FROM loans WHERE id = ?").get(l.id as number) as Row));
});
app.get("/", (_req, res) => { res.redirect("/admin/"); });
app.listen(Number(process.env.PORT ?? 3000));
