'use strict';

(function () {
  var courtSelect = document.getElementById('court');
  var dateInput = document.getElementById('date');
  var nameInput = document.getElementById('name');
  var errorEl = document.getElementById('error');
  var slotsEl = document.getElementById('slots');

  // Increments on each slot load so stale responses are ignored.
  var loadCounter = 0;

  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function todayLocal() {
    var d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function showError(message) {
    errorEl.textContent = message;
  }

  function clearError() {
    errorEl.textContent = '';
  }

  // Reads the server's { error } message if present, otherwise a generic one.
  function readError(res) {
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

  function clearChildren(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  function endOf(start) {
    var h = parseInt(start.slice(0, 2), 10) + 1;
    return pad2(h) + ':00';
  }

  function renderSlots(slots) {
    clearChildren(slotsEl);
    slots.forEach(function (slot) {
      var item = document.createElement('div');
      item.className = slot.booked ? 'slot booked' : 'slot';
      item.setAttribute('data-slot', slot.start);

      var info = document.createElement('div');
      info.className = 'slot-info';

      var time = document.createElement('span');
      time.className = 'slot-time';
      time.textContent = slot.start + '\u2013' + (slot.end || endOf(slot.start));

      var status = document.createElement('span');
      status.className = 'slot-status';
      status.textContent = slot.booked ? 'Booked' : 'Free';

      info.appendChild(time);
      info.appendChild(status);
      item.appendChild(info);

      var button = document.createElement('button');
      button.type = 'button';
      if (slot.booked) {
        button.className = 'cancel';
        button.textContent = 'Cancel';
        button.addEventListener('click', function () {
          cancelBooking(slot.bookingId, button);
        });
      } else {
        button.className = 'book';
        button.textContent = 'Book';
        button.addEventListener('click', function () {
          bookSlot(slot.start, button);
        });
      }
      item.appendChild(button);
      slotsEl.appendChild(item);
    });
  }

  function loadSlots() {
    var courtId = courtSelect.value;
    var date = dateInput.value;
    var myLoad = ++loadCounter;

    if (!courtId || !date) {
      clearChildren(slotsEl);
      return Promise.resolve();
    }

    var url = 'api/slots?courtId=' + encodeURIComponent(courtId) +
      '&date=' + encodeURIComponent(date);

    return fetch(url)
      .then(function (res) {
        if (!res.ok) {
          return readError(res).then(function (msg) {
            if (myLoad !== loadCounter) return;
            clearChildren(slotsEl);
            showError(msg);
          });
        }
        return res.json().then(function (slots) {
          if (myLoad !== loadCounter) return;
          renderSlots(Array.isArray(slots) ? slots : []);
        });
      })
      .catch(function () {
        if (myLoad !== loadCounter) return;
        showError('Could not load slots. Please try again.');
      });
  }

  function bookSlot(start, button) {
    var name = nameInput.value.trim();
    if (!name) {
      showError('Please enter your name');
      nameInput.focus();
      return;
    }
    button.disabled = true;

    fetch('api/bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        courtId: Number(courtSelect.value),
        date: dateInput.value,
        start: start,
        name: name
      })
    })
      .then(function (res) {
        if (res.ok) {
          clearError();
          return loadSlots();
        }
        return readError(res).then(function (msg) {
          return loadSlots().then(function () {
            showError(msg);
          });
        });
      })
      .catch(function () {
        showError('Could not reach the server. Please try again.');
        button.disabled = false;
      });
  }

  function cancelBooking(bookingId, button) {
    if (bookingId === null || bookingId === undefined) {
      showError('This booking cannot be cancelled.');
      return;
    }
    button.disabled = true;

    fetch('api/bookings/' + encodeURIComponent(String(bookingId)), { method: 'DELETE' })
      .then(function (res) {
        if (res.status === 204) {
          clearError();
          return loadSlots();
        }
        return readError(res).then(function (msg) {
          return loadSlots().then(function () {
            showError(msg);
          });
        });
      })
      .catch(function () {
        showError('Could not reach the server. Please try again.');
        button.disabled = false;
      });
  }

  function loadCourts() {
    return fetch('api/courts')
      .then(function (res) {
        if (!res.ok) {
          return readError(res).then(function (msg) {
            showError(msg);
          });
        }
        return res.json().then(function (courts) {
          clearChildren(courtSelect);
          (Array.isArray(courts) ? courts : []).forEach(function (court) {
            var option = document.createElement('option');
            option.value = String(court.id);
            option.textContent = court.name;
            courtSelect.appendChild(option);
          });
          if (!courtSelect.options.length) {
            showError('No courts available.');
          }
        });
      })
      .catch(function () {
        showError('Could not load courts. Please try again.');
      });
  }

  courtSelect.addEventListener('change', function () {
    clearError();
    loadSlots();
  });

  dateInput.addEventListener('change', function () {
    clearError();
    loadSlots();
  });

  dateInput.value = todayLocal();
  loadCourts().then(loadSlots);
})();