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

function showMessage(text, kind) {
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
    showMessage(err.message, 'error');
  }
}

function renderSlots(slots) {
  slotsEl.replaceChildren(
    ...slots.map((s) => {
      const li = document.createElement('li');
      li.className = 'slot' + (s.booked ? ' booked' : '');
      li.dataset.slot = s.start;

      const time = document.createElement('span');
      time.className = 'time';
      time.textContent = `${s.start}–${s.end}`;

      const status = document.createElement('span');
      status.className = 'status';
      status.textContent = s.booked ? 'Booked' : 'Free';

      const btn = document.createElement('button');
      btn.type = 'button';
      if (s.booked) {
        btn.className = 'cancel';
        btn.textContent = 'Cancel';
        btn.addEventListener('click', () => cancel(s.bookingId, btn));
      } else {
        btn.className = 'book';
        btn.textContent = 'Book';
        btn.addEventListener('click', () => book(s.start, btn));
      }
      li.append(time, status, btn);
      return li;
    }),
  );
}

async function book(start, btn) {
  const name = nameInput.value.trim();
  if (!name) {
    showMessage('Please enter your name before booking.', 'error');
    nameInput.focus();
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
    showMessage(`Booked ${start} for ${name}.`, 'ok');
  } catch (err) {
    showMessage(err.message, 'error');
  }
  await loadSlots();
}

async function cancel(bookingId, btn) {
  btn.disabled = true;
  try {
    await api('DELETE', `/api/bookings/${bookingId}`);
    showMessage('Booking cancelled.', 'ok');
  } catch (err) {
    showMessage(err.message, 'error');
  }
  await loadSlots();
}

courtSelect.addEventListener('change', () => { clearMessage(); loadSlots(); });
dateInput.addEventListener('change', () => { clearMessage(); loadSlots(); });

dateInput.value = todayLocal();
loadCourts()
  .then(loadSlots)
  .catch((err) => showMessage(err.message, 'error'));
