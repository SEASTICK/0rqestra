'use strict';

const courtSelect = document.getElementById('court');
const dateInput = document.getElementById('date');
const nameInput = document.getElementById('name');
const slotsList = document.getElementById('slots');
const message = document.getElementById('message');

function today() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function showMessage(text, kind) {
  message.textContent = text || '';
  message.className = text ? kind : '';
}

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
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
  if (!courtSelect.value || !dateInput.value) {
    slotsList.replaceChildren();
    return;
  }
  const token = ++loadToken;
  const params = new URLSearchParams({ courtId: courtSelect.value, date: dateInput.value });
  const slots = await api('GET', `/api/slots?${params}`);
  if (token !== loadToken) return; // a newer request superseded this one
  slotsList.replaceChildren(...slots.map(renderSlot));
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

  const button = document.createElement('button');
  button.type = 'button';
  if (slot.booked) {
    button.className = 'cancel';
    button.textContent = 'Cancel';
    button.addEventListener('click', () => cancel(slot, button));
  } else {
    button.className = 'book';
    button.textContent = 'Book';
    button.addEventListener('click', () => book(slot, button));
  }
  li.append(time, status, button);
  return li;
}

async function book(slot, button) {
  const name = nameInput.value.trim();
  if (!name) {
    showMessage('Please enter your name before booking.', 'error');
    nameInput.focus();
    return;
  }
  button.disabled = true;
  try {
    await api('POST', '/api/bookings', {
      courtId: Number(slot.courtId), date: slot.date, start: slot.start, name,
    });
    showMessage(`Booked ${slot.start}–${slot.end} on ${slot.date}.`, 'ok');
  } catch (err) {
    showMessage(err.message, 'error');
  }
  await refresh();
}

async function cancel(slot, button) {
  button.disabled = true;
  try {
    await api('DELETE', `/api/bookings/${slot.bookingId}`);
    showMessage(`Cancelled ${slot.start}–${slot.end} on ${slot.date}.`, 'ok');
  } catch (err) {
    showMessage(err.message, 'error');
  }
  await refresh();
}

async function refresh() {
  try {
    await loadSlots();
  } catch (err) {
    showMessage(err.message, 'error');
  }
}

courtSelect.addEventListener('change', () => { showMessage(''); refresh(); });
dateInput.addEventListener('change', () => { showMessage(''); refresh(); });

(async function init() {
  dateInput.value = today();
  try {
    await loadCourts();
    await loadSlots();
  } catch (err) {
    showMessage(err.message, 'error');
  }
})();
