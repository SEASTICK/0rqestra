'use strict';

const courtSelect = document.getElementById('court');
const dateInput = document.getElementById('date');
const nameInput = document.getElementById('name');
const slotsList = document.getElementById('slots');
const messageBox = document.getElementById('message');

/** Bookings by id, so we can show who booked a slot. */
let bookingsById = new Map();
let loadToken = 0;

function todayLocal() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function showMessage(text, kind = 'error') {
  messageBox.textContent = text;
  messageBox.className = kind;
  messageBox.hidden = false;
}

function clearMessage() {
  messageBox.hidden = true;
  messageBox.textContent = '';
}

async function api(method, url, body) {
  const options = { method, headers: {} };
  if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  const res = await fetch(url, options);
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

async function loadSlots() {
  const courtId = courtSelect.value;
  const date = dateInput.value;
  if (!courtId || !date) {
    slotsList.replaceChildren();
    return;
  }
  const token = ++loadToken;
  const [slots, bookings] = await Promise.all([
    api('GET', `/api/slots?courtId=${encodeURIComponent(courtId)}&date=${encodeURIComponent(date)}`),
    api('GET', '/api/bookings'),
  ]);
  if (token !== loadToken) return; // a newer load superseded this one
  bookingsById = new Map(bookings.map((b) => [b.id, b]));
  renderSlots(slots);
}

function renderSlots(slots) {
  slotsList.replaceChildren(
    ...slots.map((slot) => {
      const li = document.createElement('li');
      li.dataset.slot = slot.start;
      if (slot.booked) li.classList.add('is-booked');

      const time = document.createElement('span');
      time.className = 'time';
      time.textContent = `${slot.start}–${slot.end}`;

      const status = document.createElement('span');
      status.className = 'status';
      const button = document.createElement('button');
      button.type = 'button';

      if (slot.booked) {
        const booking = bookingsById.get(slot.bookingId);
        status.textContent = booking ? `Booked by ${booking.name}` : 'Booked';
        button.className = 'cancel';
        button.textContent = 'Cancel';
        button.addEventListener('click', () => cancel(slot.bookingId, button));
      } else {
        status.textContent = 'Free';
        button.className = 'book';
        button.textContent = 'Book';
        button.addEventListener('click', () => book(slot.start, button));
      }
      li.append(time, status, button);
      return li;
    }),
  );
}

async function book(start, button) {
  const name = nameInput.value.trim();
  if (!name) {
    showMessage('Please enter your name before booking.');
    nameInput.focus();
    return;
  }
  button.disabled = true;
  try {
    await api('POST', '/api/bookings', {
      courtId: Number(courtSelect.value),
      date: dateInput.value,
      start,
      name,
    });
    showMessage(`Booked ${start} for ${name}.`, 'ok');
  } catch (err) {
    showMessage(err.message);
  }
  await refresh();
}

async function cancel(bookingId, button) {
  button.disabled = true;
  try {
    await api('DELETE', `/api/bookings/${bookingId}`);
    showMessage('Booking cancelled.', 'ok');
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
