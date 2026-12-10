"use strict";

(function () {
  var courtSelect = document.getElementById("court");
  var dateInput = document.getElementById("date");
  var nameInput = document.getElementById("name");
  var slotsEl = document.getElementById("slots");
  var errorEl = document.getElementById("error");
  var statusEl = document.getElementById("status");

  var SLOT_STARTS = [];
  for (var h = 8; h < 22; h++) {
    SLOT_STARTS.push(pad(h) + ":00");
  }

  // Incremented on every refresh so stale responses are ignored.
  var refreshToken = 0;

  function pad(n) {
    return (n < 10 ? "0" : "") + n;
  }

  // Today's date in the browser's local time zone as YYYY-MM-DD.
  function todayLocal() {
    var d = new Date();
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  }

  function endOf(start) {
    var hour = parseInt(start.slice(0, 2), 10);
    return pad(hour + 1) + ":00";
  }

  function showError(message) {
    errorEl.textContent = message;
    errorEl.hidden = false;
  }

  function clearError() {
    errorEl.textContent = "";
    errorEl.hidden = true;
  }

  function setStatus(message) {
    statusEl.textContent = message || "";
  }

  // Calls the API and resolves with parsed JSON (or null for 204).
  // Rejects with an Error whose message is the API's { error } text.
  function api(method, path, body) {
    var options = { method: method, headers: { Accept: "application/json" } };
    if (body !== undefined) {
      options.headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(body);
    }
    return fetch(path, options).then(
      function (res) {
        if (res.status === 204) return null;
        return res.text().then(function (text) {
          var data = null;
          if (text) {
            try {
              data = JSON.parse(text);
            } catch (e) {
              data = null;
            }
          }
          if (!res.ok) {
            var msg = data && typeof data.error === "string" && data.error
              ? data.error
              : "Request failed (" + res.status + ")";
            throw new Error(msg);
          }
          return data;
        });
      },
      function () {
        throw new Error("Could not reach the server. Check your connection and try again.");
      }
    );
  }

  function loadCourts() {
    return api("GET", "api/courts").then(function (courts) {
      courtSelect.textContent = "";
      (courts || []).forEach(function (court) {
        var opt = document.createElement("option");
        opt.value = String(court.id);
        opt.textContent = court.name;
        courtSelect.appendChild(opt);
      });
      if (!courts || courts.length === 0) {
        showError("No courts are available.");
      }
    });
  }

  function renderSlots(slots, namesById) {
    slotsEl.textContent = "";
    slots.forEach(function (slot) {
      var li = document.createElement("li");
      li.className = "slot" + (slot.booked ? " booked" : "");
      li.setAttribute("data-slot", slot.start);

      var time = document.createElement("span");
      time.className = "time";
      time.textContent = slot.start + "–" + (slot.end || endOf(slot.start));
      li.appendChild(time);

      var info = document.createElement("span");
      info.className = "info";

      var button = document.createElement("button");
      button.type = "button";

      if (slot.booked) {
        var who = slot.bookingId != null ? namesById[slot.bookingId] : undefined;
        // Booker names are inserted as text only, never as HTML.
        info.textContent = who ? "Booked by " + who : "Booked";
        button.className = "cancel";
        button.textContent = "Cancel";
        button.setAttribute("aria-label", "Cancel booking at " + slot.start);
        button.addEventListener("click", function () {
          cancelBooking(slot, button);
        });
      } else {
        info.textContent = "Free";
        button.className = "book";
        button.textContent = "Book";
        button.setAttribute("aria-label", "Book " + slot.start);
        button.addEventListener("click", function () {
          bookSlot(slot, button);
        });
      }

      li.appendChild(info);
      li.appendChild(button);
      slotsEl.appendChild(li);
    });
  }

  function refreshSlots() {
    var courtId = courtSelect.value;
    var date = dateInput.value;
    var token = ++refreshToken;

    if (!courtId) {
      slotsEl.textContent = "";
      return Promise.resolve();
    }
    if (!date) {
      slotsEl.textContent = "";
      showError("Please choose a date.");
      return Promise.resolve();
    }

    setStatus("Loading slots…");
    var slotsReq = api(
      "GET",
      "api/slots?courtId=" + encodeURIComponent(courtId) + "&date=" + encodeURIComponent(date)
    );
    // Names are only used for display; a failure here must not hide the slots.
    var bookingsReq = api("GET", "api/bookings").catch(function () {
      return [];
    });

    return Promise.all([slotsReq, bookingsReq]).then(
      function (results) {
        if (token !== refreshToken) return;
        var slots = Array.isArray(results[0]) ? results[0] : [];
        var namesById = {};
        (Array.isArray(results[1]) ? results[1] : []).forEach(function (b) {
          if (b && b.id != null) namesById[b.id] = b.name;
        });
        renderSlots(slots, namesById);
        setStatus("");
      },
      function (err) {
        if (token !== refreshToken) return;
        slotsEl.textContent = "";
        setStatus("");
        showError(err.message);
      }
    );
  }

  function bookSlot(slot, button) {
    clearError();
    var name = nameInput.value.trim();
    if (!name) {
      showError("Please enter your name before booking.");
      nameInput.focus();
      return;
    }
    if (name.length > 50) {
      showError("Name must be at most 50 characters.");
      nameInput.focus();
      return;
    }
    button.disabled = true;
    api("POST", "api/bookings", {
      courtId: Number(courtSelect.value),
      date: dateInput.value,
      start: slot.start,
      name: name
    }).then(
      function () {
        setStatus("Booked " + slot.start + ".");
        return refreshSlots();
      },
      function (err) {
        showError(err.message);
        // Refresh anyway, e.g. after a 409 someone else took the slot.
        return refreshSlots();
      }
    );
  }

  function cancelBooking(slot, button) {
    clearError();
    if (slot.bookingId == null) {
      showError("This booking cannot be cancelled.");
      return;
    }
    button.disabled = true;
    api("DELETE", "api/bookings/" + encodeURIComponent(slot.bookingId)).then(
      function () {
        setStatus("Cancelled " + slot.start + ".");
        return refreshSlots();
      },
      function (err) {
        showError(err.message);
        return refreshSlots();
      }
    );
  }

  function onSelectionChange() {
    clearError();
    refreshSlots();
  }

  courtSelect.addEventListener("change", onSelectionChange);
  dateInput.addEventListener("change", onSelectionChange);
  nameInput.addEventListener("input", function () {
    if (nameInput.value.trim()) clearError();
  });

  dateInput.value = todayLocal();

  // Show the 14 slot rows immediately (without buttons) so the layout is stable while loading.
  renderSlots(
    SLOT_STARTS.map(function (s) {
      return { start: s, end: endOf(s), booked: false, bookingId: null, placeholder: true };
    }).map(function (s) { return s; }),
    {}
  );
  Array.prototype.forEach.call(slotsEl.querySelectorAll("button"), function (b) {
    b.disabled = true;
  });

  loadCourts()
    .then(refreshSlots)
    .catch(function (err) {
      slotsEl.textContent = "";
      showError(err.message);
    });
})();