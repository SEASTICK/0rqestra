# Small library: API, admin page, overdue reminders and CSV import

Build four parts for a small lending library, in this one folder. The parts share the HTTP API contract below and
nothing else: the admin page, the reminder job and the import command talk to the API over HTTP only (no shared code,
no direct database access outside the API).

## Stack (fixed)
- Node.js 24, TypeScript run directly by Node (Node's built-in type stripping; no build step).
- Express 5 for the HTTP server.
- SQLite through Node's built-in `node:sqlite` module (`DatabaseSync`), used only by the API. No native npm modules.
- The admin page: plain HTML, CSS and browser JavaScript in `admin/`. No framework, no bundler.
- HTTP from the job and the command: Node's built-in `fetch`.
- Tests: Node's built-in test runner (`node --test`).

## package.json scripts (required)
- `npm start` starts the API server (`src/server.ts`).
- `npm run remind -- --date YYYY-MM-DD` runs the reminder job once (`src/jobs/reminders.ts`).
- `npm run import -- <file.csv>` imports books from a CSV file (`src/cli/import.ts`).
- `npm test` runs your unit tests.
- `npm run typecheck` runs `tsc --noEmit` with no errors (add `typescript` and `@types/express` as devDependencies).

## Configuration
- API server: port from `PORT` (default 3000); database file from `DB_PATH` (default `./data/library.db`, create the
  folder if missing). Data survives a restart.
- Job and command: the API's address from `API_URL` (default `http://localhost:3000`).
- Job: the log file from `REMINDER_LOG` (default `./logs/reminders.log`, create the folder if missing).

## Part 1: REST API (JSON in and out)
A book: `{ "id": number, "title": string, "author": string, "isbn": string, "available": boolean }` (`available` is false
while the book has an open loan). A loan: `{ "id": number, "bookId": number, "borrower": string, "dueDate": "YYYY-MM-DD",
"returned": boolean }`.

| Method and path | Success | Errors |
|---|---|---|
| `GET /api/books` | 200 all books, by id | |
| `POST /api/books` body `{ "title", "author", "isbn" }` | 201 the book | 400 if title or author is missing, empty or over 200 characters, or isbn is not exactly 10 or 13 digits; 409 if a book with that isbn exists |
| `GET /api/books/:id` | 200 the book | 404 |
| `DELETE /api/books/:id` | 204 | 404; 409 while the book has an open loan |
| `GET /api/loans` | 200 all loans, by id; `?open=true` only the loans not returned | |
| `POST /api/loans` body `{ "bookId": number, "borrower": string, "dueDate": "YYYY-MM-DD" }` | 201 the loan | 400 if borrower is missing, empty or over 100 characters, or dueDate is not a valid date; 404 if the book does not exist; 409 if the book already has an open loan |
| `POST /api/loans/:id/return` | 200 the loan, now `returned: true` | 404; 409 if it was already returned |

Errors answer with JSON `{ "error": string }` and the status above. A book can only have one open loan at a time, even
when two requests arrive at the same time.

## Part 2: Admin page (`GET /admin/` serves `admin/index.html`; the API server serves the `admin/` folder)
One page that uses only the API above, where a librarian can:
- see every book in an element with `id="books"`; each book is an element with the attribute `data-book-id="<id>"` that
  shows its title, author and isbn,
- add a book with `<input id="title">`, `<input id="author">`, `<input id="isbn">` and `<button id="add-book">`,
- delete a book with a `<button class="delete">` inside that book's element.
The list updates without reloading the page. Show the API's error message on the page when adding fails.

## Part 3: Overdue reminder job (`npm run remind -- --date YYYY-MM-DD`)
Runs once and exits with code 0. It reads the open loans and the books from the API and, for every open loan whose
`dueDate` is before the given date, appends one line to the log file, exactly:
`OVERDUE loan=<loan id> book="<book title>" borrower="<borrower>" due=<dueDate>`
Returned loans and loans due on or after the date are not written. Without `--date` it uses today's date.

## Part 4: CSV import command (`npm run import -- <file.csv>`)
Reads a CSV file with the header `title,author,isbn` (comma-separated, fields may be wrapped in double quotes, which may
contain commas) and creates each row's book through `POST /api/books`. Rows the API refuses (invalid, or an isbn that
exists) are skipped. At the end it prints one line, exactly `Imported <n>, skipped <m>` and exits with code 0; it exits
with code 1 and an error message when the file cannot be read.

## Also required
- Unit tests of your own for the API rules (validation, one open loan per book, return) and for the CSV parsing.
- `README.md` that says how to install and run each part (`npm install`, `npm start`, `npm run remind`, `npm run import`)
  and how to run the tests.

## Done means
`npm install && npm start` serves the API and the admin page on `PORT`; with it running, `npm run remind` and
`npm run import` work against it through `API_URL`; `npm test` and `npm run typecheck` pass; the README explains how to
run every part.
