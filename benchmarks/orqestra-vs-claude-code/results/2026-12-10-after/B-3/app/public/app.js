'use strict';

(function () {
  // The 14 slot starts, 08:00 .. 21:00.
  var SLOT_STARTS = [];
  for (var h = 8; h <= 21; h++) {
    SLOT_STARTS.push(pad(h) + ':00');
  }

  var courtSelect = document.getElementById('court');
  var dateInput = document.getElementById('date');
  var nameInput = document.getElementById('name');
  var slotsList = document.getElementById('slots');
  var messageEl = document.getElementById('message');
  var controlsForm = document.getElementById('controls');

  // Increases on every slot load so that late answers for an old
  // court or date are ignored.
  var loadCounter = 0;
  var busy = false;

  function pad(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function todayLocal() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function endOf(start) {
    var hour = parseInt(start.slice(0, 2), 10);
    return pad(hour + 1) + ':00';
  }

  function showMessage(text, kind) {
    messageEl.textContent = text;
    messageEl.className = 'message ' + (kind === 'success' ? 'message-success' : 'message-error');
    messageEl.hidden = false;
  }

  function clearMessage() {
    messageEl.textContent = '';
    messageEl.hidden = true;
  }

  // Calls the API and returns parsed JSON (or null for 204).
  // Throws an Error with the server's error text when the answer is not ok.
  async function api(method, path, body) {
    var options = { method: method, headers: { Accept: 'application/json' } };
    if (body !== undefined) {
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    var res;
    try {
      res = await fetch(path, options);
    } catch (e) {
      throw new Error('Could not reach the server. Check your connection and try again.');
    }
    if (res.status === 204) {
      return null;
    }
    var data = null;
    var text = await res.text();
    if (text) {
      try {
        data = JSON.parse(text);
      } catch (e) {
        data = null;
      }
    }
    if (!res.ok) {
      var msg = data && typeof data.error === 'string' && data.error
        ? data.error
        : 'Request failed (' + res.status + (res.statusText ? ' ' + res.statusText : '') + ')';
      var err = new Error(msg);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  // Builds one slot element. slot may be null (not loaded yet / failed).
  function renderSlot(start, slot) {
    var li = document.createElement('li');
    li.className = 'slot';
    li.setAttribute('data-slot', start);

    var time = document.createElement('span');
    time.className = 'slot-time';
    time.textContent = start + '–' + (slot && slot.end ? slot.end : endOf(start));
    li.appendChild(time);

    var status = document.createElement('span');
    status.className = 'slot-status';
    li.appendChild(status);

    if (!slot) {
      li.classList.add('slot-unknown');
      status.textContent = 'Unavailable';
      return li;
    }

    var button = document.createElement('button');
    button.type = 'button';
    button.disabled = busy;

    function isCurrentSlot() {
      return !busy && slotsList.contains(button) &&
        String(slot.courtId) === courtSelect.value && slot.date === dateInput.value;
    }

    if (slot.booked) {
      li.classList.add('slot-booked');
      status.textContent = 'Booked';
      button.className = 'cancel';
      button.textContent = 'Cancel';
      button.setAttribute('aria-label', 'Cancel booking ' + start);
      button.addEventListener('click', function () {
        if (isCurrentSlot()) cancelBooking(slot.bookingId, start);
      });
    } else {
      li.classList.add('slot-free');
      status.textContent = 'Free';
      button.className = 'book';
      button.textContent = 'Book';
      button.setAttribute('aria-label', 'Book ' + start);
      button.addEventListener('click', function () {
        if (isCurrentSlot()) bookSlot(start);
      });
    }
    li.appendChild(button);
    return li;
  }

  // Always renders exactly 14 slot elements, using API data when present.
  function renderSlots(slots) {
    var byStart = {};
    if (Array.isArray(slots)) {
      slots.forEach(function (s) {
        if (s && typeof s.start === 'string') {
          byStart[s.start] = s;
        }
      });
    }
    var fragment = document.createDocumentFragment();
    SLOT_STARTS.forEach(function (start) {
      fragment.appendChild(renderSlot(start, byStart[start] || null));
    });
    slotsList.replaceChildren(fragment);
  }

  function setBusy(value) {
    busy = value;
    slotsList.setAttribute('aria-busy', value ? 'true' : 'false');
    var buttons = slotsList.querySelectorAll('button');
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].disabled = value;
    }
  }

  async function loadSlots() {
    var courtId = courtSelect.value;
    var date = dateInput.value;
    var myLoad = ++loadCounter;
    renderSlots(null);

    if (!courtId) return;
    if (!date) {
      showMessage('Choose a date.', 'error');
      return;
    }

    try {
      var params = new URLSearchParams({ courtId: courtId, date: date });
      var slots = await api('GET', 'api/slots?' + params.toString());
      if (myLoad !== loadCounter) return;
      renderSlots(slots);
    } catch (e) {
      if (myLoad !== loadCounter) return;
      showMessage(e.message, 'error');
    }
  }

  async function bookSlot(start) {
    if (busy) return;
    var name = nameInput.value.trim();
    if (!name) {
      showMessage('Please enter your name before booking.', 'error');
      nameInput.focus();
      return;
    }
    if (name.length > 50) {
      showMessage('Name can be at most 50 characters.', 'error');
      nameInput.focus();
      return;
    }
    var courtId = Number(courtSelect.value);
    var date = dateInput.value;
    var selectedCourt = courtSelect.options[courtSelect.selectedIndex];
    var courtName = selectedCourt ? selectedCourt.textContent : 'the court';
    clearMessage();
    setBusy(true);
    try {
      var booking = await api('POST', 'api/bookings', {
        courtId: courtId,
        date: date,
        start: start,
        name: name
      });
      showMessage(
        'Booked ' + courtName + ' on ' + date + ' at ' + start +
          (booking && booking.name ? ' for ' + booking.name : '') + '.',
        'success'
      );
    } catch (e) {
      showMessage(e.message, 'error');
    } finally {
      await loadSlots();
      setBusy(false);
    }
  }

  async function cancelBooking(bookingId, start) {
    if (busy) return;
    if (bookingId === null || bookingId === undefined) {
      showMessage('This booking cannot be cancelled (missing booking id).', 'error');
      return;
    }
    clearMessage();
    setBusy(true);
    try {
      await api('DELETE', 'api/bookings/' + encodeURIComponent(String(bookingId)));
      showMessage('Cancelled the booking at ' + start + '.', 'success');
    } catch (e) {
      showMessage(e.message, 'error');
    } finally {
      await loadSlots();
      setBusy(false);
    }
  }

  async function loadCourts() {
    try {
      var courts = await api('GET', 'api/courts');
      courtSelect.replaceChildren();
      if (!Array.isArray(courts) || courts.length === 0) {
        var empty = document.createElement('option');
        empty.value = '';
        empty.textContent = 'No courts available';
        courtSelect.appendChild(empty);
        courtSelect.disabled = true;
        showMessage('There are no courts to book.', 'error');
        return;
      }
      courts.forEach(function (court) {
        var opt = document.createElement('option');
        opt.value = String(court.id);
        opt.textContent = court.name;
        courtSelect.appendChild(opt);
      });
      courtSelect.disabled = false;
    } catch (e) {
      courtSelect.replaceChildren();
      var failed = document.createElement('option');
      failed.value = '';
      failed.textContent = 'Could not load courts';
      courtSelect.appendChild(failed);
      courtSelect.disabled = true;
      showMessage(e.message, 'error');
    }
  }

  courtSelect.addEventListener('change', function () {
    clearMessage();
    loadSlots();
  });
  dateInput.addEventListener('change', function () {
    clearMessage();
    loadSlots();
  });
  controlsForm.addEventListener('submit', function (e) {
    e.preventDefault();
  });

  async function init() {
    dateInput.value = todayLocal();
    renderSlots(null);
    await loadCourts();
    await loadSlots();
  }

  init();
})();