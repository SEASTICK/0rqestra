const court = document.querySelector('#court');
const date = document.querySelector('#date');
const nameInput = document.querySelector('#name');
const slots = document.querySelector('#slots');
const error = document.querySelector('#error');
const message = document.querySelector('#message');

let latestSlotLoad = 0;

function clearFeedback() {
  error.textContent = '';
  error.hidden = true;
  message.textContent = '';
}

function showError(text) {
  error.textContent = text;
  error.hidden = false;
}

async function request(url, options) {
  let response;
  try {
    response = await fetch(url, options);
  } catch {
    throw new Error('Could not reach the server. Please try again.');
  }

  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error || 'The server could not complete the request.');
  }

  if (response.status !== 204) {
    return response.json().catch(() => {
      throw new Error('Could not read the server response. Please try again.');
    });
  }
}

function renderSlots(slotList, bookings) {
  const namesById = new Map(bookings.map(booking => [booking.id, booking.name]));
  const list = document.createDocumentFragment();

  for (const slot of slotList) {
    const item = document.createElement('li');
    item.className = 'slot';
    item.dataset.slot = slot.start;

    const time = document.createElement('span');
    time.className = 'time';
    time.textContent = `${slot.start}–${slot.end}`;

    const status = document.createElement('span');
    status.className = 'status';

    const button = document.createElement('button');
    button.type = 'button';

    if (slot.booked) {
      item.classList.add('booked');
      const booker = namesById.get(slot.bookingId);
      status.textContent = booker === undefined ? 'Booked' : `Booked by ${booker}`;
      button.className = 'cancel';
      button.dataset.id = String(slot.bookingId);
      button.textContent = 'Cancel';
    } else {
      status.textContent = 'Free';
      button.className = 'book';
      button.textContent = 'Book';
    }

    item.append(time, status, button);
    list.append(item);
  }

  slots.replaceChildren(list);
}

async function loadSlots() {
  const loadId = ++latestSlotLoad;
  if (!court.value || !date.value) {
    slots.replaceChildren();
    return;
  }

  const query = new URLSearchParams({ courtId: court.value, date: date.value });

  try {
    const [slotList, bookings] = await Promise.all([
      request(`/api/slots?${query}`),
      request('/api/bookings'),
    ]);

    if (loadId === latestSlotLoad) {
      renderSlots(slotList, bookings);
    }
  } catch (failure) {
    if (loadId === latestSlotLoad && error.hidden) {
      showError(failure.message);
    }
  }
}

function changeSelection() {
  clearFeedback();
  slots.replaceChildren();
  void loadSlots();
}

court.addEventListener('change', changeSelection);
date.addEventListener('change', changeSelection);

slots.addEventListener('click', async event => {
  const button = event.target.closest('button.book, button.cancel');
  if (!button || button.disabled) return;

  clearFeedback();
  const booking = button.classList.contains('book');
  const name = nameInput.value.trim();

  if (booking && !name) {
    showError('Please enter your name');
    return;
  }

  button.disabled = true;
  try {
    if (booking) {
      await request('/api/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          courtId: Number(court.value),
          date: date.value,
          start: button.closest('li.slot').dataset.slot,
          name,
        }),
      });
      message.textContent = 'Booking confirmed.';
    } else {
      await request(`/api/bookings/${encodeURIComponent(button.dataset.id)}`, {
        method: 'DELETE',
      });
      message.textContent = 'Booking cancelled.';
    }

    await loadSlots();
  } catch (failure) {
    showError(failure.message);
    if (booking) await loadSlots();
  } finally {
    button.disabled = false;
  }
});

async function initialize() {
  const today = new Date();
  const year = String(today.getFullYear()).padStart(4, '0');
  const month = String(today.getMonth() + 1).padStart(2, '0');
  const day = String(today.getDate()).padStart(2, '0');
  date.value = `${year}-${month}-${day}`;

  try {
    const courts = await request('/api/courts');
    const options = courts.map(entry => {
      const option = document.createElement('option');
      option.value = String(entry.id);
      option.textContent = entry.name;
      return option;
    });
    court.replaceChildren(...options);
    await loadSlots();
  } catch (failure) {
    showError(failure.message);
  }
}

void initialize();