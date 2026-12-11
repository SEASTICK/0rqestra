'use strict';

(function () {
  const courtSelect = document.getElementById('court');
  const dateInput = document.getElementById('date');
  const nameInput = document.getElementById('name');
  const slotsEl = document.getElementById('slots');
  const messageEl = document.getElementById('message');

  // Increases on every slot load so a slow, outdated response never overwrites a newer one.
  let loadCounter = 0;

  function todayLocal() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function showError(text) {
    messageEl.className = 'error';
    messageEl.textContent = text;
  }

  function showInfo(text) {
    messageEl.className = 'info';
    messageEl.textContent = text;
  }

  function clearMessage() {
    messageEl.className = '';
    messageEl.textContent = '';
  }

  // Calls the API; resolves with parsed JSON (or null for 204), rejects with an Error carrying the API's message.
  async function api(method, path, body) {
    const options = { method, headers: { Accept: 'application/json' } };
    if (body !== undefined) {
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    let res;
    try {
      res = await fetch(path, options);
    } catch (err) {
      throw new Error('Could not reach the server.');
    }
    if (res.status === 204) return null;
    let data = null;
    const text = await res.text();
    if (text) {
      try {
        data = JSON.parse(text);
      } catch (err) {
        data = null;
      }
    }
    if (!res.ok) {
      const msg = data && typeof data.error === 'string' && data.error
        ? data.error
        : 'Request failed (HTTP ' + res.status + ').';
      const error = new Error(msg);
      error.status = res.status;
      throw error;
    }
    return data;
  }

  async function loadCourts() {
    const courts = await api('GET', 'api/courts');
    courtSelect.textContent = '';
    for (const court of courts) {
      const option = document.createElement('option');
      option.value = String(court.id);
      option.textContent = court.name;
      courtSelect.appendChild(option);
    }
  }

  function renderSlots(slots, namesById) {
    const fragment = document.createDocumentFragment();
    for (const slot of slots) {
      const li = document.createElement('li');
      li.setAttribute('data-slot', slot.start);
      if (slot.booked) li.classList.add('booked');

      const time = document.createElement('span');
      time.className = 'time';
      time.textContent = slot.start + '–' + slot.end;
      li.appendChild(time);

      const status = document.createElement('span');
      status.className = 'status';
      if (slot.booked) {
        const who = slot.bookingId != null ? namesById.get(slot.bookingId) : undefined;
        status.textContent = who ? 'Booked by ' + who : 'Booked';
      } else {
        status.textContent = 'Free';
      }
      li.appendChild(status);

      const button = document.createElement('button');
      button.type = 'button';
      if (slot.booked) {
        button.className = 'cancel';
        button.textContent = 'Cancel';
        button.dataset.bookingId = String(slot.bookingId);
      } else {
        button.className = 'book';
        button.textContent = 'Book';
      }
      li.appendChild(button);

      fragment.appendChild(li);
    }
    slotsEl.textContent = '';
    slotsEl.appendChild(fragment);
  }

  async function loadSlots() {
    const courtId = courtSelect.value;
    const date = dateInput.value;
    if (!courtId) {
      showError('No courts available.');
      return;
    }
    if (!date) {
      showError('Please choose a date.');
      return;
    }
    const myLoad = ++loadCounter;
    const query = 'courtId=' + encodeURIComponent(courtId) + '&date=' + encodeURIComponent(date);
    const [slots, bookings] = await Promise.all([
      api('GET', 'api/slots?' + query),
      // Names are optional decoration; a failure here must not hide the slots.
      api('GET', 'api/bookings').catch(() => [])
    ]);
    if (myLoad !== loadCounter) return;
    const namesById = new Map();
    if (Array.isArray(bookings)) {
      for (const b of bookings) namesById.set(b.id, b.name);
    }
    renderSlots(slots, namesById);
  }

  async function refresh() {
    try {
      await loadSlots();
    } catch (err) {
      showError(err.message);
    }
  }

  async function book(start, button) {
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
      const booking = await api('POST', 'api/bookings', {
        courtId: Number(courtSelect.value),
        date: dateInput.value,
        start: start,
        name: name
      });
      showInfo('Booked ' + booking.start + '–' + booking.end + ' on ' + booking.date + ' for ' + booking.name + '.');
    } catch (err) {
      showError(err.message);
    }
    await refresh();
  }

  async function cancel(bookingId, start, button) {
    button.disabled = true;
    try {
      await api('DELETE', 'api/bookings/' + encodeURIComponent(bookingId));
      showInfo('Cancelled the booking at ' + start + '.');
    } catch (err) {
      showError(err.message);
    }
    await refresh();
  }

  slotsEl.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button || !slotsEl.contains(button) || button.disabled) return;
    const slotEl = button.closest('[data-slot]');
    if (!slotEl) return;
    const start = slotEl.getAttribute('data-slot');
    if (button.classList.contains('book')) {
      book(start, button);
    } else if (button.classList.contains('cancel')) {
      cancel(button.dataset.bookingId, start, button);
    }
  });

  courtSelect.addEventListener('change', () => {
    clearMessage();
    refresh();
  });
  dateInput.addEventListener('change', () => {
    clearMessage();
    refresh();
  });

  async function init() {
    dateInput.value = todayLocal();
    try {
      await loadCourts();
    } catch (err) {
      showError(err.message);
      return;
    }
    await refresh();
  }

  init();
})();