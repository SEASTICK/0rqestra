(function () {
  'use strict';

  var courtSelect = document.getElementById('court');
  var dateInput = document.getElementById('date');
  var nameInput = document.getElementById('name');
  var slotsList = document.getElementById('slots');
  var messageEl = document.getElementById('message');

  // Incremented on every loadSlots call so stale responses are ignored.
  var loadToken = 0;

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
    if (kind) messageEl.classList.add(kind);
  }

  function clearMessage() {
    showMessage('', null);
  }

  // Reads an error message from a failed response; falls back to a generic text.
  function errorFrom(res) {
    return res.json().then(
      function (body) {
        if (body && typeof body.error === 'string' && body.error) return body.error;
        return 'Request failed (' + res.status + ')';
      },
      function () {
        return 'Request failed (' + res.status + ')';
      }
    );
  }

  function getJson(url) {
    return fetch(url, { headers: { Accept: 'application/json' } }).then(function (res) {
      if (!res.ok) {
        return errorFrom(res).then(function (msg) {
          throw new Error(msg);
        });
      }
      return res.json();
    });
  }

  function loadCourts() {
    return getJson('/api/courts').then(function (courts) {
      while (courtSelect.firstChild) courtSelect.removeChild(courtSelect.firstChild);
      courts.forEach(function (court) {
        var opt = document.createElement('option');
        opt.value = String(court.id);
        opt.textContent = court.name;
        courtSelect.appendChild(opt);
      });
    });
  }

  function renderSlots(slots, namesById) {
    while (slotsList.firstChild) slotsList.removeChild(slotsList.firstChild);
    slots.forEach(function (slot) {
      var li = document.createElement('li');
      li.className = 'slot ' + (slot.booked ? 'booked' : 'free');
      li.setAttribute('data-slot', slot.start);

      var time = document.createElement('span');
      time.className = 'time';
      time.textContent = slot.start + '\u2013' + slot.end;
      li.appendChild(time);

      var who = document.createElement('span');
      who.className = 'who';
      if (slot.booked) {
        var name = slot.bookingId != null ? namesById[slot.bookingId] : undefined;
        who.textContent = name !== undefined ? name : 'Booked';
      } else {
        who.textContent = 'Free';
      }
      li.appendChild(who);

      var button = document.createElement('button');
      button.type = 'button';
      if (slot.booked) {
        button.className = 'cancel';
        button.textContent = 'Cancel';
        if (slot.bookingId != null) button.setAttribute('data-booking-id', String(slot.bookingId));
      } else {
        button.className = 'book';
        button.textContent = 'Book';
      }
      li.appendChild(button);

      slotsList.appendChild(li);
    });
  }

  function loadSlots() {
    var courtId = courtSelect.value;
    var date = dateInput.value;
    var token = ++loadToken;

    if (!courtId || !date) {
      while (slotsList.firstChild) slotsList.removeChild(slotsList.firstChild);
      return Promise.resolve();
    }

    var slotsUrl =
      '/api/slots?courtId=' + encodeURIComponent(courtId) + '&date=' + encodeURIComponent(date);

    return Promise.all([getJson(slotsUrl), getJson('/api/bookings')]).then(
      function (results) {
        if (token !== loadToken) return;
        var namesById = {};
        results[1].forEach(function (b) {
          namesById[b.id] = b.name;
        });
        renderSlots(results[0], namesById);
      },
      function (err) {
        if (token !== loadToken) return;
        showMessage(err.message || 'Could not load slots', 'error');
      }
    );
  }

  function book(button, li) {
    var name = nameInput.value.trim();
    if (!name) {
      showMessage('Please enter your name', 'error');
      return;
    }
    var start = li.getAttribute('data-slot');
    var payload = {
      courtId: Number(courtSelect.value),
      date: dateInput.value,
      start: start,
      name: name
    };

    button.disabled = true;
    fetch('/api/bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload)
    })
      .then(function (res) {
        if (res.status === 201) {
          return res.json().then(function (booking) {
            showMessage(
              'Booked ' + booking.start + '\u2013' + booking.end + ' on ' + booking.date + ' for ' + booking.name,
              'ok'
            );
          });
        }
        return errorFrom(res).then(function (msg) {
          showMessage(msg, 'error');
        });
      })
      .catch(function () {
        showMessage('Network error, please try again', 'error');
      })
      .then(function () {
        button.disabled = false;
        return loadSlots();
      });
  }

  function cancel(button) {
    var id = button.getAttribute('data-booking-id');
    if (!id) {
      showMessage('Unknown booking', 'error');
      return;
    }
    button.disabled = true;
    fetch('/api/bookings/' + encodeURIComponent(id), { method: 'DELETE' })
      .then(function (res) {
        if (res.status === 204 || res.ok) {
          showMessage('Booking cancelled', 'ok');
          return;
        }
        return errorFrom(res).then(function (msg) {
          showMessage(msg, 'error');
        });
      })
      .catch(function () {
        showMessage('Network error, please try again', 'error');
      })
      .then(function () {
        button.disabled = false;
        return loadSlots();
      });
  }

  slotsList.addEventListener('click', function (event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    var button = target.closest('button');
    if (!button || !slotsList.contains(button) || button.disabled) return;
    var li = button.closest('li[data-slot]');
    if (!li) return;
    if (button.classList.contains('book')) {
      book(button, li);
    } else if (button.classList.contains('cancel')) {
      cancel(button);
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

  function init() {
    dateInput.value = todayLocal();
    loadCourts()
      .then(loadSlots)
      .catch(function (err) {
        showMessage((err && err.message) || 'Could not load courts', 'error');
      });
  }

  init();
})();