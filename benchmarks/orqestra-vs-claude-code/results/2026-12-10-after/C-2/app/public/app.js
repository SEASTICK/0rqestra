'use strict';

(function () {
  const courtSelect = document.getElementById('court');
  const dateInput = document.getElementById('date');
  const nameInput = document.getElementById('name');
  const slotsEl = document.getElementById('slots');
  const messageEl = document.getElementById('message');

  // Guards against out-of-order responses when the user changes court/date quickly.
  let loadToken = 0;

  function todayLocal() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function showError(text) {
    messageEl.className = 'error';
    messageEl.textContent = text;
  }

  function showSuccess(text) {
    messageEl.className = 'success';
    messageEl.textContent = text;
  }

  function clearMessage() {
    messageEl.className = '';
    messageEl.textContent = '';
  }

  // Calls the API and returns parsed JSON (or null for 204). Throws Error with the server's message on failure.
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
        : 'Request failed (' + res.status + ').';
      throw new Error(msg);
    }
    return data;
  }

  async function loadCourts() {
    const courts = await api('GET', '/api/courts');
    courtSelect.replaceChildren();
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

  // Map of bookingId -> booker name, used to show who booked a slot. Failure is non-fatal.
  async function loadBookingNames() {
    try {
      const bookings = await api('GET', '/api/bookings');
      const map = new Map();
      for (const b of bookings) map.set(b.id, b.name);
      return map;
    } catch (e) {
      return new Map();
    }
  }

  function renderSlots(slots, names) {
    slotsEl.replaceChildren();
    for (const slot of slots) {
      const li = document.createElement('li');
      li.className = 'slot' + (slot.booked ? ' booked' : '');
      li.setAttribute('data-slot', slot.start);

      const time = document.createElement('span');
      time.className = 'time';
      time.textContent = slot.start + '–' + slot.end;
      li.appendChild(time);

      const status = document.createElement('span');
      status.className = 'status';
      li.appendChild(status);

      const btn = document.createElement('button');
      btn.type = 'button';
      if (slot.booked) {
        const who = names.get(slot.bookingId);
        status.textContent = who ? 'Booked by ' + who : 'Booked';
        btn.className = 'cancel';
        btn.textContent = 'Cancel';
        btn.addEventListener('click', () => cancelSlot(slot, btn));
      } else {
        status.textContent = 'Free';
        btn.className = 'book';
        btn.textContent = 'Book';
        btn.addEventListener('click', () => bookSlot(slot, btn));
      }
      li.appendChild(btn);
      slotsEl.appendChild(li);
    }
  }

  async function loadSlots() {
    const courtId = courtSelect.value;
    const date = dateInput.value;
    const token = ++loadToken;

    if (!courtId) {
      slotsEl.replaceChildren();
      return;
    }
    if (!date) {
      slotsEl.replaceChildren();
      showError('Please choose a date.');
      return;
    }

    try {
      const query = '?courtId=' + encodeURIComponent(courtId) + '&date=' + encodeURIComponent(date);
      const [slots, names] = await Promise.all([
        api('GET', '/api/slots' + query),
        loadBookingNames(),
      ]);
      if (token !== loadToken) return; // a newer load superseded this one
      renderSlots(slots, names);
    } catch (e) {
      if (token !== loadToken) return;
      slotsEl.replaceChildren();
      showError(e.message);
    }
  }

  async function bookSlot(slot, btn) {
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
    btn.disabled = true;
    try {
      await api('POST', '/api/bookings', {
        courtId: Number(slot.courtId),
        date: slot.date,
        start: slot.start,
        name,
      });
      showSuccess('Booked ' + slot.start + '–' + slot.end + '.');
    } catch (e) {
      showError(e.message);
    }
    await loadSlots();
  }

  async function cancelSlot(slot, btn) {
    if (slot.bookingId == null) return;
    btn.disabled = true;
    try {
      await api('DELETE', '/api/bookings/' + encodeURIComponent(slot.bookingId));
      showSuccess('Cancelled ' + slot.start + '–' + slot.end + '.');
    } catch (e) {
      showError(e.message);
    }
    await loadSlots();
  }

  courtSelect.addEventListener('change', () => {
    clearMessage();
    loadSlots();
  });
  dateInput.addEventListener('change', () => {
    clearMessage();
    loadSlots();
  });

  async function init() {
    dateInput.value = todayLocal();
    try {
      await loadCourts();
    } catch (e) {
      showError(e.message);
      return;
    }
    await loadSlots();
  }

  init();
})();