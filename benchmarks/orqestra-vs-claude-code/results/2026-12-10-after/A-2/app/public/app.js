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
    slotsList.replaceChildren();
    return;
  }
  const token = ++renderToken;
  const [slots, bookings] = await Promise.all([
    api('GET', `/api/slots?courtId=${encodeURIComponent(courtId)}&date=${encodeURIComponent(date)}`),
    api('GET', '/api/bookings'),
  ]);
  if (token !== renderToken) return; // a newer request superseded this one
  const names = new Map(bookings.map((b) => [b.id, b.name]));

  slotsList.replaceChildren(
    ...slots.map((slot) => {
      const li = document.createElement('li');
      li.className = 'slot' + (slot.booked ? ' booked' : '');
      li.dataset.slot = slot.start;

      const time = document.createElement('span');
      time.className = 'time';
      time.textContent = `${slot.start}–${slot.end}`;

      const status = document.createElement('span');
      status.className = 'status';

      const btn = document.createElement('button');
      btn.type = 'button';
      if (slot.booked) {
        status.textContent = `Booked by ${names.get(slot.bookingId) ?? 'someone'}`;
        btn.className = 'cancel';
        btn.textContent = 'Cancel';
        btn.addEventListener('click', () => cancelBooking(slot.bookingId, btn));
      } else {
        status.textContent = 'Free';
        btn.className = 'book';
        btn.textContent = 'Book';
        btn.addEventListener('click', () => book(slot.start, btn));
      }
      li.append(time, status, btn);
      return li;
    }),
  );
}

async function book(start, btn) {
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
  btn.disabled = true;
  try {
    await api('POST', '/api/bookings', {
      courtId: Number(courtSelect.value),
      date: dateInput.value,
      start,
      name,
    });
    showMessage(`Booked ${start} for ${name}.`, 'success');
  } catch (err) {
    showMessage(err.message);
  }
  await refresh();
}

async function cancelBooking(id, btn) {
  btn.disabled = true;
  try {
    await api('DELETE', `/api/bookings/${id}`);
    showMessage('Booking cancelled.', 'success');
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
