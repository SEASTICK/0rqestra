'use strict';

(function () {
  const courtSelect = document.getElementById('court');
  const dateInput = document.getElementById('date');
  const nameInput = document.getElementById('name');
  const slotsList = document.getElementById('slots');
  const message = document.getElementById('message');

  // Increments on every slot load so stale responses are ignored.
  let loadToken = 0;

  function todayLocal() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + day;
  }

  function showError(text) {
    message.textContent = text;
    message.className = 'error';
  }

  function showInfo(text) {
    message.textContent = text;
    message.className = 'info';
  }

  function clearMessage() {
    message.textContent = '';
    message.className = '';
  }

  // Calls the API and returns parsed JSON (or null for 204).
  // Throws an Error carrying the API's { error } text on failure.
  async function api(method, path, body) {
    const options = { method: method, headers: {} };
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
      const msg = data && typeof data.error === 'string'
        ? data.error
        : 'Request failed (' + res.status + ').';
      throw new Error(msg);
    }
    return data;
  }

  async function loadCourts() {
    const courts = await api('GET', 'api/courts');
    courtSelect.textContent = '';
    for (const court of courts) {
      const opt = document.createElement('option');
      opt.value = String(court.id);
      opt.textContent = court.name;
      courtSelect.appendChild(opt);
    }
    if (courts.length === 0) {
      showError('No courts available.');
    }
  }

  function renderSlots(slots) {
    slotsList.textContent = '';
    for (const slot of slots) {
      const li = document.createElement('li');
      li.className = 'slot ' + (slot.booked ? 'booked' : 'free');
      li.setAttribute('data-slot', slot.start);

      const time = document.createElement('span');
      time.className = 'time';
      time.textContent = slot.start + '–' + slot.end;

      const status = document.createElement('span');
      status.className = 'status';
      status.textContent = slot.booked ? 'Booked' : 'Free';

      const button = document.createElement('button');
      button.type = 'button';
      if (slot.booked) {
        button.className = 'cancel';
        button.textContent = 'Cancel';
        button.addEventListener('click', function () {
          cancelBooking(slot, button);
        });
      } else {
        button.className = 'book';
        button.textContent = 'Book';
        button.addEventListener('click', function () {
          bookSlot(slot, button);
        });
      }

      li.appendChild(time);
      li.appendChild(status);
      li.appendChild(button);
      slotsList.appendChild(li);
    }
  }

  async function loadSlots() {
    const courtId = courtSelect.value;
    const date = dateInput.value;
    const token = ++loadToken;
    slotsList.textContent = '';
    if (!courtId) {
      return;
    }
    if (!date) {
      showError('Please choose a date.');
      return;
    }
    try {
      const slots = await api(
        'GET',
        'api/slots?courtId=' + encodeURIComponent(courtId) + '&date=' + encodeURIComponent(date)
      );
      if (token !== loadToken) return;
      renderSlots(slots);
    } catch (err) {
      if (token !== loadToken) return;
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
        courtId: Number(courtSelect.value),
        date: dateInput.value,
        start: slot.start,
        name: name
      });
      showInfo('Booked ' + slot.start + '–' + slot.end + ' for ' + name + '.');
    } catch (err) {
      showError(err.message);
    }
    await loadSlots();
  }

  async function cancelBooking(slot, button) {
    if (slot.bookingId == null) {
      showError('This booking cannot be cancelled.');
      return;
    }
    button.disabled = true;
    try {
      await api('DELETE', 'api/bookings/' + encodeURIComponent(slot.bookingId));
      showInfo('Cancelled ' + slot.start + '–' + slot.end + '.');
    } catch (err) {
      showError(err.message);
    }
    await loadSlots();
  }

  courtSelect.addEventListener('change', function () {
    clearMessage();
    loadSlots();
  });
  dateInput.addEventListener('change', function () {
    clearMessage();
    loadSlots();
  });

  async function init() {
    dateInput.value = todayLocal();
    try {
      await loadCourts();
    } catch (err) {
      showError(err.message);
      return;
    }
    await loadSlots();
  }

  init();
})();