const courtSelect = document.querySelector('#court');
const dateInput = document.querySelector('#date');
const nameInput = document.querySelector('#name');
const message = document.querySelector('#message');
const slotList = document.querySelector('#slots');

let slotRequest = 0;
let saving = false;

function localDateString(date) {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

async function request(path, options) {
  const response = await fetch(path, options);
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error || `Request failed (${response.status})`);
  }

  if (response.status !== 204) {
    return response.json();
  }
}

function renderSlot(slot) {
  const item = document.createElement('li');
  item.className = 'slot';
  item.dataset.slot = slot.start;

  const time = document.createElement('span');
  time.className = 'slot-time';
  time.textContent = `${slot.start}–${slot.end}`;

  const status = document.createElement('span');
  status.className = 'slot-status';
  status.textContent = slot.booked ? 'Booked' : 'Free';

  const button = document.createElement('button');
  button.type = 'button';
  button.className = slot.booked ? 'cancel' : 'book';
  button.textContent = slot.booked ? 'Cancel' : 'Book';
  button.setAttribute('aria-label', `${button.textContent} ${time.textContent}`);
  button.addEventListener('click', () => updateBooking(slot, button));

  item.append(time, status, button);
  return item;
}

async function loadSlots() {
  const requestId = ++slotRequest;
  slotList.replaceChildren();
  message.textContent = '';

  if (!courtSelect.value || !dateInput.value) {
    return;
  }

  const query = new URLSearchParams({
    courtId: courtSelect.value,
    date: dateInput.value,
  });

  try {
    const slots = await request(`/api/slots?${query}`);
    if (requestId === slotRequest) {
      slotList.replaceChildren(...slots.map(renderSlot));
    }
  } catch (error) {
    if (requestId === slotRequest) {
      message.textContent = error.message;
    }
  }
}

async function updateBooking(slot, button) {
  if (saving) {
    return;
  }

  const name = nameInput.value.trim();
  if (!slot.booked && !name) {
    message.textContent = 'Please enter your name';
    nameInput.focus();
    return;
  }

  saving = true;
  courtSelect.disabled = true;
  dateInput.disabled = true;
  const buttons = slotList.querySelectorAll('button');
  for (const slotButton of buttons) {
    slotButton.disabled = true;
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
    await loadSlots();
  } catch (error) {
    message.textContent = error.message;
  } finally {
    for (const slotButton of buttons) {
      slotButton.disabled = false;
    }
    courtSelect.disabled = false;
    dateInput.disabled = false;
    saving = false;
    if (button.isConnected) {
      button.focus();
    }
  }
}

async function initialize() {
  dateInput.value = localDateString(new Date());

  try {
    const courts = await request('/api/courts');
    for (const court of courts) {
      const option = document.createElement('option');
      option.value = String(court.id);
      option.textContent = court.name;
      courtSelect.append(option);
    }
    await loadSlots();
  } catch (error) {
    message.textContent = error.message;
  }
}

document.querySelector('form').addEventListener('submit', (event) => {
  event.preventDefault();
});
courtSelect.addEventListener('change', loadSlots);
dateInput.addEventListener('change', loadSlots);

initialize();