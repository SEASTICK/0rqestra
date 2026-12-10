'use strict';

const courtSelect = document.getElementById('court');
const dateInput = document.getElementById('date');
const nameInput = document.getElementById('name');
const slotsEl = document.getElementById('slots');
const errorEl = document.getElementById('error');
const messageEl = document.getElementById('message');

function todayLocal() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function showError(text) {
  messageEl.hidden = true;
  errorEl.textContent = text;
  errorEl.hidden = false;
}

function showMessage(text) {
  errorEl.hidden = true;
  messageEl.textContent = text;
  messageEl.hidden = false;
}

function clearNotices() {
  errorEl.hidden = true;
  messageEl.hidden = true;
}

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  let data = null;
  try { data = await res.json(); } catch { /* no body */ }
  if (!res.ok) {
    throw new Error((data && data.error) || `Request failed (${res.status})`);
  }
  return data;
}

async function loadCourts() {
  const courts = await api('GET', '/api/courts');
  courtSelect.replaceChildren(
    ...courts.map((c) => {
      const opt = document.createElement('option');
      opt.value = String(c.id);
      opt.textContent = c.name;
      return opt;
    }),
  );
}

let loadToken = 0;

async function loadSlots() {
  const courtId = courtSelect.value;
  const date = dateInput.value;
  if (!courtId || !date) {
    slotsEl.replaceChildren();
    return;
  }
  const token = ++loadToken;
  try {
    const slots = await api('GET', `/api/slots?courtId=${encodeURIComponent(courtId)}&date=${encodeURIComponent(date)}`);
    if (token !== loadToken) return;
    renderSlots(slots);
  } catch (err) {
    if (token !== loadToken) return;
    slotsEl.replaceChildren();
    showError(err.message);
  }
}

function renderSlots(slots) {
  slotsEl.replaceChildren(
    ...slots.map((slot) => {
      const li = document.createElement('li');
      li.className = 'slot' + (slot.booked ? ' booked' : '');
      li.dataset.slot = slot.start;

      const time = document.createElement('span');
      time.className = 'time';
      time.textContent = `${slot.start}–${slot.end}`;

      const status = document.createElement('span');
      status.className = 'status';
      status.textContent = slot.booked ? 'Booked' : 'Free';

      const btn = document.createElement('button');
      btn.type = 'button';
      if (slot.booked) {
        btn.className = 'cancel';
        btn.textContent = 'Cancel';
        btn.addEventListener('click', () => cancel(slot, btn));
      } else {
        btn.className = 'book';
        btn.textContent = 'Book';
        btn.addEventListener('click', () => book(slot, btn));
      }

      li.append(time, status, btn);
      return li;
    }),
  );
}

async function book(slot, btn) {
  const name = nameInput.value.trim();
  if (!name) {
    showError('Please enter your name before booking.');
    nameInput.focus();
    return;
  }
  if (name.length > 50) {
    showError('Name must be at most 50 characters.');
    return;
  }
  btn.disabled = true;
  try {
    await api('POST', '/api/bookings', {
      courtId: Number(slot.courtId),
      date: slot.date,
      start: slot.start,
      name,
    });
    showMessage(`Booked ${slot.start}–${slot.end} on ${slot.date} for ${name}.`);
  } catch (err) {
    showError(err.message);
  }
  await loadSlots();
}

async function cancel(slot, btn) {
  if (slot.bookingId == null) return;
  btn.disabled = true;
  try {
    await api('DELETE', `/api/bookings/${slot.bookingId}`);
    showMessage(`Cancelled booking ${slot.start}–${slot.end} on ${slot.date}.`);
  } catch (err) {
    showError(err.message);
  }
  await loadSlots();
}

courtSelect.addEventListener('change', () => { clearNotices(); loadSlots(); });
dateInput.addEventListener('change', () => { clearNotices(); loadSlots(); });

(async function init() {
  dateInput.value = todayLocal();
  try {
    await loadCourts();
    await loadSlots();
  } catch (err) {
    showError(err.message);
  }
})();
