'use strict';

(function () {
  const SLOT_STARTS = [];
  for (let h = 8; h < 22; h++) {
    SLOT_STARTS.push(String(h).padStart(2, '0') + ':00');
  }

  const courtEl = document.getElementById('court');
  const dateEl = document.getElementById('date');
  const nameEl = document.getElementById('name');
  const slotsEl = document.getElementById('slots');
  const messageEl = document.getElementById('message');

  let loadToken = 0;

  function todayLocal() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + day;
  }

  function endOf(start) {
    const h = parseInt(start.slice(0, 2), 10) + 1;
    return String(h).padStart(2, '0') + ':00';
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
    const options = { method: method, headers: { Accept: 'application/json' } };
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
        : 'Request failed (' + res.status + ').';
      throw new Error(msg);
    }
    return data;
  }

  function buildSlot(start, info) {
    const li = document.createElement('li');
    li.setAttribute('data-slot', start);
    li.className = 'slot';

    const time = document.createElement('span');
    time.className = 'slot-time';
    time.textContent = start + '–' + ((info && info.end) || endOf(start));
    li.appendChild(time);

    const status = document.createElement('span');
    status.className = 'slot-status';
    li.appendChild(status);

    if (!info) {
      status.textContent = 'Unavailable';
      return li;
    }

    const button = document.createElement('button');
    button.type = 'button';
    if (info.booked) {
      li.classList.add('booked');
      status.textContent = 'Booked';
      button.className = 'cancel';
      button.textContent = 'Cancel';
      button.addEventListener('click', function () {
        cancelBooking(info.bookingId, start, button);
      });
    } else {
      li.classList.add('free');
      status.textContent = 'Free';
      button.className = 'book';
      button.textContent = 'Book';
      button.addEventListener('click', function () {
        book(start, button);
      });
    }
    li.appendChild(button);
    return li;
  }

  function renderSlots(slotList) {
    const byStart = new Map();
    if (Array.isArray(slotList)) {
      for (const s of slotList) {
        if (s && typeof s.start === 'string') byStart.set(s.start, s);
      }
    }
    const fragment = document.createDocumentFragment();
    for (const start of SLOT_STARTS) {
      fragment.appendChild(buildSlot(start, byStart.get(start)));
    }
    slotsEl.replaceChildren(fragment);
  }

  async function loadSlots() {
    const token = ++loadToken;
    const courtId = courtEl.value;
    const date = dateEl.value;
    renderSlots(null);

    if (!courtId) return;
    if (!date) {
      showError('Please choose a date.');
      return;
    }

    try {
      const query = '?courtId=' + encodeURIComponent(courtId) + '&date=' + encodeURIComponent(date);
      const slotList = await api('GET', '/api/slots' + query);
      if (token !== loadToken) return;
      renderSlots(slotList);
    } catch (err) {
      if (token !== loadToken) return;
      showError(err.message);
    }
  }

  function setBusy(button, busy) {
    if (button) button.disabled = busy;
  }

  async function book(start, button) {
    const name = nameEl.value.trim();
    if (!name) {
      showError('Please enter your name before booking.');
      nameEl.focus();
      return;
    }
    if (name.length > 50) {
      showError('Name must be at most 50 characters.');
      nameEl.focus();
      return;
    }
    const courtId = Number(courtEl.value);
    const date = dateEl.value;
    if (!date) {
      showError('Please choose a date.');
      return;
    }

    setBusy(button, true);
    try {
      const booking = await api('POST', '/api/bookings', {
        courtId: courtId,
        date: date,
        start: start,
        name: name
      });
      showSuccess('Booked ' + date + ' ' + start + '–' + ((booking && booking.end) || endOf(start)) + ' for ' + name + '.');
    } catch (err) {
      showError(err.message);
    } finally {
      setBusy(button, false);
      await loadSlots();
    }
  }

  async function cancelBooking(bookingId, start, button) {
    if (bookingId == null) {
      showError('This booking cannot be cancelled.');
      return;
    }
    setBusy(button, true);
    try {
      await api('DELETE', '/api/bookings/' + encodeURIComponent(bookingId));
      showSuccess('Cancelled the ' + start + ' booking.');
    } catch (err) {
      showError(err.message);
    } finally {
      setBusy(button, false);
      await loadSlots();
    }
  }

  async function loadCourts() {
    try {
      const courts = await api('GET', '/api/courts');
      courtEl.replaceChildren();
      if (Array.isArray(courts)) {
        for (const c of courts) {
          const opt = document.createElement('option');
          opt.value = String(c.id);
          opt.textContent = c.name;
          courtEl.appendChild(opt);
        }
      }
      if (!courtEl.options.length) {
        showError('No courts are available.');
      }
    } catch (err) {
      showError(err.message);
    }
  }

  courtEl.addEventListener('change', function () {
    clearMessage();
    loadSlots();
  });
  dateEl.addEventListener('change', function () {
    clearMessage();
    loadSlots();
  });

  dateEl.value = todayLocal();
  renderSlots(null);
  loadCourts().then(loadSlots);
})();