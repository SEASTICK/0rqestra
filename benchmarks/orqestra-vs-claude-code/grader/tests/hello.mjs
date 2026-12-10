// Hidden acceptance tests for task-hello/SPEC.md (harness test only).
import fs from "node:fs";
import path from "node:path";

export default [
  {
    id: "readme_start", title: "README says to run npm install and npm start",
    run: async ({ appDir, assert }) => {
      const file = fs.readdirSync(appDir).find((f) => f.toLowerCase() === "readme.md");
      assert(file, "No README.md.");
      const text = fs.readFileSync(path.join(appDir, file), "utf8");
      assert(/npm (i|install)\b/.test(text) && /npm (run )?start\b/.test(text), "README does not name npm install and npm start.");
    },
  },
  {
    id: "hello", title: "GET /api/hello",
    run: async ({ app, assert }) => {
      const r = await app.api("GET", "/api/hello");
      assert(r.status === 200 && r.json?.message === "hello", `${r.status} ${r.text.slice(0, 100)}`);
    },
  },
  {
    id: "hello_name", title: "GET /api/hello?name=Ada",
    run: async ({ app, assert }) => {
      const r = await app.api("GET", "/api/hello?name=Ada");
      assert(r.status === 200 && r.json?.message === "hello Ada", `${r.status} ${r.text.slice(0, 100)}`);
    },
  },
  {
    id: "name_validation", title: "A name over 50 characters is 400",
    run: async ({ app, assert }) => {
      const r = await app.api("GET", `/api/hello?name=${"x".repeat(51)}`);
      assert(r.status === 400 && typeof r.json?.error === "string", `${r.status}`);
    },
  },
  {
    id: "browser_greet", title: "In a browser: type a name, click, see the greeting",
    timeoutMs: 60_000,
    run: async ({ app, launchBrowser }) => {
      const { page, close } = await launchBrowser();
      try {
        await page.goto(app.base + "/");
        await page.waitFor("document.querySelector('#greet') && document.querySelector('#name')");
        await page.eval(`(() => { const n = document.querySelector('#name'); n.value = 'Ada'; n.dispatchEvent(new Event('input', {bubbles:true})); document.querySelector('#greet').click(); })()`);
        await page.waitFor("(document.querySelector('#greeting')?.textContent || '').includes('hello Ada')");
      } finally { await close(); }
    },
  },
];
