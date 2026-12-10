'use strict';

const courtSelect = document.getElementById('court');
const dateInput = document.getElementById('date');
const nameInput = document.getElementById('name');
const slotsEl = document.getElementById('slots');
const messageEl = document.getElementById('message');

function todayLocal() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function showMessage(text, kind = 'error') {
  messageEl.textContent = text;
  messageEl.className = kind;
  messageEl.hidden = false;
}

function clearMessage() {
  messageEl.hidden = true;
  messageEl.textContent = '';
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
  if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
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

let renderToken = 0;

async function loadSlots() {
  const courtId = courtSelect.value;
  const date = dateInput.value;
  if (!courtId || !date) {
    slotsEl.replaceChildren();
    return;
  }
  const token = ++renderToken;
  const slots = await api('GET', `/api/slots?courtId=${encodeURIComponent(courtId)}&date=${encodeURIComponent(date)}`);
  if (token !== renderToken) return; // a newer request superseded this one
  slotsEl.replaceChildren(...slots.map(renderSlot));
}

function renderSlot(slot) {
  const li = document.createElement('li');
  li.dataset.slot = slot.start;
  li.className = slot.booked ? 'booked' : 'free';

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
}

async function book(slot, btn) {
  const name = nameInput.value.trim();
  if (!name) {
    showMessage('Please enter your name before booking.');
    nameInput.focus();
    return;
  }
  btn.disabled = true;
  try {
    await api('POST', '/api/bookings', { courtId: slot.courtId, date: slot.date, start: slot.start, name });
    showMessage(`Booked ${slot.start}–${slot.end} for ${name}.`, 'ok');
  } catch (err) {
    showMessage(err.message);
  }
  await refresh();
}

async function cancel(slot, btn) {
  btn.disabled = true;
  try {
    await api('DELETE', `/api/bookings/${slot.bookingId}`);
    showMessage(`Cancelled booking at ${slot.start}.`, 'ok');
  } catch (err) {
    showMessage(err.message);
  }
  await refresh();
}

async function refresh() {
  try {
    await loadSlots();
  } catch (err) {
    showMessage(err.message);
  }
}

courtSelect.addEventListener('change', () => { clearMessage(); refresh(); });
dateInput.addEventListener('change', () => { clearMessage(); refresh(); });

(async function init() {
  dateInput.value = todayLocal();
  try {
    await loadCourts();
    await loadSlots();
  } catch (err) {
    showMessage(err.message);
  }
})();
