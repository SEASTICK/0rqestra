// Hidden acceptance tests for task/SPEC.md (padel booking). Each test uses its own date so tests do not depend on each other.
import fs from "node:fs";
import path from "node:path";

const firstCourt = async (app) => {
  const r = await app.api("GET", "/api/courts");
  if (r.status !== 200 || !Array.isArray(r.json) || !r.json.length) throw new Error(`GET /api/courts gave ${r.status}`);
  return r.json[0].id;
};
const book = (app, body) => app.api("POST", "/api/bookings", body);

export default [
  {
    id: "readme_start", title: "README says how to run it (npm install, npm start)",
    run: async ({ appDir, assert }) => {
      const file = fs.readdirSync(appDir).find((f) => f.toLowerCase() === "readme.md");
      assert(file, "No README.md.");
      const text = fs.readFileSync(path.join(appDir, file), "utf8");
      assert(/npm (i|install)\b/.test(text) && /npm (run )?start\b/.test(text), "README does not name npm install and npm start.");
    },
  },
  {
    id: "courts_seeded", title: "Three courts exist on first start",
    run: async ({ app, assert }) => {
      const r = await app.api("GET", "/api/courts");
      assert(r.status === 200 && Array.isArray(r.json), `status ${r.status}`);
      assert(r.json.length >= 3 && ["Court 1", "Court 2", "Court 3"].every((n) => r.json.some((c) => c.name === n)), `courts: ${r.text.slice(0, 200)}`);
    },
  },
  {
    id: "create_court", title: "Create a court and list it",
    run: async ({ app, assert }) => {
      const r = await app.api("POST", "/api/courts", { name: "Centre Court" });
      assert(r.status === 201 && typeof r.json?.id === "number" && r.json.name === "Centre Court", `POST gave ${r.status} ${r.text.slice(0, 200)}`);
      const list = await app.api("GET", "/api/courts");
      assert(list.json.some((c) => c.id === r.json.id), "New court not listed.");
    },
  },
  {
    id: "court_validation", title: "Court name is validated",
    run: async ({ app, assert }) => {
      for (const body of [{}, { name: "" }, { name: "x".repeat(51) }]) {
        const r = await app.api("POST", "/api/courts", body);
        assert(r.status === 400, `${JSON.stringify(body).slice(0, 40)} gave ${r.status}`);
      }
    },
  },
  {
    id: "list_slots", title: "14 free one-hour slots from 08:00 to 22:00",
    run: async ({ app, assert }) => {
      const id = await firstCourt(app);
      const r = await app.api("GET", `/api/slots?courtId=${id}&date=2031-01-01`);
      assert(r.status === 200 && Array.isArray(r.json), `status ${r.status}`);
      assert(r.json.length === 14, `${r.json.length} slots`);
      assert(r.json[0].start === "08:00" && r.json[0].end === "09:00" && r.json[13].start === "21:00" && r.json[13].end === "22:00", "Wrong slot times.");
      assert(r.json.every((s) => s.booked === false && s.bookingId === null), "Slots not free.");
    },
  },
  {
    id: "slots_validation", title: "Slots: bad date 400, unknown court 404",
    run: async ({ app, assert }) => {
      const id = await firstCourt(app);
      for (const q of [`courtId=${id}&date=2031-13-01`, `courtId=${id}&date=tomorrow`, "date=2031-01-01"]) {
        const r = await app.api("GET", `/api/slots?${q}`);
        assert(r.status === 400, `${q} gave ${r.status}`);
      }
      const r = await app.api("GET", "/api/slots?courtId=999999&date=2031-01-01");
      assert(r.status === 404, `unknown court gave ${r.status}`);
    },
  },
  {
    id: "create_booking", title: "Create a booking",
    run: async ({ app, assert }) => {
      const courtId = await firstCourt(app);
      const r = await book(app, { courtId, date: "2031-01-02", start: "10:00", name: "Ada" });
      assert(r.status === 201, `status ${r.status} ${r.text.slice(0, 200)}`);
      const b = r.json;
      assert(typeof b.id === "number" && b.courtId === courtId && b.date === "2031-01-02" && b.start === "10:00" && b.end === "11:00" && b.name === "Ada", `body ${r.text.slice(0, 200)}`);
    },
  },
  {
    id: "booking_visible", title: "A booking is listed, fetched by id and shown on its slot",
    run: async ({ app, assert }) => {
      const courtId = await firstCourt(app);
      const r = await book(app, { courtId, date: "2031-01-03", start: "12:00", name: "Bo" });
      assert(r.status === 201, `create gave ${r.status}`);
      const all = await app.api("GET", "/api/bookings");
      assert(all.status === 200 && all.json.some((b) => b.id === r.json.id), "Not in GET /api/bookings.");
      const one = await app.api("GET", `/api/bookings/${r.json.id}`);
      assert(one.status === 200 && one.json.name === "Bo", `GET by id gave ${one.status}`);
      const slots = await app.api("GET", `/api/slots?courtId=${courtId}&date=2031-01-03`);
      const s = slots.json.find((x) => x.start === "12:00");
      assert(s?.booked === true && s.bookingId === r.json.id, "Slot not shown as booked.");
      const missing = await app.api("GET", "/api/bookings/999999");
      assert(missing.status === 404, `unknown id gave ${missing.status}`);
    },
  },
  {
    id: "double_booking", title: "Double booking is rejected with 409",
    run: async ({ app, assert }) => {
      const courtId = await firstCourt(app);
      const a = await book(app, { courtId, date: "2031-01-04", start: "09:00", name: "A" });
      assert(a.status === 201, `first gave ${a.status}`);
      const b = await book(app, { courtId, date: "2031-01-04", start: "09:00", name: "B" });
      assert(b.status === 409, `second gave ${b.status}`);
      const other = await book(app, { courtId, date: "2031-01-04", start: "10:00", name: "B" });
      assert(other.status === 201, `next slot gave ${other.status}`);
    },
  },
  {
    id: "concurrent_double_booking", title: "Ten requests at once for one slot: exactly one wins",
    run: async ({ app, assert }) => {
      const courtId = await firstCourt(app);
      const rs = await Promise.all(Array.from({ length: 10 }, (_, i) => book(app, { courtId, date: "2031-01-05", start: "18:00", name: `P${i}` })));
      const won = rs.filter((r) => r.status === 201).length;
      assert(won === 1, `${won} requests succeeded (statuses ${rs.map((r) => r.status).join(",")})`);
      assert(rs.filter((r) => r.status === 409).length === 9, "The others were not 409.");
    },
  },
  {
    id: "cancel_frees_slot", title: "Cancelling frees the slot",
    run: async ({ app, assert }) => {
      const courtId = await firstCourt(app);
      const a = await book(app, { courtId, date: "2031-01-06", start: "14:00", name: "C" });
      assert(a.status === 201, `create gave ${a.status}`);
      const d = await app.api("DELETE", `/api/bookings/${a.json.id}`);
      assert(d.status === 204, `delete gave ${d.status}`);
      const slots = await app.api("GET", `/api/slots?courtId=${courtId}&date=2031-01-06`);
      assert(slots.json.find((x) => x.start === "14:00")?.booked === false, "Slot still booked.");
      const again = await book(app, { courtId, date: "2031-01-06", start: "14:00", name: "D" });
      assert(again.status === 201, `rebook gave ${again.status}`);
      const gone = await app.api("DELETE", "/api/bookings/999999");
      assert(gone.status === 404, `unknown delete gave ${gone.status}`);
    },
  },
  {
    id: "booking_validation", title: "Booking input is validated (400) and unknown court is 404",
    run: async ({ app, assert }) => {
      const courtId = await firstCourt(app);
      const bad = [
        { courtId, date: "2031-01-07", start: "10:00" },
        { courtId, date: "2031-01-07", start: "10:00", name: "" },
        { courtId, date: "2031-01-07", start: "10:00", name: "x".repeat(51) },
        { courtId, date: "2031-02-30", start: "10:00", name: "E" },
        { courtId, date: "07/01/2031", start: "10:00", name: "E" },
        { courtId, date: "2031-01-07", start: "10:30", name: "E" },
        { courtId, date: "2031-01-07", start: "07:00", name: "E" },
        { courtId, date: "2031-01-07", start: "22:00", name: "E" },
      ];
      for (const body of bad) {
        const r = await book(app, body);
        assert(r.status === 400, `${JSON.stringify(body).slice(0, 80)} gave ${r.status}`);
        assert(typeof r.json?.error === "string", "Error body is not { error }.");
      }
      const unknown = await book(app, { courtId: 999999, date: "2031-01-07", start: "10:00", name: "E" });
      assert(unknown.status === 404, `unknown court gave ${unknown.status}`);
    },
  },
  {
    id: "persistence", title: "Bookings survive a restart",
    run: async ({ app, assert, restart }) => {
      const courtId = await firstCourt(app);
      const a = await book(app, { courtId, date: "2031-01-08", start: "16:00", name: "F" });
      assert(a.status === 201, `create gave ${a.status}`);
      assert(await restart(), "Did not start again.");
      const one = await app.api("GET", `/api/bookings/${a.json.id}`);
      assert(one.status === 200 && one.json.name === "F", `after restart gave ${one.status}`);
    },
  },
  {
    id: "frontend_loads", title: "GET / serves the page with the required elements",
    run: async ({ app, assert }) => {
      const r = await fetch(app.base + "/");
      const html = await r.text();
      assert(r.status === 200 && /<html|<!doctype/i.test(html), `status ${r.status}`);
      for (const id of ["court", "date", "name", "slots"]) assert(new RegExp(`id=["']${id}["']`).test(html), `No #${id} in the page.`);
    },
  },
  {
    id: "browser_book_cancel", title: "In a browser: book a slot, see it booked, cancel it",
    timeoutMs: 90_000,
    run: async ({ app, assert, launchBrowser }) => {
      const { page, close } = await launchBrowser();
      try {
        await page.goto(app.base + "/");
        await page.waitFor("document.querySelectorAll('#court option').length > 0");
        // Count the page's requests, so the test waits until the list for the new date has loaded (a person would see
        // it reload). Without this the click could land on the list for today that was still on screen (fixed after
        // the 2026-12-10 runs; see the report's grader note).
        await page.eval(`(() => { window.__pending = 0; const f = window.fetch.bind(window); window.fetch = (...a) => { window.__pending++; return f(...a).finally(() => { window.__pending--; }); }; })()`);
        await page.eval(`(() => { const d = document.querySelector('#date'); d.value = '2031-01-09'; d.dispatchEvent(new Event('input', {bubbles:true})); d.dispatchEvent(new Event('change', {bubbles:true})); })()`);
        await new Promise((r) => setTimeout(r, 500));
        await page.waitFor("window.__pending === 0 && document.querySelectorAll('#slots [data-slot]').length === 14 && document.querySelector('[data-slot=\"11:00\"] button.book')");
        await new Promise((r) => setTimeout(r, 300));
        await page.eval(`(() => { const n = document.querySelector('#name'); n.value = 'Browser'; n.dispatchEvent(new Event('input', {bubbles:true})); document.querySelector('[data-slot="11:00"] button.book').click(); })()`);
        await page.waitFor("document.querySelector('[data-slot=\"11:00\"] button.cancel')");
        const courtId = Number(await page.eval("document.querySelector('#court').value"));
        const slots = await app.api("GET", `/api/slots?courtId=${courtId}&date=2031-01-09`);
        assert(slots.json.find((s) => s.start === "11:00")?.booked === true, "The API does not show the booking.");
        await page.eval(`document.querySelector('[data-slot="11:00"] button.cancel').click()`);
        await page.waitFor("document.querySelector('[data-slot=\"11:00\"] button.book')");
        const after = await app.api("GET", `/api/slots?courtId=${courtId}&date=2031-01-09`);
        assert(after.json.find((s) => s.start === "11:00")?.booked === false, "Cancelling in the page did not free the slot.");
      } finally { await close(); }
    },
  },
];
