'use strict';

(function () {
  var courtSelect = document.getElementById('court');
  var dateInput = document.getElementById('date');
  var nameInput = document.getElementById('name');
  var slotsList = document.getElementById('slots');
  var messageEl = document.getElementById('message');

  // Increments on every slot load so that a slow, older response
  // never overwrites the result of a newer request.
  var loadSeq = 0;

  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function todayLocal() {
    var d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function showMessage(text, kind) {
    if (!messageEl) return;
    messageEl.textContent = text;
    messageEl.classList.remove('error', 'ok');
    if (kind === 'error' || kind === 'ok') {
      messageEl.classList.add(kind);
    }
  }

  function clearMessage() {
    if (!messageEl) return;
    messageEl.textContent = '';
    messageEl.classList.remove('error', 'ok');
  }

  // Reads { error } from a failed response; falls back to the HTTP status.
  async function errorText(res) {
    try {
      var data = await res.json();
      if (data && typeof data.error === 'string' && data.error !== '') {
        return data.error;
      }
    } catch (e) {
      // body was not JSON
    }
    return 'Request failed (' + res.status + (res.statusText ? ' ' + res.statusText : '') + ')';
  }

  function networkError(err) {
    var detail = err && err.message ? ': ' + err.message : '';
    showMessage('Network error' + detail, 'error');
  }

  async function loadCourts() {
    var res;
    try {
      res = await fetch('/api/courts', { headers: { Accept: 'application/json' } });
    } catch (err) {
      networkError(err);
      return false;
    }
    if (!res.ok) {
      showMessage(await errorText(res), 'error');
      return false;
    }
    var courts;
    try {
      courts = await res.json();
    } catch (err) {
      showMessage('Could not read the list of courts', 'error');
      return false;
    }
    while (courtSelect.firstChild) courtSelect.removeChild(courtSelect.firstChild);
    if (!Array.isArray(courts)) courts = [];
    courts.forEach(function (court) {
      var opt = document.createElement('option');
      opt.value = String(court.id);
      opt.textContent = String(court.name);
      courtSelect.appendChild(opt);
    });
    if (courts.length === 0) {
      showMessage('No courts available', 'error');
      return false;
    }
    return true;
  }

  function renderSlots(slots) {
    while (slotsList.firstChild) slotsList.removeChild(slotsList.firstChild);
    slots.forEach(function (slot) {
      var li = document.createElement('li');
      li.setAttribute('data-slot', String(slot.start));
      li.className = slot.booked ? 'booked' : 'free';

      var time = document.createElement('span');
      time.className = 'time';
      time.textContent = String(slot.start) + '\u2013' + String(slot.end);

      var status = document.createElement('span');
      status.className = 'status';
      status.textContent = slot.booked ? 'Booked' : 'Free';

      var button = document.createElement('button');
      button.type = 'button';
      if (slot.booked) {
        button.className = 'cancel';
        button.textContent = 'Cancel';
        if (slot.bookingId !== null && slot.bookingId !== undefined) {
          button.setAttribute('data-booking-id', String(slot.bookingId));
        }
      } else {
        button.className = 'book';
        button.textContent = 'Book';
      }

      li.appendChild(time);
      li.appendChild(status);
      li.appendChild(button);
      slotsList.appendChild(li);
    });
  }

  async function loadSlots() {
    var courtId = courtSelect.value;
    var date = dateInput.value;
    var seq = ++loadSeq;

    if (!courtId || !date) {
      while (slotsList.firstChild) slotsList.removeChild(slotsList.firstChild);
      return;
    }

    var url = '/api/slots?courtId=' + encodeURIComponent(courtId) +
      '&date=' + encodeURIComponent(date);
    var res;
    try {
      res = await fetch(url, { headers: { Accept: 'application/json' } });
    } catch (err) {
      if (seq === loadSeq) networkError(err);
      return;
    }
    if (seq !== loadSeq) return;
    if (!res.ok) {
      var text = await errorText(res);
      if (seq !== loadSeq) return;
      while (slotsList.firstChild) slotsList.removeChild(slotsList.firstChild);
      showMessage(text, 'error');
      return;
    }
    var slots;
    try {
      slots = await res.json();
    } catch (err) {
      if (seq === loadSeq) showMessage('Could not read the slots', 'error');
      return;
    }
    if (seq !== loadSeq) return;
    renderSlots(Array.isArray(slots) ? slots : []);
  }

  async function book(start, button) {
    var name = nameInput.value.trim();
    if (name === '') {
      showMessage('Please enter your name', 'error');
      nameInput.focus();
      return;
    }
    var date = dateInput.value;
    button.disabled = true;
    var res;
    try {
      res = await fetch('/api/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          courtId: Number(courtSelect.value),
          date: date,
          start: start,
          name: name
        })
      });
    } catch (err) {
      button.disabled = false;
      networkError(err);
      return;
    }
    if (res.status === 201) {
      showMessage('Booked ' + start + ' on ' + date + '.', 'ok');
    } else {
      showMessage(await errorText(res), 'error');
    }
    await loadSlots();
  }

  async function cancel(bookingId, start, button) {
    if (!bookingId) {
      showMessage('This booking cannot be cancelled', 'error');
      return;
    }
    button.disabled = true;
    var res;
    try {
      res = await fetch('/api/bookings/' + encodeURIComponent(bookingId), {
        method: 'DELETE',
        headers: { Accept: 'application/json' }
      });
    } catch (err) {
      button.disabled = false;
      networkError(err);
      return;
    }
    if (res.status === 204) {
      showMessage('Cancelled the booking at ' + start + '.', 'ok');
    } else {
      showMessage(await errorText(res), 'error');
    }
    await loadSlots();
  }

  slotsList.addEventListener('click', function (event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    var button = target.closest('button');
    if (!button || !slotsList.contains(button) || button.disabled) return;
    var li = button.closest('li[data-slot]');
    if (!li) return;
    var start = li.getAttribute('data-slot');

    if (button.classList.contains('book')) {
      book(start, button);
    } else if (button.classList.contains('cancel')) {
      cancel(button.getAttribute('data-booking-id'), start, button);
    }
  });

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
    var ok = await loadCourts();
    if (ok) await loadSlots();
  }

  init();
})();