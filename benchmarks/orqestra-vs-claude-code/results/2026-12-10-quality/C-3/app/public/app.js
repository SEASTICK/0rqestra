'use strict';

(function () {
  const courtSelect = document.getElementById('court');
  const dateInput = document.getElementById('date');
  const nameInput = document.getElementById('name');
  const slotsEl = document.getElementById('slots');
  const messageEl = document.getElementById('message');

  let renderToken = 0;

  function todayLocal() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + day;
  }

  function showError(text) {
    messageEl.textContent = text;
    messageEl.className = 'error';
  }

  function showSuccess(text) {
    messageEl.textContent = text;
    messageEl.className = 'success';
  }

  function clearMessage() {
    messageEl.textContent = '';
    messageEl.className = '';
  }

  async function api(method, path, body) {
    const options = { method: method, headers: {} };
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
      const msg = data && typeof data.error === 'string'
        ? data.error
        : 'Request failed (' + res.status + ').';
      throw new Error(msg);
    }
    return data;
  }

  async function loadCourts() {
    const courts = await api('GET', 'api/courts');
    courtSelect.innerHTML = '';
    for (const court of courts) {
      const opt = document.createElement('option');
      opt.value = String(court.id);
      opt.textContent = court.name;
      courtSelect.appendChild(opt);
    }
  }

  function renderSlots(slots) {
    slotsEl.innerHTML = '';
    for (const slot of slots) {
      const li = document.createElement('li');
      li.className = 'slot' + (slot.booked ? ' booked' : '');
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
        button.addEventListener('click', function () { cancelSlot(slot, button); });
      } else {
        button.className = 'book';
        button.textContent = 'Book';
        button.addEventListener('click', function () { bookSlot(slot, button); });
      }

      li.appendChild(time);
      li.appendChild(status);
      li.appendChild(button);
      slotsEl.appendChild(li);
    }
  }

  async function refreshSlots() {
    const courtId = courtSelect.value;
    const date = dateInput.value;
    const token = ++renderToken;
    if (!courtId) {
      slotsEl.innerHTML = '<li class="empty">No courts available.</li>';
      return;
    }
    if (!date) {
      slotsEl.innerHTML = '<li class="empty">Choose a date.</li>';
      return;
    }
    const query = 'courtId=' + encodeURIComponent(courtId) + '&date=' + encodeURIComponent(date);
    const slots = await api('GET', 'api/slots?' + query);
    if (token !== renderToken) return; // a newer request superseded this one
    renderSlots(slots);
  }

  async function safeRefresh() {
    try {
      await refreshSlots();
    } catch (err) {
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
        name: name
      });
      showSuccess('Booked ' + slot.start + '–' + slot.end + ' on ' + slot.date + '.');
    } catch (err) {
      showError(err.message);
    }
    await safeRefreshKeepMessage();
  }

  async function cancelSlot(slot, button) {
    if (slot.bookingId == null) {
      showError('This booking cannot be cancelled.');
      return;
    }
    button.disabled = true;
    try {
      await api('DELETE', 'api/bookings/' + encodeURIComponent(slot.bookingId));
      showSuccess('Cancelled ' + slot.start + '–' + slot.end + ' on ' + slot.date + '.');
    } catch (err) {
      showError(err.message);
    }
    await safeRefreshKeepMessage();
  }

  // Refresh slots; only overwrite the message if the refresh itself fails.
  async function safeRefreshKeepMessage() {
    try {
      await refreshSlots();
    } catch (err) {
      showError(err.message);
    }
  }

  courtSelect.addEventListener('change', function () {
    clearMessage();
    safeRefresh();
  });

  dateInput.addEventListener('change', function () {
    clearMessage();
    safeRefresh();
  });

  nameInput.addEventListener('input', function () {
    if (messageEl.className === 'error' && nameInput.value.trim()) clearMessage();
  });

  async function init() {
    dateInput.value = todayLocal();
    try {
      await loadCourts();
    } catch (err) {
      showError(err.message);
      return;
    }
    await safeRefresh();
  }

  init();
})();