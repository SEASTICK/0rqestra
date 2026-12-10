'use strict';

(function () {
  // The 14 one-hour slot starts, 08:00 to 21:00 (see SPEC.md "Data rules").
  var SLOT_STARTS = [];
  for (var h = 8; h <= 21; h++) {
    SLOT_STARTS.push((h < 10 ? '0' : '') + h + ':00');
  }

  var courtSelect = document.getElementById('court');
  var dateInput = document.getElementById('date');
  var nameInput = document.getElementById('name');
  var slotsEl = document.getElementById('slots');
  var messageEl = document.getElementById('message');

  // Each loadSlots call gets a number, so an older answer that arrives late is ignored.
  var loadCounter = 0;
  var busy = false;

  function todayLocal() {
    var d = new Date();
    var m = d.getMonth() + 1;
    var day = d.getDate();
    return d.getFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' + (day < 10 ? '0' : '') + day;
  }

  function endOf(start) {
    var hour = parseInt(start.slice(0, 2), 10) + 1;
    return (hour < 10 ? '0' : '') + hour + ':00';
  }

  function showMessage(text, kind) {
    messageEl.textContent = text;
    messageEl.className = 'message ' + (kind || 'error');
    messageEl.hidden = false;
  }

  function clearMessage() {
    messageEl.textContent = '';
    messageEl.hidden = true;
  }

  // Calls the API with JSON. Throws an Error with the server's { error } text when the status is not OK.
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
      throw new Error('Could not reach the server.');
    }
    if (res.status === 204) return null;
    var data = null;
    var text = await res.text();
    if (text) {
      try { data = JSON.parse(text); } catch (e) { data = null; }
    }
    if (!res.ok) {
      var msg = data && typeof data.error === 'string' ? data.error : 'Request failed (HTTP ' + res.status + ').';
      var err = new Error(msg);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  // Always renders 14 elements with data-slot; the API data (if any) decides free/booked.
  function renderSlots(slots) {
    var byStart = {};
    if (Array.isArray(slots)) {
      slots.forEach(function (s) { byStart[s.start] = s; });
    }
    var frag = document.createDocumentFragment();
    SLOT_STARTS.forEach(function (start) {
      var s = byStart[start];
      var li = document.createElement('li');
      li.className = 'slot';
      li.setAttribute('data-slot', start);

      var time = document.createElement('span');
      time.className = 'time';
      time.textContent = start + '–' + (s && s.end ? s.end : endOf(start));
      li.appendChild(time);

      var status = document.createElement('span');
      status.className = 'status';
      li.appendChild(status);

      if (!s) {
        li.classList.add('unknown');
        status.textContent = 'Unavailable';
      } else if (s.booked) {
        li.classList.add('booked');
        status.textContent = 'Booked';
        var cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'cancel';
        cancel.textContent = 'Cancel';
        cancel.setAttribute('data-booking-id', String(s.bookingId));
        cancel.setAttribute('aria-label', 'Cancel booking at ' + start);
        li.appendChild(cancel);
      } else {
        li.classList.add('free');
        status.textContent = 'Free';
        var book = document.createElement('button');
        book.type = 'button';
        book.className = 'book';
        book.textContent = 'Book';
        book.setAttribute('aria-label', 'Book ' + start);
        li.appendChild(book);
      }
      frag.appendChild(li);
    });
    slotsEl.replaceChildren(frag);
  }

  async function loadSlots() {
    var myLoad = ++loadCounter;
    var courtId = courtSelect.value;
    var date = dateInput.value;
    renderSlots(null);
    try {
      if (!courtId) return;
      if (!date) {
        showMessage('Please choose a date.');
        return;
      }
      slotsEl.setAttribute('aria-busy', 'true');
      var slots = await api('GET', 'api/slots?courtId=' + encodeURIComponent(courtId) + '&date=' + encodeURIComponent(date));
      if (myLoad !== loadCounter) return;
      renderSlots(slots);
    } catch (e) {
      if (myLoad !== loadCounter) return;
      showMessage(e.message);
    } finally {
      if (myLoad === loadCounter) slotsEl.removeAttribute('aria-busy');
    }
  }

  async function loadCourts() {
    try {
      var courts = await api('GET', 'api/courts');
      courtSelect.replaceChildren();
      (courts || []).forEach(function (c) {
        var opt = document.createElement('option');
        opt.value = String(c.id);
        opt.textContent = c.name;
        courtSelect.appendChild(opt);
      });
      if (!courts || courts.length === 0) {
        showMessage('There are no courts yet.');
      }
    } catch (e) {
      showMessage(e.message);
    }
  }

  async function book(start, button) {
    var name = nameInput.value.trim();
    if (!name) {
      showMessage('Please enter your name before booking.');
      nameInput.focus();
      return;
    }
    if (name.length > 50) {
      showMessage('Your name can be at most 50 characters.');
      nameInput.focus();
      return;
    }
    button.disabled = true;
    busy = true;
    try {
      await api('POST', 'api/bookings', {
        courtId: Number(courtSelect.value),
        date: dateInput.value,
        start: start,
        name: name
      });
      showMessage('Booked ' + start + ' for ' + name + '.', 'success');
    } catch (e) {
      showMessage(e.message);
    } finally {
      busy = false;
      await loadSlots();
    }
  }

  async function cancel(bookingId, start) {
    busy = true;
    try {
      await api('DELETE', 'api/bookings/' + encodeURIComponent(bookingId));
      showMessage('Cancelled the booking at ' + start + '.', 'success');
    } catch (e) {
      showMessage(e.message);
    } finally {
      busy = false;
      await loadSlots();
    }
  }

  slotsEl.addEventListener('click', function (ev) {
    var btn = ev.target.closest('button');
    if (!btn || !slotsEl.contains(btn) || busy) return;
    var li = btn.closest('[data-slot]');
    if (!li) return;
    var start = li.getAttribute('data-slot');
    clearMessage();
    if (btn.classList.contains('book')) {
      book(start, btn);
    } else if (btn.classList.contains('cancel')) {
      btn.disabled = true;
      cancel(btn.getAttribute('data-booking-id'), start);
    }
  });

  courtSelect.addEventListener('change', function () { clearMessage(); loadSlots(); });
  dateInput.addEventListener('change', function () { clearMessage(); loadSlots(); });
  nameInput.addEventListener('input', function () {
    if (!messageEl.hidden && messageEl.classList.contains('error') && nameInput.value.trim()) clearMessage();
  });

  async function init() {
    dateInput.value = todayLocal();
    renderSlots(null);
    await loadCourts();
    await loadSlots();
  }

  init();
})();