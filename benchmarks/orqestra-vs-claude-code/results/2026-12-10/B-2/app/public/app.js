'use strict';

const court = document.querySelector('#court');
const date = document.querySelector('#date');
const nameInput = document.querySelector('#name');
const message = document.querySelector('#message');
const slots = document.querySelector('#slots');

let busy = false;

const today = new Date();
const year = String(today.getFullYear()).padStart(4, '0');
const month = String(today.getMonth() + 1).padStart(2, '0');
const day = String(today.getDate()).padStart(2, '0');
date.value = `${year}-${month}-${day}`;

function showMessage(text, isError = false) {
  message.classList.toggle('error', isError);
  message.textContent = text;
}

function setBusy(value) {
  busy = value;
  court.disabled = value || court.options.length === 0;
  date.disabled = court.disabled;
  slots.setAttribute('aria-busy', String(value));

  for (const button of slots.querySelectorAll('button')) {
    button.disabled = value;
  }
}

async function runRequest(action, successMessage = '') {
  if (busy) return;

  showMessage('');
  setBusy(true);
  try {
    await action();
    showMessage(successMessage);
  } catch (error) {
    showMessage(error.message, true);
  } finally {
    setBusy(false);
  }
}

async function request(path, options) {
  let response;
  try {
    response = await fetch(path, options);
  } catch {
    throw new Error('Could not reach the booking server. Please try again.');
  }

  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error || `Request failed (${response.status}).`);
  }

  if (response.status === 204) return;
  return response.json();
}

function renderSlots(items) {
  const cards = document.createDocumentFragment();

  for (const slot of items) {
    const card = document.createElement('article');
    card.className = slot.booked ? 'slot booked' : 'slot free';
    card.dataset.slot = slot.start;

    const time = document.createElement('h3');
    time.textContent = `${slot.start}–${slot.end}`;

    const status = document.createElement('p');
    status.className = 'slot-status';
    status.textContent = slot.booked ? 'Booked' : 'Free';

    const button = document.createElement('button');
    button.type = 'button';
    button.className = slot.booked ? 'cancel' : 'book';
    button.textContent = slot.booked ? 'Cancel' : 'Book';
    button.setAttribute('aria-label', `${button.textContent} ${time.textContent}`);
    button.disabled = busy;
    button.addEventListener('click', () => {
      if (slot.booked) {
        cancelBooking(slot.bookingId);
      } else {
        bookSlot(slot.start);
      }
    });

    card.append(time, status, button);
    cards.append(card);
  }

  slots.replaceChildren(cards);
}

async function loadSlots() {
  slots.replaceChildren();
  if (!court.value || !date.value) return;

  const query = new URLSearchParams({ courtId: court.value, date: date.value });
  renderSlots(await request(`/api/slots?${query}`));
}

function bookSlot(start) {
  const name = nameInput.value.trim();
  if (!name) {
    showMessage('Please enter your name', true);
    nameInput.focus();
    return;
  }

  runRequest(async () => {
    await request('/api/bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        courtId: Number(court.value),
        date: date.value,
        start,
        name,
      }),
    });
    await loadSlots();
  }, 'Slot booked.');
}

function cancelBooking(bookingId) {
  runRequest(async () => {
    await request(`/api/bookings/${bookingId}`, { method: 'DELETE' });
    await loadSlots();
  }, 'Booking cancelled.');
}

court.addEventListener('change', () => runRequest(loadSlots));
date.addEventListener('change', () => runRequest(loadSlots));

runRequest(async () => {
  const courts = await request('/api/courts');
  for (const item of courts) {
    const option = document.createElement('option');
    option.value = String(item.id);
    option.textContent = item.name;
    court.append(option);
  }
  await loadSlots();
});