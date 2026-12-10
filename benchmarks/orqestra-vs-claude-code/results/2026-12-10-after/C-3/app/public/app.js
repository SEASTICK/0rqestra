'use strict';

(function () {
  const courtSelect = document.getElementById('court');
  const dateInput = document.getElementById('date');
  const nameInput = document.getElementById('name');
  const slotsList = document.getElementById('slots');
  const messageBox = document.getElementById('message');

  // Incremented on every refresh so stale responses are ignored.
  let refreshToken = 0;

  function todayLocal() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function showError(text) {
    messageBox.className = 'error';
    messageBox.textContent = text;
  }

  function showInfo(text) {
    messageBox.className = 'info';
    messageBox.textContent = text;
  }

  function clearMessage() {
    messageBox.className = '';
    messageBox.textContent = '';
  }

  // Calls the API; returns parsed JSON (or null for 204) and throws Error with the server's message otherwise.
  async function api(method, path, body) {
    const options = { method, headers: { Accept: 'application/json' } };
    if (body !== undefined) {
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    let res;
    try {
      res = await fetch(path, options);
    } catch (e) {
      throw new Error('Could not reach the server.');
    }
    if (res.status === 204) return null;
    let data = null;
    const text = await res.text();
    if (text) {
      try {
        data = JSON.parse(text);
      } catch (e) {
        data = null;
      }
    }
    if (!res.ok) {
      const msg = data && typeof data.error === 'string' && data.error
        ? data.error
        : `Request failed (${res.status}).`;
      const err = new Error(msg);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  async function loadCourts() {
    const courts = await api('GET', 'api/courts');
    courtSelect.textContent = '';
    for (const court of Array.isArray(courts) ? courts : []) {
      const opt = document.createElement('option');
      opt.value = String(court.id);
      opt.textContent = String(court.name);
      courtSelect.appendChild(opt);
    }
    return courts;
  }

  function renderSlots(slots, namesById) {
    slotsList.textContent = '';
    for (const slot of slots) {
      const li = document.createElement('li');
      li.className = slot.booked ? 'slot booked' : 'slot';
      li.setAttribute('data-slot', slot.start);

      const time = document.createElement('span');
      time.className = 'time';
      time.textContent = `${slot.start}–${slot.end}`;
      li.appendChild(time);

      const status = document.createElement('span');
      status.className = 'status';

      const button = document.createElement('button');
      button.type = 'button';

      if (slot.booked) {
        const booker = slot.bookingId != null ? namesById.get(slot.bookingId) : undefined;
        status.textContent = booker !== undefined ? `Booked by ${booker}` : 'Booked';
        button.className = 'cancel';
        button.textContent = 'Cancel';
        button.addEventListener('click', () => cancelBooking(slot, button));
      } else {
        status.textContent = 'Free';
        button.className = 'book';
        button.textContent = 'Book';
        button.addEventListener('click', () => bookSlot(slot, button));
      }

      li.appendChild(status);
      li.appendChild(button);
      slotsList.appendChild(li);
    }
  }

  async function refreshSlots() {
    const token = ++refreshToken;
    const courtId = courtSelect.value;
    const date = dateInput.value;

    if (!courtId) {
      slotsList.textContent = '';
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = 'No courts available.';
      slotsList.appendChild(li);
      return;
    }
    if (!date) {
      slotsList.textContent = '';
      showError('Please choose a date.');
      return;
    }

    try {
      const query = `courtId=${encodeURIComponent(courtId)}&date=${encodeURIComponent(date)}`;
      const [slots, bookings] = await Promise.all([
        api('GET', `api/slots?${query}`),
        api('GET', 'api/bookings').catch(() => [])
      ]);
      if (token !== refreshToken) return;
      const namesById = new Map();
      for (const b of Array.isArray(bookings) ? bookings : []) {
        namesById.set(b.id, String(b.name));
      }
      renderSlots(Array.isArray(slots) ? slots : [], namesById);
    } catch (err) {
      if (token !== refreshToken) return;
      slotsList.textContent = '';
      showError(err.message);
    }
  }

  async function bookSlot(slot, button) {
    const name = nameInput.value.trim();
    if (!name) {
      showError('Please enter your name before booking.');
      nameInput.focus();
      return;
    }
    if (name.length > 50) {
      showError('Name must be at most 50 characters.');
      nameInput.focus();
      return;
    }
    button.disabled = true;
    try {
      await api('POST', 'api/bookings', {
        courtId: Number(slot.courtId),
        date: slot.date,
        start: slot.start,
        name
      });
      showInfo(`Booked ${slot.start}–${slot.end} on ${slot.date}.`);
    } catch (err) {
      showError(err.message);
    }
    await refreshSlots();
  }

  async function cancelBooking(slot, button) {
    if (slot.bookingId == null) {
      showError('This booking cannot be cancelled.');
      return;
    }
    button.disabled = true;
    try {
      await api('DELETE', `api/bookings/${encodeURIComponent(slot.bookingId)}`);
      showInfo(`Cancelled ${slot.start}–${slot.end} on ${slot.date}.`);
    } catch (err) {
      showError(err.message);
    }
    await refreshSlots();
  }

  courtSelect.addEventListener('change', () => {
    clearMessage();
    refreshSlots();
  });
  dateInput.addEventListener('change', () => {
    clearMessage();
    refreshSlots();
  });

  async function init() {
    dateInput.value = todayLocal();
    try {
      await loadCourts();
    } catch (err) {
      showError(err.message);
      return;
    }
    await refreshSlots();
  }

  init();
})();