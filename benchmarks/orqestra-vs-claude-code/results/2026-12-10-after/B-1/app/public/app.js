const court = document.querySelector('#court');
const date = document.querySelector('#date');
const nameInput = document.querySelector('#name');
const slotsList = document.querySelector('#slots');
const errorMessage = document.querySelector('#error');
const statusMessage = document.querySelector('#status');

let latestLoad = 0;

const today = new Date();
const year = today.getFullYear();
const month = String(today.getMonth() + 1).padStart(2, '0');
const day = String(today.getDate()).padStart(2, '0');
date.value = `${year}-${month}-${day}`;

async function request(path, options) {
  const response = await fetch(path, options);
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error || `Request failed (${response.status}).`);
  }

  if (response.status !== 204) {
    return response.json();
  }
}

function renderSlots(slots) {
  slotsList.replaceChildren(...slots.map((slot) => {
    const row = document.createElement('li');
    row.dataset.slot = slot.start;

    const time = document.createElement('span');
    time.className = 'slot-time';
    time.textContent = `${slot.start}–${slot.end}`;

    const availability = document.createElement('span');
    availability.className = 'availability';
    availability.textContent = slot.booked ? 'Booked' : 'Available';

    const button = document.createElement('button');
    button.type = 'button';
    button.className = slot.booked ? 'cancel' : 'book';
    button.textContent = slot.booked ? 'Cancel' : 'Book';
    button.setAttribute('aria-label', `${button.textContent} ${slot.start} slot`);
    button.addEventListener('click', () => changeBooking(slot));

    row.append(time, availability, button);
    return row;
  }));
}

async function loadSlots() {
  const load = ++latestLoad;
  slotsList.replaceChildren();
  statusMessage.textContent = '';

  if (!court.value) return;
  if (!date.value) {
    errorMessage.textContent = 'Choose a date to see time slots.';
    return;
  }

  const query = new URLSearchParams({ courtId: court.value, date: date.value });
  statusMessage.textContent = 'Loading time slots…';
  try {
    const slots = await request(`/api/slots?${query}`);
    if (load === latestLoad) renderSlots(slots);
  } catch (error) {
    if (load === latestLoad) {
      errorMessage.textContent = [errorMessage.textContent, error.message]
        .filter(Boolean)
        .join(' ');
    }
  } finally {
    if (load === latestLoad) statusMessage.textContent = '';
  }
}

async function changeBooking(slot) {
  errorMessage.textContent = '';
  const name = nameInput.value.trim();
  if (!slot.booked && !name) {
    errorMessage.textContent = 'Enter your name to book a slot.';
    nameInput.focus();
    return;
  }

  court.disabled = true;
  date.disabled = true;
  for (const button of slotsList.querySelectorAll('button')) {
    button.disabled = true;
  }

  try {
    if (slot.booked) {
      await request(`/api/bookings/${slot.bookingId}`, { method: 'DELETE' });
    } else {
      await request('/api/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          courtId: slot.courtId,
          date: slot.date,
          start: slot.start,
          name,
        }),
      });
    }
  } catch (error) {
    errorMessage.textContent = error.message;
  } finally {
    await loadSlots();
    court.disabled = false;
    date.disabled = false;

    const updatedRow = Array.from(slotsList.children)
      .find((row) => row.dataset.slot === slot.start);
    updatedRow?.querySelector('button').focus();
  }
}

function updateSelection() {
  errorMessage.textContent = '';
  loadSlots();
}

court.addEventListener('change', updateSelection);
date.addEventListener('change', updateSelection);

async function initialize() {
  statusMessage.textContent = 'Loading courts…';
  try {
    const courts = await request('/api/courts');
    court.replaceChildren(...courts.map((item) => new Option(item.name, item.id)));
    court.disabled = courts.length === 0;
    if (court.disabled) {
      statusMessage.textContent = 'No courts are available.';
      return;
    }
  } catch (error) {
    statusMessage.textContent = '';
    errorMessage.textContent = error.message;
    return;
  }

  await loadSlots();
}

initialize();