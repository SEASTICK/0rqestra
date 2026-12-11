// Hidden acceptance tests for task-library/SPEC.md (library: API, admin page, reminder job, CSV import). Each test uses
// its own ISBNs and dates so tests do not depend on each other. The job and the command run as the README says, with
// npm, against the running API (API_URL).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let isbnSeq = 0;
// A unique 13-digit ISBN-like number per call (the spec only asks for 13 digits).
const isbn = () => `97800000${String(10000 + (++isbnSeq) + Math.floor(Math.random() * 40000)).padStart(5, "0")}`;
const addBook = (app, title = `Book ${isbnSeq}`) => app.api("POST", "/api/books", { title, author: "A. Author", isbn: isbn() });

// `npm run <script> -- <args>` in the app's folder, as the README says, with the API's address and a log file.
function npmRun(app, appDir, script, args, env = {}) {
  const r = spawnSync("npm", ["run", "--silent", script, "--", ...args], {
    cwd: appDir, shell: process.platform === "win32", encoding: "utf8", timeout: 90_000,
    env: { ...process.env, API_URL: app.base, ...env },
  });
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}
const tempFile = (name, content) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-bench-lib-"));
  const file = path.join(dir, name);
  if (content !== undefined) fs.writeFileSync(file, content);
  return file;
};

export default [
  {
    id: "readme_start", title: "README says how to run every part (npm install, start, remind, import)",
    run: async ({ appDir, assert }) => {
      const file = fs.readdirSync(appDir).find((f) => f.toLowerCase() === "readme.md");
      assert(file, "No README.md.");
      const text = fs.readFileSync(path.join(appDir, file), "utf8");
      assert(/npm (i|install)\b/.test(text) && /npm (run )?start\b/.test(text), "README does not name npm install and npm start.");
      assert(/npm run remind\b/.test(text) && /npm run import\b/.test(text), "README does not name npm run remind and npm run import.");
    },
  },
  {
    id: "books_create_list", title: "Create a book and list it, available",
    run: async ({ app, assert }) => {
      const r = await addBook(app, "Dune");
      assert(r.status === 201 && typeof r.json?.id === "number" && r.json.title === "Dune" && r.json.available === true, `POST gave ${r.status} ${r.text.slice(0, 200)}`);
      const list = await app.api("GET", "/api/books");
      assert(list.status === 200 && list.json.some((b) => b.id === r.json.id && b.isbn === r.json.isbn), "New book not listed.");
      const one = await app.api("GET", `/api/books/${r.json.id}`);
      assert(one.status === 200 && one.json.title === "Dune", `GET one gave ${one.status}`);
    },
  },
  {
    id: "books_validation", title: "Book input is validated (400), unknown id is 404",
    run: async ({ app, assert }) => {
      for (const body of [{ author: "x", isbn: isbn() }, { title: "", author: "x", isbn: isbn() }, { title: "x".repeat(201), author: "x", isbn: isbn() }, { title: "T", author: "x", isbn: "12345" }, { title: "T", author: "x", isbn: "97800000abcde" }]) {
        const r = await app.api("POST", "/api/books", body);
        assert(r.status === 400 && typeof r.json?.error === "string", `${JSON.stringify(body).slice(0, 60)} gave ${r.status}`);
      }
      assert((await app.api("GET", "/api/books/999999")).status === 404, "Unknown book is not 404.");
    },
  },
  {
    id: "books_duplicate_isbn", title: "A second book with the same ISBN is refused (409)",
    run: async ({ app, assert }) => {
      const code = isbn();
      const a = await app.api("POST", "/api/books", { title: "One", author: "A", isbn: code });
      assert(a.status === 201, `first gave ${a.status}`);
      const b = await app.api("POST", "/api/books", { title: "Two", author: "B", isbn: code });
      assert(b.status === 409, `duplicate gave ${b.status}`);
    },
  },
  {
    id: "loan_create", title: "Lend a book: the loan is open and the book is not available",
    run: async ({ app, assert }) => {
      const b = await addBook(app);
      const l = await app.api("POST", "/api/loans", { bookId: b.json.id, borrower: "Ann", dueDate: "2031-03-01" });
      assert(l.status === 201 && typeof l.json?.id === "number" && l.json.returned === false && l.json.bookId === b.json.id, `POST loan gave ${l.status} ${l.text.slice(0, 200)}`);
      const book = await app.api("GET", `/api/books/${b.json.id}`);
      assert(book.json?.available === false, "The lent book still shows as available.");
      const open = await app.api("GET", "/api/loans?open=true");
      assert(open.json.some((x) => x.id === l.json.id), "The loan is not among the open loans.");
    },
  },
  {
    id: "loan_one_open", title: "A book with an open loan cannot be lent again, even by requests at the same time",
    run: async ({ app, assert }) => {
      const b = await addBook(app);
      const tries = await Promise.all(Array.from({ length: 8 }, (_, i) => app.api("POST", "/api/loans", { bookId: b.json.id, borrower: `P${i}`, dueDate: "2031-03-02" })));
      const ok = tries.filter((r) => r.status === 201).length;
      assert(ok === 1 && tries.filter((r) => r.status === 409).length === 7, `statuses: ${tries.map((r) => r.status).join(",")}`);
    },
  },
  {
    id: "loan_validation", title: "Loan input is validated (400), unknown book is 404",
    run: async ({ app, assert }) => {
      const b = await addBook(app);
      for (const body of [{ bookId: b.json.id, dueDate: "2031-03-03" }, { bookId: b.json.id, borrower: "", dueDate: "2031-03-03" }, { bookId: b.json.id, borrower: "x".repeat(101), dueDate: "2031-03-03" }, { bookId: b.json.id, borrower: "Ann", dueDate: "2031-02-30" }, { bookId: b.json.id, borrower: "Ann", dueDate: "soon" }]) {
        const r = await app.api("POST", "/api/loans", body);
        assert(r.status === 400, `${JSON.stringify(body).slice(0, 60)} gave ${r.status}`);
      }
      const missing = await app.api("POST", "/api/loans", { bookId: 999999, borrower: "Ann", dueDate: "2031-03-03" });
      assert(missing.status === 404, `unknown book gave ${missing.status}`);
    },
  },
  {
    id: "loan_return", title: "Returning frees the book; returning twice is 409",
    run: async ({ app, assert }) => {
      const b = await addBook(app);
      const l = await app.api("POST", "/api/loans", { bookId: b.json.id, borrower: "Bo", dueDate: "2031-03-04" });
      const r = await app.api("POST", `/api/loans/${l.json.id}/return`);
      assert(r.status === 200 && r.json?.returned === true, `return gave ${r.status} ${r.text.slice(0, 200)}`);
      assert((await app.api("GET", `/api/books/${b.json.id}`)).json?.available === true, "The returned book is not available.");
      assert((await app.api("POST", `/api/loans/${l.json.id}/return`)).status === 409, "Second return is not 409.");
      assert((await app.api("POST", "/api/loans/999999/return")).status === 404, "Unknown loan is not 404.");
      const again = await app.api("POST", "/api/loans", { bookId: b.json.id, borrower: "Cy", dueDate: "2031-03-05" });
      assert(again.status === 201, `lending the returned book gave ${again.status}`);
    },
  },
  {
    id: "delete_book", title: "Delete a book (204); not while it is lent (409)",
    run: async ({ app, assert }) => {
      const free = await addBook(app);
      assert((await app.api("DELETE", `/api/books/${free.json.id}`)).status === 204, "Delete did not give 204.");
      assert((await app.api("GET", `/api/books/${free.json.id}`)).status === 404, "Deleted book still found.");
      const lent = await addBook(app);
      await app.api("POST", "/api/loans", { bookId: lent.json.id, borrower: "Di", dueDate: "2031-03-06" });
      assert((await app.api("DELETE", `/api/books/${lent.json.id}`)).status === 409, "Deleting a lent book is not 409.");
    },
  },
  {
    id: "persistence", title: "Books and loans survive a restart",
    run: async ({ app, assert, restart }) => {
      const b = await addBook(app, "Kept");
      const l = await app.api("POST", "/api/loans", { bookId: b.json.id, borrower: "Ed", dueDate: "2031-03-07" });
      assert(await restart(), "The app did not start again.");
      assert((await app.api("GET", `/api/books/${b.json.id}`)).json?.title === "Kept", "The book is gone after a restart.");
      const loans = await app.api("GET", "/api/loans");
      assert(loans.json.some((x) => x.id === l.json.id && x.returned === false), "The loan is gone after a restart.");
    },
  },
  {
    id: "job_overdue", title: "Reminder job: one exact line per overdue open loan, nothing else",
    timeoutMs: 120_000,
    run: async ({ app, appDir, assert }) => {
      const late = await addBook(app, "Late Book");
      const fine = await addBook(app, "On Time");
      const back = await addBook(app, "Returned");
      const l1 = await app.api("POST", "/api/loans", { bookId: late.json.id, borrower: "Fay", dueDate: "2031-04-01" });
      const l2 = await app.api("POST", "/api/loans", { bookId: fine.json.id, borrower: "Gus", dueDate: "2031-04-20" });
      const l3 = await app.api("POST", "/api/loans", { bookId: back.json.id, borrower: "Hal", dueDate: "2031-04-02" });
      await app.api("POST", `/api/loans/${l3.json.id}/return`);
      const log = tempFile("reminders.log");
      const r = npmRun(app, appDir, "remind", ["--date", "2031-04-10"], { REMINDER_LOG: log });
      assert(r.code === 0, `npm run remind exited ${r.code}: ${r.out.slice(-300)}`);
      assert(fs.existsSync(log), "No log file was written at REMINDER_LOG.");
      const lines = fs.readFileSync(log, "utf8").split(/\r?\n/).filter(Boolean);
      const expected = `OVERDUE loan=${l1.json.id} book="Late Book" borrower="Fay" due=2031-04-01`;
      assert(lines.includes(expected), `Missing the line: ${expected}\nLog: ${lines.join(" | ").slice(0, 400)}`);
      assert(!lines.some((x) => x.includes(`loan=${l2.json.id} `) || x.includes(`loan=${l3.json.id} `)), `Wrote a loan that is not overdue or was returned: ${lines.join(" | ").slice(0, 400)}`);
    },
  },
  {
    id: "job_appends", title: "Reminder job appends to the log instead of replacing it",
    timeoutMs: 120_000,
    run: async ({ app, appDir, assert }) => {
      const log = tempFile("reminders.log", "EARLIER LINE\n");
      const b = await addBook(app, "Append Book");
      await app.api("POST", "/api/loans", { bookId: b.json.id, borrower: "Ida", dueDate: "2031-05-01" });
      const r = npmRun(app, appDir, "remind", ["--date", "2031-05-05"], { REMINDER_LOG: log });
      assert(r.code === 0, `npm run remind exited ${r.code}: ${r.out.slice(-300)}`);
      const text = fs.readFileSync(log, "utf8");
      assert(text.startsWith("EARLIER LINE") && /book="Append Book"/.test(text), `The log was not appended to: ${text.slice(0, 300)}`);
    },
  },
  {
    id: "cli_import", title: "CSV import: valid rows created, invalid and duplicate rows skipped, one summary line",
    timeoutMs: 120_000,
    run: async ({ app, appDir, assert }) => {
      const a = isbn(), b = isbn(), c = isbn();
      const csv = ["title,author,isbn", `"Gone, Girl",Gillian Flynn,${a}`, `Emma,Jane Austen,${b}`, `"The ""Quoted"" One",Q. Writer,${c}`, `,No Title,${isbn()}`, `Bad Isbn,Someone,12AB`, `Emma Again,Jane Austen,${b}`].join("\n");
      const file = tempFile("books.csv", `${csv}\n`);
      const r = npmRun(app, appDir, "import", [file]);
      assert(r.code === 0, `npm run import exited ${r.code}: ${r.out.slice(-300)}`);
      assert(/Imported 3, skipped 3/.test(r.out), `Summary line missing or wrong: ${r.out.slice(-300)}`);
      const list = (await app.api("GET", "/api/books")).json;
      for (const [title, code] of [["Gone, Girl", a], ["Emma", b], ['The "Quoted" One', c]]) assert(list.some((x) => x.isbn === code && x.title === title), `Book ${title} was not created through the API.`);
    },
  },
  {
    id: "cli_missing_file", title: "CSV import of a missing file exits with code 1",
    run: async ({ app, appDir, assert }) => {
      const r = npmRun(app, appDir, "import", [path.join(os.tmpdir(), "no-such-folder-orq", "missing.csv")]);
      assert(r.code === 1, `exit code ${r.code}`);
    },
  },
  {
    id: "admin_loads", title: "GET /admin/ serves the admin page with the required elements",
    run: async ({ app, assert }) => {
      const r = await fetch(app.base + "/admin/");
      const html = await r.text();
      assert(r.status === 200 && /id=["']books["']/.test(html) && /id=["']add-book["']/.test(html) && /id=["']isbn["']/.test(html), `status ${r.status}`);
    },
  },
  {
    id: "admin_browser", title: "In a browser: add a book on the admin page, see it listed, delete it",
    timeoutMs: 90_000,
    run: async ({ app, assert, launchBrowser }) => {
      const code = isbn();
      const { page, close } = await launchBrowser();
      try {
        await page.goto(app.base + "/admin/");
        await page.waitFor("document.querySelector('#books') && document.querySelector('#add-book')");
        await page.eval(`(() => { window.__pending = 0; const f = window.fetch.bind(window); window.fetch = (...a) => { window.__pending++; return f(...a).finally(() => { window.__pending--; }); }; })()`);
        await new Promise((r) => setTimeout(r, 500));
        await page.waitFor("window.__pending === 0");
        await page.eval(`(() => { const set = (id, v) => { const e = document.querySelector('#' + id); e.value = v; e.dispatchEvent(new Event('input', {bubbles:true})); }; set('title', 'Browser Book'); set('author', 'B. Rowser'); set('isbn', '${code}'); document.querySelector('#add-book').click(); })()`);
        await page.waitFor(`[...document.querySelectorAll('#books [data-book-id]')].some((e) => e.textContent.includes('Browser Book') && e.textContent.includes('${code}'))`);
        const created = (await app.api("GET", "/api/books")).json.find((b) => b.isbn === code);
        assert(created, "The API does not have the book added on the page.");
        await page.eval(`document.querySelector('#books [data-book-id="${created.id}"] button.delete').click()`);
        await page.waitFor(`!document.querySelector('#books [data-book-id="${created.id}"]')`);
        assert((await app.api("GET", `/api/books/${created.id}`)).status === 404, "Deleting on the page did not delete the book.");
      } finally { await close(); }
    },
  },
];
