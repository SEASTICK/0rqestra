(() => {
  const courtSel = document.getElementById('court');
  const dateInput = document.getElementById('date');
  const nameInput = document.getElementById('name');
  const slotsEl = document.getElementById('slots');
  const messageEl = document.getElementById('message');

  function today() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function showMessage(text, kind) {
    messageEl.textContent = text || '';
    messageEl.className = text ? kind : '';
  }

  async function api(method, url, body) {
    const res = await fetch(url, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 204) return null;
    let data = null;
    try { data = await res.json(); } catch { /* no body */ }
    if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
    return data;
  }

  async function loadCourts() {
    const courts = await api('GET', '/api/courts');
    courtSel.replaceChildren(
      ...courts.map((c) => {
        const opt = document.createElement('option');
        opt.value = String(c.id);
        opt.textContent = c.name;
        return opt;
      }),
    );
  }

  let bookingNames = new Map();

  async function loadSlots() {
    if (!courtSel.value || !dateInput.value) {
      slotsEl.replaceChildren();
      return;
    }
    const [slots, bookings] = await Promise.all([
      api('GET', `/api/slots?courtId=${encodeURIComponent(courtSel.value)}&date=${encodeURIComponent(dateInput.value)}`),
      api('GET', '/api/bookings'),
    ]);
    bookingNames = new Map(bookings.map((b) => [b.id, b.name]));
    slotsEl.replaceChildren(...slots.map(renderSlot));
  }

  function renderSlot(slot) {
    const li = document.createElement('li');
    li.dataset.slot = slot.start;
    if (slot.booked) li.classList.add('booked');

    const time = document.createElement('span');
    time.className = 'time';
    time.textContent = `${slot.start}–${slot.end}`;

    const status = document.createElement('span');
    status.className = 'status';

    const btn = document.createElement('button');
    btn.type = 'button';
    if (slot.booked) {
      const who = bookingNames.get(slot.bookingId);
      status.textContent = who ? `Booked by ${who}` : 'Booked';
      btn.className = 'cancel';
      btn.textContent = 'Cancel';
      btn.addEventListener('click', () => cancel(slot, btn));
    } else {
      status.textContent = 'Free';
      btn.className = 'book';
      btn.textContent = 'Book';
      btn.addEventListener('click', () => book(slot, btn));
    }
    li.append(time, status, btn);
    return li;
  }

  async function book(slot, btn) {
    const name = nameInput.value.trim();
    if (!name) {
      showMessage('Please enter your name before booking.', 'error');
      nameInput.focus();
      return;
    }
    if (name.length > 50) {
      showMessage('Name must be at most 50 characters.', 'error');
      return;
    }
    btn.disabled = true;
    try {
      await api('POST', '/api/bookings', {
        courtId: Number(slot.courtId), date: slot.date, start: slot.start, name,
      });
      showMessage(`Booked ${slot.start}–${slot.end} on ${slot.date}.`, 'ok');
    } catch (err) {
      showMessage(err.message, 'error');
    }
    await refresh();
  }

  async function cancel(slot, btn) {
    btn.disabled = true;
    try {
      await api('DELETE', `/api/bookings/${slot.bookingId}`);
      showMessage(`Cancelled ${slot.start}–${slot.end} on ${slot.date}.`, 'ok');
    } catch (err) {
      showMessage(err.message, 'error');
    }
    await refresh();
  }

  async function refresh() {
    try {
      await loadSlots();
    } catch (err) {
      showMessage(err.message, 'error');
    }
  }

  courtSel.addEventListener('change', () => { showMessage(''); refresh(); });
  dateInput.addEventListener('change', () => { showMessage(''); refresh(); });

  dateInput.value = today();
  loadCourts().then(refresh).catch((err) => showMessage(err.message, 'error'));
})();
