'use strict';

const courtEl = document.getElementById('court');
const dateEl = document.getElementById('date');
const nameEl = document.getElementById('name');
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
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  let data = null;
  try { data = await res.json(); } catch { /* no body */ }
  if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
  return data;
}

let loadSeq = 0;

async function loadSlots() {
  const courtId = courtEl.value;
  const date = dateEl.value;
  if (!courtId || !date) {
    slotsEl.replaceChildren();
    return;
  }
  const seq = ++loadSeq;
  try {
    const slots = await api('GET', `/api/slots?courtId=${encodeURIComponent(courtId)}&date=${encodeURIComponent(date)}`);
    if (seq !== loadSeq) return; // a newer request superseded this one
    renderSlots(slots);
  } catch (err) {
    if (seq === loadSeq) showMessage(err.message);
  }
}

function renderSlots(slots) {
  const items = slots.map((slot) => {
    const li = document.createElement('li');
    li.dataset.slot = slot.start;
    li.className = slot.booked ? 'booked' : 'free';

    const time = document.createElement('span');
    time.className = 'time';
    time.textContent = `${slot.start} – ${slot.end}`;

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
  });
  slotsEl.replaceChildren(...items);
}

async function book(slot, btn) {
  const name = nameEl.value.trim();
  if (!name) {
    showMessage('Please enter your name before booking.');
    nameEl.focus();
    return;
  }
  if (name.length > 50) {
    showMessage('Name must be at most 50 characters.');
    return;
  }
  btn.disabled = true;
  try {
    await api('POST', '/api/bookings', { courtId: Number(slot.courtId), date: slot.date, start: slot.start, name });
    showMessage(`Booked ${slot.start}–${slot.end} on ${slot.date} for ${name}.`, 'ok');
  } catch (err) {
    showMessage(err.message);
  }
  await loadSlots();
}

async function cancel(slot, btn) {
  btn.disabled = true;
  try {
    await api('DELETE', `/api/bookings/${slot.bookingId}`);
    showMessage(`Cancelled booking ${slot.start}–${slot.end} on ${slot.date}.`, 'ok');
  } catch (err) {
    showMessage(err.message);
  }
  await loadSlots();
}

async function init() {
  dateEl.value = todayLocal();
  try {
    const courts = await api('GET', '/api/courts');
    courtEl.replaceChildren(...courts.map((c) => {
      const opt = document.createElement('option');
      opt.value = String(c.id);
      opt.textContent = c.name;
      return opt;
    }));
  } catch (err) {
    showMessage(err.message);
    return;
  }
  courtEl.addEventListener('change', () => { clearMessage(); loadSlots(); });
  dateEl.addEventListener('change', () => { clearMessage(); loadSlots(); });
  await loadSlots();
}

init();
