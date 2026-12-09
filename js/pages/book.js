"use strict";

const params = new URLSearchParams(location.search);
const focusRoom = params.get("room");
let studio = null;
let ROOMS = [];

/* ============ State ============ */
const wantedDate = params.get("date");
function validISODate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value || "") && toISO(parseISO(value)) === value;
}
const initialDate = validISODate(wantedDate) ? wantedDate : toISO(new Date());
const state = {
  date: initialDate,
  calendarMonth: parseISO(initialDate),
  rangeStart: null,
  rangeEnd: null,
  bookings: [],
  selectedDates: [],
  selectedRoomId: focusRoom,
  bookingStarted: false,
  pick: null, // { roomId, start, end } where end is exclusive; end === null while choosing
};

/* ============ Helpers ============ */
function isPast(hour) { return slotStarted(state.date, hour); }
function formatMoney(amount) {
  return `${CURRENCY}${Number(amount).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
}

/* ============ Rendering ============ */
function renderRoomOptions() {
  const root = $("#room-options");
  if (!root) return;
  root.replaceChildren();

  ROOMS.forEach(room => {
    const selected = room.id === state.selectedRoomId;
    const button = el("button", selected ? "room-option active" : "room-option");
    button.type = "button";
    button.setAttribute("aria-pressed", selected ? "true" : "false");
    const imagePath = room.images[0];
    if (imagePath) {
      const image = el("img", "room-option-image");
      image.src = imagePath;
      image.alt = `${room.name} at Studizz1`;
      image.loading = "lazy";
      image.addEventListener("error", () => {
        image.remove();
        button.classList.add("room-option-no-image");
      }, { once: true });
      button.append(image);
    } else {
      button.classList.add("room-option-no-image");
    }
    button.append(
      el("strong", "", room.name),
      el("span", "", room.desc),
      el("span", "room-price", `${CURRENCY}${room.rate}/hour`)
    );
    button.addEventListener("click", () => {
      if (state.selectedRoomId !== room.id) state.pick = null;
      state.selectedRoomId = room.id;
      state.bookingStarted = true;
      renderBookingPhase();
      renderRoomOptions();
      renderTimeline();
      renderSelectedDates();
      renderSummary();
    });
    root.append(button);
  });

  const dateButton = $("#calendar-toggle");
  dateButton.disabled = !state.selectedRoomId;
  if (!state.selectedRoomId) {
    dateButton.textContent = "Select a room first";
    setCalendarOpen(false);
  }
}

function renderBookingPhase() {
  const selectedRoom = ROOMS.find(room => room.id === state.selectedRoomId);
  const isBooking = state.bookingStarted && Boolean(selectedRoom);
  $("main").classList.toggle("room-step", !isBooking);
  $("main").classList.toggle("booking-mode", isBooking);
  $("#booking-content").hidden = !isBooking;
  $("#room-select-title").textContent = isBooking ? "Your room" : "Choose a room";
  $("#room-select-help").hidden = isBooking;
  $("#room-options").hidden = isBooking;
  $("#selected-room-summary").hidden = !isBooking;

  const address = `${studio.address}, ${studio.city}.`;
  $("#studio-sub").textContent = isBooking
    ? `${address} Choose dates and hours for ${selectedRoom.name}.`
    : `${address} Select a room to begin booking.`;
  if (selectedRoom) {
    $("#selected-room-name").textContent = selectedRoom.name;
    $("#selected-room-desc").textContent = selectedRoom.desc;
    $("#selected-room-price").textContent = `${CURRENCY}${selectedRoom.rate}/hour`;

    const summary = $("#selected-room-summary");
    let gallery = $("#selected-room-gallery");
    if (!gallery) {
      gallery = el("div", "selected-room-gallery");
      gallery.id = "selected-room-gallery";
      summary.prepend(gallery);
    }
    const photos = selectedRoom.images;
    gallery.hidden = photos.length === 0;
    gallery.replaceChildren(...photos.map((src, imageIndex) => {
      const image = el("img", "selected-room-photo");
      image.src = src;
      image.alt = `${selectedRoom.name} photo ${imageIndex + 1}`;
      image.addEventListener("error", () => {
        image.remove();
        if (!gallery.children.length) gallery.hidden = true;
      }, { once: true });
      return image;
    }));
  }
}

async function refresh() {
  try {
    const s = await api.schedule(studio.id, state.date);
    state.bookings = [...s.bookings, ...s.gigs.map(g => ({ ...g, label: g.title, gig: true }))];
  } catch (err) {
    state.bookings = [];
    showError(err.message);
  }
  state.pick = null;
  $("#schedule-title").textContent = `Schedule · ${fmtDate(state.date)}`;
  renderCalendar();
  renderRoomOptions();
  renderTimeline();
  renderList();
  renderSelectedDates();
  renderSummary();
}

function renderTimeline() {
  const root = $("#timeline");
  root.style.setProperty("--hours", hours.length);
  root.replaceChildren();

  const ruler = el("div", "row ruler");
  ruler.style.setProperty("--row-index", 0);
  ruler.append(el("div", "room"));
  hours.forEach(h => ruler.append(el("div", "tick", fmtHour(h))));
  root.append(ruler);

  const visibleRooms = state.selectedRoomId
    ? ROOMS.filter(room => room.id === state.selectedRoomId)
    : ROOMS;
  visibleRooms.forEach((room, rowIndex) => {
    const row = el("div", "row focus");
    row.style.setProperty("--row-index", rowIndex + 1);
    row.setAttribute("role", "row");
    const label = el("div", "room");
    label.append(el("strong", "", room.name), el("span", "", `${room.desc} · ${CURRENCY}${room.rate}/hr`));
    row.append(label);

    const mine = state.bookings.filter(b => b.roomId === room.id);
    for (let i = 0; i < hours.length; i++) {
      const h = hours[i];
      const booking = mine.find(b => b.start === h);
      if (booking) {
        const span = booking.end - booking.start;
        const clip = el("div", booking.gig ? "clip gig" : "clip", booking.label);
        clip.append(el("small", "", `${booking.gig ? "Gig · " : ""}${fmtHour(booking.start)}–${fmtHour(booking.end)}`));
        clip.style.gridColumn = `span ${span}`;
        row.append(clip);
        i += span - 1;
        continue;
      }
      const slot = el("button", "slot");
      slot.type = "button";
      slot.disabled = isPast(h);
      slot.setAttribute("aria-label", `${room.name}, ${fmtHour(h)}`);
      if (isPicked(room.id, h)) slot.classList.add("picked");
      slot.addEventListener("click", () => choose(room.id, h));
      row.append(slot);
    }
    root.append(row);
  });
}

function isPicked(roomId, h) {
  const p = state.pick;
  if (!p || p.roomId !== roomId) return false;
  return h >= p.start && h < (p.end ?? p.start + 1);
}

function renderSummary() {
  const box = $("#summary");
  const btn = $("#book");
  const p = state.pick;
  const dates = state.selectedDates.length ? state.selectedDates : [state.date];
  const selectedRoom = ROOMS.find(room => room.id === state.selectedRoomId);
  const duration = p && p.end !== null ? p.end - p.start : null;
  const depositPercent = Math.round(depositRate * 100);
  $("#deposit-label").textContent = `Required downpayment · ${depositPercent}%`;
  $("#deposit-note").textContent = `A ${depositPercent}% GCash downpayment is required. Dates are held for 24 hours; the studio confirms your booking after verifying the payment reference. The remaining balance is due at the studio.`;
  $("#hourly-rate").textContent = selectedRoom ? `${formatMoney(selectedRoom.rate)} / hour` : "—";
  if (selectedRoom && duration) {
    const dailyRate = selectedRoom.rate * duration;
    const totalCents = Math.round(dailyRate * dates.length * 100);
    const total = totalCents / 100;
    const deposit = Math.round(totalCents * depositRate) / 100;
    $("#daily-rate-label").textContent = `Daily rate · ${duration} hr${duration === 1 ? "" : "s"}`;
    $("#daily-rate").textContent = `${formatMoney(dailyRate)} / date`;
    $("#total-rate-label").textContent = `Total · ${dates.length} date${dates.length === 1 ? "" : "s"}`;
    $("#total-rate").textContent = formatMoney(total);
    $("#deposit-rate").textContent = formatMoney(deposit);
    $("#remaining-rate").textContent = formatMoney(total - deposit);
  } else {
    $("#daily-rate-label").textContent = "Daily rate";
    $("#daily-rate").textContent = selectedRoom ? "Choose hours" : "—";
    $("#total-rate-label").textContent = "Total";
    $("#total-rate").textContent = selectedRoom ? "Choose hours and dates" : "—";
    $("#deposit-rate").textContent = selectedRoom ? "Choose hours and dates" : "—";
    $("#remaining-rate").textContent = selectedRoom ? "Choose hours and dates" : "—";
  }
  box.classList.remove("ready");
  btn.textContent = currentUser ? "Book studio" : "Log in to book";

  if (!p) {
    box.textContent = state.selectedRoomId
      ? "Room selected. Choose a date or date range, then click a start hour and an end hour."
      : "Choose a room first, then select dates and booking hours.";
    btn.disabled = true;
    return;
  }
  const room = ROOMS.find(r => r.id === p.roomId);
  if (p.end === null) {
    box.textContent = `${room.name} from ${fmtHour(p.start)}. Now click the last hour you need.`;
    btn.disabled = true;
    return;
  }
  const hrs = p.end - p.start;
  box.replaceChildren(
    el("strong", "", `${room.name} · ${dates.length} ${dates.length === 1 ? "date" : "dates"}`),
    document.createElement("br"),
    document.createTextNode(`${fmtHour(p.start)}–${fmtHour(p.end)} (${hrs} hr${hrs === 1 ? "" : "s"} per date)`)
  );
  box.classList.add("ready");
  btn.textContent = currentUser ? `Book ${dates.length} ${dates.length === 1 ? "session" : "sessions"}` : "Log in to book";
  btn.disabled = false;
}

function renderSelectedDates() {
  const summary = $("#selected-dates");
  if (!state.selectedRoomId) {
    $("#calendar-toggle").textContent = "Select a room first";
    summary.textContent = "Choose a room before selecting booking dates.";
    return;
  }
  if (!state.rangeStart) {
    $("#calendar-toggle").textContent = `Choose dates · ${parseISO(state.date).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}`;
    summary.textContent = `No date range selected. ${fmtDate(state.date)} will be used.`;
    return;
  }
  if (!state.rangeEnd) {
    $("#calendar-toggle").textContent = `Choose dates · ${parseISO(state.rangeStart).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}`;
    summary.textContent = `Start: ${fmtDate(state.rangeStart)}. Choose an end date, or book this day only.`;
    return;
  }
  const start = parseISO(state.rangeStart).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  const end = parseISO(state.rangeEnd).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  $("#calendar-toggle").textContent = `Change dates · ${start} – ${end}`;
  summary.textContent = `${fmtDate(state.rangeStart)} – ${fmtDate(state.rangeEnd)} (${state.selectedDates.length} dates)`;
}

function renderCalendar() {
  const month = state.calendarMonth;
  const year = month.getFullYear();
  const monthIndex = month.getMonth();
  $("#calendar-month").textContent = month.toLocaleDateString(undefined, { month: "long", year: "numeric" });

  const calendar = $("#calendar");
  calendar.replaceChildren();
  const firstDay = new Date(year, monthIndex, 1).getDay();
  const gridStart = new Date(year, monthIndex, 1 - firstDay);
  const today = toISO(new Date());
  const maxDate = shiftDate(today, 90);
  const rangeEnd = state.rangeEnd || state.rangeStart;

  for (let i = 0; i < 42; i++) {
    const date = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
    const iso = toISO(date);
    const inRange = Boolean(state.rangeStart && iso >= state.rangeStart && iso <= rangeEnd);
    const day = el("button", "calendar-day", String(date.getDate()));
    day.type = "button";
    day.disabled = iso < today || iso > maxDate;
    day.setAttribute("aria-label", `${fmtDate(iso)}${day.disabled ? ", unavailable" : ""}`);
    day.setAttribute("aria-pressed", inRange ? "true" : "false");
    if (date.getMonth() !== monthIndex) day.classList.add("outside-month");
    if (iso === today) day.classList.add("today");
    if (inRange) day.classList.add("in-range");
    if (iso === state.rangeStart) day.classList.add("range-start");
    if (iso === state.rangeEnd) day.classList.add("range-end");
    day.addEventListener("click", () => selectDate(iso));
    calendar.append(day);
  }

  const help = $("#calendar-help");
  if (!state.rangeStart) {
    help.textContent = "Choose a start date; choose another date to make a range.";
  } else if (!state.rangeEnd) {
    help.textContent = `Start: ${fmtDate(state.rangeStart)}. Choose an end date, or keep it as a single day.`;
  } else {
    help.textContent = `${fmtDate(state.rangeStart)} – ${fmtDate(state.rangeEnd)} · click a date to start a new range.`;
  }
}

function selectDate(date) {
  showError("");
  const today = toISO(new Date());
  if (date < today || date > shiftDate(today, 90)) {
    showError("Choose dates within the next 90 days.");
    return;
  }

  if (!state.rangeStart || state.rangeEnd) {
    state.rangeStart = date;
    state.rangeEnd = null;
  } else if (date < state.rangeStart) {
    state.rangeEnd = state.rangeStart;
    state.rangeStart = date;
  } else {
    state.rangeEnd = date;
  }

  const end = state.rangeEnd || state.rangeStart;
  state.selectedDates = [];
  for (let day = state.rangeStart; day <= end; day = shiftDate(day, 1)) {
    state.selectedDates.push(day);
  }
  state.date = date;
  if (date.slice(0, 7) !== toISO(state.calendarMonth).slice(0, 7)) {
    state.calendarMonth = parseISO(date);
  }
  refresh();
}

function renderList() {
  const ul = $("#booking-list");
  ul.replaceChildren();
  if (!state.bookings.length) {
    ul.append(el("li", "empty", "No bookings yet for this day."));
    return;
  }
  [...state.bookings]
    .sort((a, b) => a.start - b.start)
    .forEach(b => {
      const room = ROOMS.find(r => r.id === b.roomId);
      const li = el("li");
      li.append(el("span", "", `${room ? room.name : "Room"} · ${fmtHour(b.start)}–${fmtHour(b.end)} · ${b.label}`));
      if (!b.gig && b.canCancel) {
        const cancel = el("button", "", "Cancel");
        cancel.type = "button";
        cancel.addEventListener("click", async () => {
          const pending = ["Deposit pending", "Payment under review"].includes(b.label);
          const message = pending
            ? "Cancel the entire request and release all selected dates? Any refund for a payment already made is handled manually by the studio."
            : "Cancel this booking?";
          if (!confirm(message)) return;
          try {
            await api.cancel(b.id);
            toast(pending ? "Booking request cancelled." : "Booking cancelled.");
          } catch (err) {
            showError(err.message);
          }
          refresh();
        });
        li.append(cancel);
      }
      ul.append(li);
    });
}

function renderWho() {
  const box = $("#who");
  $("#client-name-field").hidden = !currentUser || !["owner", "admin"].includes(currentUser.role);
  box.replaceChildren();
  if (currentUser) {
    box.textContent = `Booking as ${currentUser.name} (${currentUser.email})`;
    return;
  }
  const link = el("a", "", "Log in or sign up");
  link.href = loginUrl();
  box.append("You need an account to book. ", link, ".");
}

function loginUrl() {
  return `login.html?next=${encodeURIComponent(`book.html?studio=${studio.id}&date=${state.date}`)}`;
}

/* ============ Selection ============ */
function choose(roomId, h) {
  const p = state.pick;
  showError("");
  // First click, a different room, or a finished selection: start over
  if (!p || p.roomId !== roomId || p.end !== null) {
    state.selectedRoomId = roomId;
    state.pick = { roomId, start: h, end: null };
  } else {
    const start = Math.min(p.start, h);
    const last = Math.max(p.start, h);
    const blocked = state.bookings.some(b =>
      b.roomId === roomId && start < b.end && b.start < last + 1);
    const past = hours.some(x => x >= start && x <= last && isPast(x));
    state.pick = (blocked || past)
      ? { roomId, start: h, end: null }
      : { roomId, start, end: last + 1 };
    if (blocked) showError("That range overlaps an existing booking.");
  }
  state.bookingStarted = true;
  renderBookingPhase();
  renderRoomOptions();
  renderTimeline();
  renderSelectedDates();
  renderSummary();
}

/* ============ Booking form ============ */
function showError(msg) { $("#error").textContent = msg; }

$("#booking-form").addEventListener("submit", async e => {
  e.preventDefault();
  showError("");
  const p = state.pick;

  if (!currentUser) { location.href = loginUrl(); return; }
  if (!state.selectedRoomId) return showError("Choose a room first.");
  if (!p || p.end === null) return showError("Pick a room and a time range first.");

  const button = $("#book");
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  const dates = state.selectedDates.length ? [...state.selectedDates].sort() : [state.date];
  const clientName = $("#client-name-field").hidden ? "" : $("#client-name").value.trim();
  try {
    const result = await api.bookDates({
      studioId: studio.id,
      roomId: p.roomId,
      dates,
      start: p.start,
      end: p.end,
      notes: $("#notes").value.trim(),
      clientName,
    });
    const room = ROOMS.find(r => r.id === p.roomId);
    const forClient = clientName ? ` for ${clientName}` : "";
    state.pick = null;
    state.selectedDates = [];
    state.rangeStart = null;
    state.rangeEnd = null;
    $("#notes").value = "";
    $("#client-name").value = "";
    await refresh();
    const submitted = await showGcashPaymentDialog(result.payment);
    toast(submitted
      ? `Payment reference submitted for ${room.name}${forClient}. The studio will review it.`
      : `Your dates are held for 24 hours. Finish payment from your dashboard.`);
  } catch (err) {
    if (err.status === 401) { location.href = loginUrl(); return; }
    await refresh();
    showError(err.message);
  } finally {
    button.disabled = false;
    button.removeAttribute("aria-busy");
  }
});

/* ============ Date navigation ============ */
function changeCalendarMonth(amount) {
  state.calendarMonth = new Date(
    state.calendarMonth.getFullYear(),
    state.calendarMonth.getMonth() + amount,
    1
  );
  renderCalendar();
}

function setCalendarOpen(open) {
  $("#calendar-panel").hidden = !open;
  $("#calendar-toggle").setAttribute("aria-expanded", String(open));
}

$("#calendar-toggle").addEventListener("click", () => {
  setCalendarOpen($("#calendar-panel").hidden);
});
$("#prev").addEventListener("click", () => changeCalendarMonth(-1));
$("#next").addEventListener("click", () => changeCalendarMonth(1));
$("#close-calendar").addEventListener("click", () => {
  setCalendarOpen(false);
  $("#calendar-toggle").focus();
});
$("#today").addEventListener("click", () => {
  const today = toISO(new Date());
  state.calendarMonth = parseISO(today);
  state.date = today;
  state.rangeStart = today;
  state.rangeEnd = null;
  state.selectedDates = [today];
  refresh();
});
$("#change-room").addEventListener("click", () => {
  state.bookingStarted = false;
  state.pick = null;
  renderBookingPhase();
  renderRoomOptions();
  renderSummary();
});
document.addEventListener("click", event => {
  if (!$("#date-picker").contains(event.target)) setCalendarOpen(false);
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !$("#calendar-panel").hidden) {
    setCalendarOpen(false);
    $("#calendar-toggle").focus();
  }
});

/* ============ Start ============ */
async function init() {
  try {
    await initApp();
    const id = params.get("studio");
    if (id) studio = await api.studio(id);
    else studio = (await api.studios())[0] || null;
  } catch (err) {
    $("#studio-name").textContent = "Studio unavailable";
    $("#studio-sub").textContent = `Couldn't load the studio: ${err.message}`;
    document.querySelector(".schedule").hidden = true;
    document.querySelector(".panel").hidden = true;
    return;
  }

  if (!studio) {
    $("#studio-name").textContent = "Studio unavailable";
    $("#studio-sub").textContent = "Please return to the studio page and try again.";
    document.querySelector(".schedule").hidden = true;
    document.querySelector(".panel").hidden = true;
    return;
  }

  ROOMS = studio.rooms;
  state.selectedRoomId = ROOMS.some(room => room.id === focusRoom) ? focusRoom : null;
  state.bookingStarted = Boolean(state.selectedRoomId);
  document.title = `Book a room – ${studio.name}`;
  $("#studio-name").textContent = studio.name;
  renderBookingPhase();
  renderWho();
  await refresh();
}

init();
