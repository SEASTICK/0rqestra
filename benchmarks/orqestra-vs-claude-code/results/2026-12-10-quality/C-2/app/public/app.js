"use strict";

(function () {
  var courtSelect = document.getElementById("court");
  var dateInput = document.getElementById("date");
  var nameInput = document.getElementById("name");
  var slotsList = document.getElementById("slots");
  var errorBox = document.getElementById("error");
  var statusBox = document.getElementById("status");

  var loadCounter = 0;

  function todayLocal() {
    var d = new Date();
    var m = String(d.getMonth() + 1).padStart(2, "0");
    var day = String(d.getDate()).padStart(2, "0");
    return d.getFullYear() + "-" + m + "-" + day;
  }

  function showError(message) {
    errorBox.textContent = message;
    errorBox.hidden = false;
  }

  function clearError() {
    errorBox.textContent = "";
    errorBox.hidden = true;
  }

  function setStatus(message) {
    statusBox.textContent = message || "";
  }

  // Calls the API and returns parsed JSON (or null for 204).
  // Throws an Error carrying the server's { error } message on failure.
  async function api(method, path, body) {
    var options = { method: method, headers: { Accept: "application/json" } };
    if (body !== undefined) {
      options.headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(body);
    }
    var res;
    try {
      res = await fetch(path, options);
    } catch (e) {
      throw new Error("Could not reach the server.");
    }
    if (res.status === 204) return null;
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
      var msg = data && typeof data.error === "string" && data.error
        ? data.error
        : "Request failed (" + res.status + ").";
      throw new Error(msg);
    }
    return data;
  }

  async function loadCourts() {
    var courts = await api("GET", "api/courts");
    courtSelect.textContent = "";
    courts.forEach(function (court) {
      var opt = document.createElement("option");
      opt.value = String(court.id);
      opt.textContent = court.name;
      courtSelect.appendChild(opt);
    });
  }

  function renderSlots(slots, namesById) {
    slotsList.textContent = "";
    slots.forEach(function (slot) {
      var li = document.createElement("li");
      li.className = "slot " + (slot.booked ? "is-booked" : "is-free");
      li.setAttribute("data-slot", slot.start);

      var time = document.createElement("span");
      time.className = "time";
      time.textContent = slot.start + "–" + slot.end;
      li.appendChild(time);

      var info = document.createElement("span");
      info.className = "info";

      var button = document.createElement("button");
      button.type = "button";

      if (slot.booked) {
        var who = slot.bookingId != null ? namesById[slot.bookingId] : undefined;
        info.textContent = who ? "Booked by " + who : "Booked";
        button.className = "cancel";
        button.textContent = "Cancel";
        button.addEventListener("click", function () {
          cancelBooking(slot.bookingId, button);
        });
      } else {
        info.textContent = "Free";
        button.className = "book";
        button.textContent = "Book";
        button.addEventListener("click", function () {
          book(slot.start, button);
        });
      }

      li.appendChild(info);
      li.appendChild(button);
      slotsList.appendChild(li);
    });
  }

  async function loadSlots() {
    var courtId = courtSelect.value;
    var date = dateInput.value;
    if (!courtId) {
      slotsList.textContent = "";
      setStatus("No courts available.");
      return;
    }
    if (!date) {
      slotsList.textContent = "";
      showError("Please choose a date.");
      return;
    }
    var myLoad = ++loadCounter;
    setStatus("Loading…");
    var query = "api/slots?courtId=" + encodeURIComponent(courtId) +
      "&date=" + encodeURIComponent(date);
    try {
      var results = await Promise.all([
        api("GET", query),
        api("GET", "api/bookings").catch(function () { return []; })
      ]);
      if (myLoad !== loadCounter) return; // a newer load has started
      var namesById = {};
      (results[1] || []).forEach(function (b) {
        namesById[b.id] = b.name;
      });
      renderSlots(results[0], namesById);
      setStatus("");
    } catch (e) {
      if (myLoad !== loadCounter) return;
      slotsList.textContent = "";
      setStatus("");
      showError(e.message);
    }
  }

  async function book(start, button) {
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
    try {
      await api("POST", "api/bookings", {
        courtId: Number(courtSelect.value),
        date: dateInput.value,
        start: start,
        name: name
      });
      setStatus("Booked " + start + ".");
    } catch (e) {
      showError(e.message);
    }
    await loadSlots();
  }

  async function cancelBooking(bookingId, button) {
    clearError();
    if (bookingId == null) {
      showError("This booking cannot be cancelled.");
      return;
    }
    button.disabled = true;
    try {
      await api("DELETE", "api/bookings/" + encodeURIComponent(bookingId));
      setStatus("Booking cancelled.");
    } catch (e) {
      showError(e.message);
    }
    await loadSlots();
  }

  courtSelect.addEventListener("change", function () {
    clearError();
    loadSlots();
  });
  dateInput.addEventListener("change", function () {
    clearError();
    loadSlots();
  });
  nameInput.addEventListener("input", function () {
    if (nameInput.value.trim()) clearError();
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