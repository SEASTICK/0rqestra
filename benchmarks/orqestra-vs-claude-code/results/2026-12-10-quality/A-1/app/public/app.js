'use strict';

const courtSelect = document.getElementById('court');
const dateInput = document.getElementById('date');
const nameInput = document.getElementById('name');
const slotsList = document.getElementById('slots');
const message = document.getElementById('message');

function todayLocal() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function showMessage(text, kind = 'error') {
  message.textContent = text;
  message.className = kind;
  message.hidden = false;
}

function clearMessage() {
  message.hidden = true;
  message.textContent = '';
}

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
  return data;
}

// Booker names for bookings, fetched so booked slots can show who booked them.
let bookingNames = new Map();
let loadToken = 0;

async function loadSlots() {
  const courtId = courtSelect.value;
  const date = dateInput.value;
  if (!courtId || !date) {
    slotsList.replaceChildren();
    return;
  }
  const token = ++loadToken;
  try {
    const [slots, bookings] = await Promise.all([
      api('GET', `/api/slots?courtId=${encodeURIComponent(courtId)}&date=${encodeURIComponent(date)}`),
      api('GET', '/api/bookings'),
    ]);
    if (token !== loadToken) return; // a newer load superseded this one
    bookingNames = new Map(bookings.map((b) => [b.id, b.name]));
    renderSlots(slots);
  } catch (err) {
    if (token !== loadToken) return;
    slotsList.replaceChildren();
    showMessage(err.message);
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

    const button = document.createElement('button');
    button.type = 'button';
    if (slot.booked) {
      const who = bookingNames.get(slot.bookingId);
      status.textContent = who ? `Booked by ${who}` : 'Booked';
      button.className = 'cancel';
      button.textContent = 'Cancel';
      button.addEventListener('click', () => cancel(slot, button));
    } else {
      status.textContent = 'Free';
      button.className = 'book';
      button.textContent = 'Book';
      button.addEventListener('click', () => book(slot, button));
    }
    li.append(time, status, button);
    return li;
  });
  slotsList.replaceChildren(...items);
}

async function book(slot, button) {
  const name = nameInput.value.trim();
  if (!name) {
    showMessage('Please enter your name before booking.');
    nameInput.focus();
    return;
  }
  if (name.length > 50) {
    showMessage('Name must be at most 50 characters.');
    return;
  }
  button.disabled = true;
  try {
    await api('POST', '/api/bookings', {
      courtId: Number(slot.courtId),
      date: slot.date,
      start: slot.start,
      name,
    });
    showMessage(`Booked ${slot.start}–${slot.end} on ${slot.date}.`, 'ok');
  } catch (err) {
    showMessage(err.message);
  }
  await loadSlots();
}

async function cancel(slot, button) {
  button.disabled = true;
  try {
    await api('DELETE', `/api/bookings/${slot.bookingId}`);
    showMessage(`Cancelled ${slot.start}–${slot.end} on ${slot.date}.`, 'ok');
  } catch (err) {
    showMessage(err.message);
  }
  await loadSlots();
}

async function init() {
  dateInput.value = todayLocal();
  try {
    const courts = await api('GET', '/api/courts');
    courtSelect.replaceChildren(
      ...courts.map((c) => {
        const opt = document.createElement('option');
        opt.value = String(c.id);
        opt.textContent = c.name;
        return opt;
      }),
    );
  } catch (err) {
    showMessage(err.message);
    return;
  }
  courtSelect.addEventListener('change', () => { clearMessage(); loadSlots(); });
  dateInput.addEventListener('change', () => { clearMessage(); loadSlots(); });
  await loadSlots();
}

init();
