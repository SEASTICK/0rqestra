"use strict";

const courtInput = document.querySelector("#court");
const dateInput = document.querySelector("#date");
const nameInput = document.querySelector("#name");
const slotsList = document.querySelector("#slots");
const errorMessage = document.querySelector("#error");
const statusMessage = document.querySelector("#status");
const bookingControls = document.querySelector("#booking-controls");

const today = new Date();
const year = String(today.getFullYear()).padStart(4, "0");
const month = String(today.getMonth() + 1).padStart(2, "0");
const day = String(today.getDate()).padStart(2, "0");
dateInput.value = `${year}-${month}-${day}`;

let slotsRequest = 0;

async function request(path, options) {
  const response = await fetch(path, options);
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error || `Request failed (${response.status}).`);
  }

  return response.status === 204 ? undefined : response.json();
}

function renderSlot(slot) {
  const item = document.createElement("li");
  item.dataset.slot = slot.start;

  const details = document.createElement("div");
  details.textContent = `${slot.start}–${slot.end}`;

  const status = document.createElement("span");
  status.className = "slot-status";
  status.textContent = slot.booked ? "Booked" : "Available";
  details.append(status);

  const button = document.createElement("button");
  button.type = "button";
  button.className = slot.booked ? "cancel" : "book";
  button.textContent = slot.booked ? "Cancel" : "Book";
  button.setAttribute(
    "aria-label",
    slot.booked ? `Cancel booking at ${slot.start}` : `Book slot at ${slot.start}`,
  );
  button.addEventListener("click", () => changeBooking(slot));

  item.append(details, button);
  return item;
}

async function refreshSlots() {
  const requestId = ++slotsRequest;
  slotsList.replaceChildren();
  statusMessage.textContent = "";
  errorMessage.textContent = "";

  if (!courtInput.value) return;

  if (!dateInput.validity.valid) {
    errorMessage.textContent = "Choose a valid date.";
    return;
  }

  const query = new URLSearchParams({
    courtId: courtInput.value,
    date: dateInput.value,
  });

  statusMessage.textContent = "Loading slots…";
  try {
    const slots = await request(`./api/slots?${query}`);
    if (requestId === slotsRequest) {
      slotsList.replaceChildren(...slots.map(renderSlot));
    }
  } catch (error) {
    if (requestId === slotsRequest) {
      errorMessage.textContent = error.message;
    }
  } finally {
    if (requestId === slotsRequest) {
      statusMessage.textContent = "";
    }
  }
}

async function changeBooking(slot) {
  errorMessage.textContent = "";
  const name = nameInput.value.trim();
  if (!slot.booked && !name) {
    errorMessage.textContent = "Enter your name to book a slot.";
    nameInput.focus();
    return;
  }

  bookingControls.disabled = true;
  try {
    if (slot.booked) {
      await request(`./api/bookings/${slot.bookingId}`, { method: "DELETE" });
    } else {
      await request("./api/bookings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          courtId: slot.courtId,
          date: slot.date,
          start: slot.start,
          name,
        }),
      });
    }
    await refreshSlots();
  } catch (error) {
    errorMessage.textContent = error.message;
  } finally {
    bookingControls.disabled = false;
  }
}

async function loadCourts() {
  statusMessage.textContent = "Loading courts…";
  try {
    const courts = await request("./api/courts");
    for (const court of courts) {
      const option = document.createElement("option");
      option.value = String(court.id);
      option.textContent = court.name;
      courtInput.append(option);
    }

    if (courts.length === 0) {
      statusMessage.textContent = "No courts are available.";
      return;
    }

    courtInput.disabled = false;
    courtInput.addEventListener("change", refreshSlots);
    dateInput.addEventListener("change", refreshSlots);
    await refreshSlots();
  } catch (error) {
    statusMessage.textContent = "";
    errorMessage.textContent = error.message;
  }
}

loadCourts();