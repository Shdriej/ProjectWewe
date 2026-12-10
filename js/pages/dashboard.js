"use strict";

let studios = [];                        // studios this user manages, each with its rooms
const paging = { bookings: 1, users: 1, accounts: 1 };
const PAGE_SIZE = 15;
let myBookings = [];
let myBookingsStatusFilter = "";
let studioBookingsCache = null;
let studioBookingsStatusFilter = "";
let bookingNotificationSnapshot = null;
let notificationRefreshInFlight = false;
let bookingNotificationSort = "recent";
let bookingNotificationBookings = [];
let bookingNotificationAudience = "customer";

const STUDIO_BOOKING_STATUSES = [
  "Awaiting downpayment",
  "Payment hold expired",
  "Payment rejected",
  "Payment under review",
  "cancelled",
  "confirmed",
  "pending_payment",
  "pending_review",
];

const isManager = () => currentUser.role === "owner" || currentUser.role === "admin";

/* ============ Small helpers ============ */
function btn(label, cls, onClick) {
  const b = el("button", `btn ${cls || ""}`.trim(), label);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

function confirmAction({ title, message, confirmLabel, danger = false }) {
  const dialog = $("#action-confirmation");
  const cancelButton = $("#action-confirmation-cancel");
  const confirmButton = $("#action-confirmation-accept");
  $("#action-confirmation-title").textContent = title;
  $("#action-confirmation-message").textContent = message;
  confirmButton.textContent = confirmLabel;
  confirmButton.classList.toggle("danger", danger);

  return new Promise(resolve => {
    dialog.returnValue = "";
    dialog.addEventListener("close", () => {
      resolve(dialog.returnValue === "confirm");
    }, { once: true });
    cancelButton.onclick = () => dialog.close("cancel");
    confirmButton.onclick = () => dialog.close("confirm");
    dialog.onclick = event => {
      if (event.target === dialog) dialog.close("cancel");
    };
    dialog.showModal();
    cancelButton.focus();
  });
}

function money(amount) {
  return `${CURRENCY}${Number(amount).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
}

function table(headers, rows) {
  const t = el("table", "data");
  const head = el("tr");
  headers.forEach(h => head.append(el("th", "", h)));
  const thead = el("thead");
  thead.append(head);
  t.append(thead);
  const body = el("tbody");
  rows.forEach(cells => {
    const tr = el("tr");
    cells.forEach(c => {
      const td = el("td");
      if (c instanceof Node) td.append(c); else td.textContent = c ?? "";
      tr.append(td);
    });
    body.append(tr);
  });
  t.append(body);
  const wrap = el("div", "tablewrap");
  wrap.append(t);
  return wrap;
}

/* Runs an API call, then reports success as a toast and failure either in the form or as a toast */
async function attempt(action, okMessage, errorBox) {
  if (errorBox) errorBox.textContent = "";
  try {
    await action();
    if (okMessage) toast(okMessage);
    return true;
  } catch (err) {
    if (errorBox) errorBox.textContent = err.message; else toast(err.message);
    return false;
  }
}

function pager(key, total, reload) {
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const box = el("div", "pager");
  const prev = btn("Previous", "", () => { paging[key]--; reload(); });
  const next = btn("Next", "", () => { paging[key]++; reload(); });
  prev.disabled = paging[key] <= 1;
  next.disabled = paging[key] >= pages;
  box.append(prev, el("span", "", `Page ${paging[key]} of ${pages} · ${total} total`), next);
  return box;
}

const canCancel = b => b.status === "confirmed" && !slotStarted(b.date, b.start);

function bookingStatus(b) {
  if (b.status === "cancelled" && b.payment?.status === "rejected") return "Payment rejected";
  if (b.payment?.status === "pending_payment") return "Awaiting downpayment";
  if (b.payment?.status === "pending_review") return "Payment under review";
  if (b.payment?.status === "expired") return "Payment hold expired";
  return b.status;
}

function bookingNotificationMessage(booking, audience) {
  const status = bookingStatus(booking);
  if (status === "Awaiting downpayment") {
    return audience === "owner"
      ? `${booking.customerName || "A customer"} has a booking request awaiting the downpayment.`
      : "Your booking request is awaiting the downpayment.";
  }
  if (status === "Payment hold expired") {
    return audience === "owner"
      ? `The payment hold for ${booking.customerName || "a customer"}'s booking has expired.`
      : "Your payment hold expired. Submit a new booking request to reserve these dates.";
  }
  if (status === "Payment under review") {
    return audience === "owner"
      ? `${booking.customerName || "A customer"} submitted a payment reference for review.`
      : "Your payment reference is being reviewed by the studio.";
  }
  if (status === "Payment rejected") {
    return audience === "owner"
      ? `The payment for ${booking.customerName || "a customer"}'s booking was rejected.`
      : "Your payment was rejected and the held dates were released.";
  }
  if (status === "confirmed") {
    return audience === "owner"
      ? `The booking for ${booking.customerName || "a customer"} is confirmed.`
      : "Your booking is confirmed.";
  }
  if (status === "cancelled") {
    return audience === "owner"
      ? `${booking.customerName || "A customer's"} booking was cancelled.`
      : "Your booking was cancelled.";
  }
  return `Booking status: ${status}.`;
}

function renderBookingNotifications(bookings, audience, announceChanges) {
  const root = $("#booking-notifications");
  bookingNotificationBookings = bookings;
  bookingNotificationAudience = audience;
  const grouped = new Map();
  bookings.forEach(booking => {
    const key = booking.payment?.id || booking.id;
    const group = grouped.get(key) || { booking, count: 0, dates: [] };
    group.count++;
    group.dates.push(booking.date);
    if (Date.parse(booking.createdAt) > Date.parse(group.booking.createdAt)) group.booking = booking;
    grouped.set(key, group);
  });

  const snapshot = new Map();
  bookings.forEach(booking => {
    snapshot.set(booking.id, `${booking.status}:${booking.payment?.status || ""}`);
  });
  if (announceChanges && bookingNotificationSnapshot) {
    const changed = [...snapshot].filter(([id, status]) => bookingNotificationSnapshot.get(id) !== status);
    if (changed.length) {
      toast(changed.length === 1 ? "A booking status has changed." : `${changed.length} booking statuses have changed.`);
    }
  }
  bookingNotificationSnapshot = snapshot;

  const notifications = [...grouped.values()]
    .sort((a, b) => Date.parse(b.booking.createdAt) - Date.parse(a.booking.createdAt))
    .slice(0, 10);
  root.replaceChildren();
  const toolbar = el("div", "notification-toolbar");
  const sortLabel = el("label", "", "Sort notifications");
  const sortControl = el("select", "notification-sort");
  sortControl.setAttribute("aria-label", "Sort booking notifications");
  sortControl.append(
    new Option("Newest first", "recent"),
    new Option("Status A–Z", "status-asc"),
    new Option("Status Z–A", "status-desc")
  );
  sortControl.value = bookingNotificationSort;
  sortControl.addEventListener("change", () => {
    bookingNotificationSort = sortControl.value;
    renderBookingNotifications(bookingNotificationBookings, bookingNotificationAudience, false);
  });
  sortLabel.append(sortControl);
  toolbar.append(sortLabel);
  root.append(toolbar);

  if (bookingNotificationSort !== "recent") {
    const direction = bookingNotificationSort === "status-asc" ? 1 : -1;
    notifications.sort((a, b) => {
      const byStatus = bookingStatus(a.booking).localeCompare(bookingStatus(b.booking), undefined, { sensitivity: "base" });
      return byStatus ? byStatus * direction : Date.parse(b.booking.createdAt) - Date.parse(a.booking.createdAt);
    });
  }

  $("#booking-notification-count").textContent = String(notifications.length);
  $("#booking-notification-count").setAttribute("aria-label", `${notifications.length} booking notifications`);
  if (!notifications.length) {
    root.append(el("p", "empty", "No booking updates yet."));
    return;
  }

  notifications.forEach(({ booking, count, dates }) => {
    const status = bookingStatus(booking);
    const className = status.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
    const card = el("article", `booking-notification status-${className}`);
    const detail = el("div");
    const location = `${booking.studioName} · ${booking.roomName}`;
    const title = count > 1
      ? `${count} booking dates · ${location}`
      : `${location} · ${fmtDate(booking.date)}`;
    detail.append(el("h3", "", title));
    detail.append(el("p", "", bookingNotificationMessage(booking, audience)));
    if (count > 1) {
      const sortedDates = [...new Set(dates)].sort();
      detail.append(el("small", "", sortedDates.map(fmtDate).join(", ")));
    }
    card.append(detail, el("span", "notification-status", status));
    root.append(card);
  });
}

async function refreshBookingNotifications() {
  if (notificationRefreshInFlight || document.visibilityState === "hidden") return;
  notificationRefreshInFlight = true;
  try {
    if (isManager()) {
      const data = await api.studioBookings({ page: 1, limit: 100 });
      renderBookingNotifications(data.bookings, "owner", true);
      await Promise.all([loadStudioBookings(), loadPendingPayments(), loadIncomeSummary()]);
    } else {
      myBookings = await api.myBookings();
      renderMyBookings();
      renderBookingNotifications(myBookings, "customer", true);
    }
  } finally {
    notificationRefreshInFlight = false;
  }
}

function cancelButton(b) {
  return btn("Cancel", "danger", async () => {
    const pending = b.payment && ["pending_payment", "pending_review", "expired"].includes(b.payment.status);
    const message = pending
      ? "Cancel the entire request and release all selected dates? Any refund for a payment already made is handled manually by the studio."
      : "Cancel this booking?";
    if (!confirm(message)) return;
    if (await attempt(() => api.cancel(b.id), pending ? "Booking request cancelled." : "Booking cancelled.")) {
      try {
        await reloadBookings();
      } catch (err) {
        toast(err.message);
      }
    }
  });
}

function bookingActions(b, seenGroups) {
  const pending = b.payment && ["pending_payment", "pending_review", "expired"].includes(b.payment.status);
  if (pending) {
    if (seenGroups.has(b.payment.id)) return "";
    seenGroups.add(b.payment.id);
    const actions = el("div", "booking-actions");
    if (b.payment.status === "pending_payment") {
      actions.append(btn("Pay deposit", "", async () => {
        let submitted;
        try {
          submitted = await showGcashPaymentDialog(b.payment);
        } catch (err) {
          toast(err.message);
          return;
        }
        if (!submitted) return;
        toast("Payment reference submitted. The studio will review it.");
        try {
          await reloadBookings();
        } catch (err) {
          toast(`Payment was submitted, but the dashboard could not refresh: ${err.message}`);
        }
      }));
    }
    actions.append(cancelButton(b));
    return actions;
  }
  return canCancel(b) ? cancelButton(b) : "";
}

function reloadBookings() {
  studioBookingsCache = null;
  const jobs = [loadMyBookings()];
  if (isManager()) jobs.push(loadStudioBookings(), loadPendingPayments(), loadIncomeSummary());
  return Promise.all(jobs);
}

/* ============ My bookings ============ */
async function loadMyBookings() {
  myBookings = await api.myBookings();
  $("#metric-my-bookings").textContent = myBookings.length;
  renderMyBookings();
  if (!isManager()) renderBookingNotifications(myBookings, "customer", false);
}

function renderMyBookings() {
  const box = $("#my-bookings");
  box.replaceChildren();
  if (!myBookings.length) {
    box.append(el("p", "empty", "You haven't booked anything yet."));
    return;
  }

  const statuses = [...new Set(myBookings.map(bookingStatus))].sort((a, b) => a.localeCompare(b));
  if (!statuses.includes(myBookingsStatusFilter)) myBookingsStatusFilter = "";
  const statusFilter = el("select", "booking-status-filter");
  statusFilter.setAttribute("aria-label", "Filter bookings by status");
  statusFilter.append(new Option("All statuses", ""));
  statuses.forEach(status => statusFilter.append(new Option(status, status)));
  statusFilter.value = myBookingsStatusFilter;
  statusFilter.addEventListener("change", () => {
    myBookingsStatusFilter = statusFilter.value;
    renderMyBookings();
  });
  const toolbar = el("div", "booking-toolbar");
  toolbar.append(statusFilter);
  box.append(toolbar);

  const filteredBookings = myBookingsStatusFilter
    ? myBookings.filter(booking => bookingStatus(booking) === myBookingsStatusFilter)
    : myBookings;
  if (!filteredBookings.length) {
    box.append(el("p", "empty", "No bookings with this status."));
    return;
  }

  const seenGroups = new Set();
  const summarizedGroups = new Set();
  box.append(table(
    ["Studio", "Room", "Date", "Time", "Total", "Request deposit / balance due", "Status", "Actions"],
    filteredBookings.map(b => {
      const status = bookingStatus(b);
      const showPaymentSummary = b.payment && !summarizedGroups.has(b.payment.id);
      if (showPaymentSummary) {
        summarizedGroups.add(b.payment.id);
      }
      return [
        b.studioName, b.roomName, fmtDate(b.date), `${fmtHour(b.start)}–${fmtHour(b.end)}`, money(b.total),
        showPaymentSummary ? `${money(b.payment.deposit)} / ${money(b.payment.remaining)}` : "",
        el("span", b.status === "cancelled" ? "cancelled" : b.payment?.status?.startsWith("pending") ? "payment-pending" : "", status),
        bookingActions(b, seenGroups),
      ];
    })
  ));
}

/* ============ Studios and rooms ============ */
async function loadStudios() {
  studios = await api.managedStudios();
  $("#metric-rooms").textContent = studios.reduce((count, studio) => count + (studio.rooms?.length || 0), 0);
  renderStudios();
  fillStudioSelects();
  if (studios[0]) editStudio(studios[0], false);
}

function renderStudios() {
  const root = $("#studio-list");
  root.replaceChildren();
  if (!studios.length) {
    root.append(el("p", "empty", "The studio profile is not available for this account."));
    return;
  }
  studios.forEach(s => {
    const card = el("article", "box");
    const head = el("div", "daybar");
    const title = el("div");
    title.append(el("h3", "", s.name), el("p", "sub", `${s.address}, ${s.city}${s.tags.length ? ` · ${s.tags.join(", ")}` : ""}`));
    const actions = el("div", "daynav");
    actions.append(btn("Edit profile", "", () => editStudio(s)));
    head.append(title, actions);
    card.append(head);

    if (s.rooms.length) {
      card.append(table(
        ["Room", "Description", "Rate", "Actions"],
        s.rooms.map(r => {
          const cell = el("span");
          cell.append(btn("Edit", "", () => editRoom(r)), btn("Remove", "danger", () => removeRoom(r)));
          return [r.name, r.desc, `${CURRENCY}${r.rate}/hr`, cell];
        })
      ));
    } else {
      card.append(el("p", "empty", "No rooms yet."));
    }
    root.append(card);
  });
}

function fillStudioSelects() {
  syncGigWhere();
}

function editStudio(s, scroll = true) {
  $("#studio-form-title").textContent = "Studio profile";
  $("#studio-id").value = s.id;
  $("#studio-version").value = s.version;
  $("#studio-name").value = s.name;
  $("#studio-city").value = s.city;
  $("#studio-address").value = s.address;
  $("#studio-blurb").value = s.blurb || "";
  $("#studio-tags").value = s.tags.join(", ");
  if (scroll) $("#studio-form").scrollIntoView();
}

function editRoom(r) {
  $("#room-form-title").textContent = `Edit ${r.name}`;
  $("#room-id").value = r.id;
  $("#room-name").value = r.name;
  $("#room-desc").value = r.desc || "";
  $("#room-rate").value = r.rate;
  $("#room-image").value = "";
  $("#room-form").scrollIntoView();
}

function resetRoomForm() {
  $("#room-form").reset();
  $("#room-id").value = "";
  $("#room-form-title").textContent = "Add a room";
  $("#room-error").textContent = "";
}

async function removeRoom(r) {
  if (!confirm(`Remove ${r.name}?`)) return;
  if (await attempt(() => api.deleteRoom(r.id), "Room removed.")) await loadStudios();
}

/* ============ Gigs ============ */
async function loadGigs() {
  const box = $("#gig-list");
  if (!studios.length) studios = await api.managedStudios();
  const list = await api.manageGigs();
  $("#metric-gigs").textContent = list.length;
  box.replaceChildren();
  if (!list.length) {
    box.append(el("p", "empty", "No gigs yet."));
    return;
  }
  box.append(table(
    ["Date", "Time", "Title", "Room", "Price", "Actions"],
    list.map(g => [
      fmtDate(g.date), `${fmtHour(g.start)}–${fmtHour(g.end)}`, g.title,
      studios[0]?.rooms.find(r => r.id === g.roomId)?.name || "Studio room", g.price ? `${CURRENCY}${g.price}` : "Free",
      btn("Delete", "danger", async () => {
        if (!confirm(`Delete "${g.title}"?`)) return;
        if (await attempt(() => api.deleteGig(g.id), "Gig deleted.")) loadGigs();
      }),
    ])
  ));
}

/* Studio gigs reserve a room for the event. */
function syncGigWhere() {
  const s = studios[0];
  $("#gig-room").replaceChildren(...(s ? s.rooms : []).map(r => new Option(r.name, r.id)));
}

/* ============ Studio bookings (owner, admin) ============ */
async function fetchAllStudioBookings() {
  const firstPage = await api.studioBookings({ page: 1, limit: 100 });
  const bookings = [...firstPage.bookings];
  const pageCount = Math.ceil(firstPage.total / firstPage.limit);
  for (let page = 2; page <= pageCount; page++) {
    const data = await api.studioBookings({ page, limit: firstPage.limit });
    bookings.push(...data.bookings);
  }
  return bookings;
}

async function loadIncomeSummary() {
  const bookings = await fetchAllStudioBookings();
  const confirmedBookings = bookings.filter(booking => booking.status === "confirmed");
  const bookingValue = confirmedBookings.reduce((sum, booking) => sum + Math.round(booking.total * 100), 0) / 100;
  const countedPayments = new Set();
  const gcashDepositCents = confirmedBookings.reduce((sum, booking) => {
    if (booking.payment?.status !== "confirmed" || countedPayments.has(booking.payment.id)) return sum;
    countedPayments.add(booking.payment.id);
    return sum + Math.round(booking.payment.deposit * 100);
  }, 0);
  const gcashDeposits = gcashDepositCents / 100;
  const root = $("#studio-income");
  root.replaceChildren(
    incomeMetricCard("Confirmed booking value", money(bookingValue), "Confirmed room reservations"),
    incomeMetricCard("Verified GCash deposits", money(gcashDeposits), "Approved payments, counted once per request")
  );
}

function incomeMetricCard(label, value, detail) {
  const card = el("article", "metric-card income-card");
  card.append(el("span", "", label), el("strong", "", value), el("small", "", detail));
  return card;
}

async function loadStudioBookings() {
  const box = $("#studio-bookings");
  let total;
  let bookings;
  if (studioBookingsStatusFilter) {
    if (!studioBookingsCache) studioBookingsCache = await fetchAllStudioBookings();
    const filtered = studioBookingsCache.filter(b => bookingStatus(b) === studioBookingsStatusFilter);
    total = filtered.length;
    const start = (paging.bookings - 1) * PAGE_SIZE;
    bookings = filtered.slice(start, start + PAGE_SIZE);
    $("#metric-studio-bookings").textContent = studioBookingsCache.length;
  } else {
    const data = await api.studioBookings({ page: paging.bookings, limit: PAGE_SIZE });
    total = data.total;
    bookings = data.bookings;
    $("#metric-studio-bookings").textContent = data.total;
  }
  box.replaceChildren();

  const statusFilter = el("select", "booking-status-filter");
  statusFilter.setAttribute("aria-label", "Filter studio bookings by status");
  statusFilter.append(new Option("All statuses", ""));
  STUDIO_BOOKING_STATUSES.forEach(status => statusFilter.append(new Option(status, status)));
  statusFilter.value = studioBookingsStatusFilter;
  statusFilter.addEventListener("change", () => {
    studioBookingsStatusFilter = statusFilter.value;
    paging.bookings = 1;
    if (!studioBookingsStatusFilter) studioBookingsCache = null;
    load(loadStudioBookings);
  });
  const toolbar = el("div", "booking-toolbar");
  toolbar.append(statusFilter);
  box.append(toolbar);

  if (!total) {
    box.append(el("p", "empty", studioBookingsStatusFilter ? "No bookings with this status." : "No bookings at the studio yet."));
    return;
  }
  const seenGroups = new Set();
  box.append(
    table(
      ["Date", "Time", "Studio / room", "Customer", "Total", "Status", "Actions"],
      bookings.map(b => {
        const status = bookingStatus(b);
        const pending = b.payment && ["pending_payment", "pending_review", "expired"].includes(b.payment.status);
        let actions = "";
        if (pending && !seenGroups.has(b.payment.id)) {
          seenGroups.add(b.payment.id);
          actions = cancelButton(b);
        } else if (!pending && canCancel(b)) {
          actions = cancelButton(b);
        }
        return [
          fmtDate(b.date), `${fmtHour(b.start)}–${fmtHour(b.end)}`, `${b.studioName} / ${b.roomName}`,
          `${b.customerName || "Deleted user"}${b.customerEmail ? ` (${b.customerEmail})` : ""}`,
          money(b.total),
          el("span", b.status === "cancelled" ? "cancelled" : b.payment?.status?.startsWith("pending") ? "payment-pending" : "", status),
          actions,
        ];
      })
    ),
    pager("bookings", total, loadStudioBookings)
  );
}

async function loadBookingNotifications() {
  const data = await api.studioBookings({ page: 1, limit: 100 });
  renderBookingNotifications(data.bookings, "owner", false);
}

/* ============ GCash payment review (owner, admin) ============ */
async function loadPendingPayments() {
  const box = $("#payment-review");
  const payments = await api.pendingBookingPayments();
  box.replaceChildren();
  if (!payments.length) {
    box.append(el("p", "empty", "No GCash payments are waiting for review."));
    return;
  }
  box.append(table(
    ["Customer", "Requested dates", "Total", "Deposit", "GCash reference", "Actions"],
    payments.map(payment => {
      const requestedDates = payment.bookings
        .map(booking => `${fmtDate(booking.date)} · ${fmtHour(booking.start)}–${fmtHour(booking.end)} · ${booking.roomName}`)
        .join("; ");
      const actions = el("div", "booking-actions");
      actions.append(
        btn("Verify payment", "", async () => {
          if (!await confirmAction({
            title: "Verify this payment?",
            message: "Confirm that you verified the GCash transfer. This will approve the payment and confirm all dates in this request.",
            confirmLabel: "Verify payment",
          })) return;
          if (await attempt(() => api.reviewBookingPayment(payment.id, true), "Payment verified and booking confirmed.")) {
            try {
              await reloadBookings();
            } catch (err) {
              toast(err.message);
            }
          }
        }),
        btn("Reject", "danger", async () => {
          if (!await confirmAction({
            title: "Reject this payment?",
            message: "Reject the submitted GCash reference and release all held dates? Any refund must be handled manually by the studio.",
            confirmLabel: "Reject payment",
            danger: true,
          })) return;
          if (await attempt(() => api.reviewBookingPayment(payment.id, false), "Payment rejected; held dates released.")) {
            try {
              await reloadBookings();
            } catch (err) {
              toast(err.message);
            }
          }
        })
      );
      return [
        `${payment.customerName}${payment.customerEmail ? ` (${payment.customerEmail})` : ""}`,
        requestedDates,
        money(payment.total),
        money(payment.deposit),
        payment.reference,
        actions,
      ];
    })
  ));
}

/* ============ Users (admin) ============ */
async function loadRegisteredAccounts() {
  const box = $("#registered-account-list");
  const data = await api.registeredAccounts({ page: paging.accounts, limit: PAGE_SIZE });
  box.replaceChildren();
  box.append(
    table(
      ["Name", "Email", "Role", "Registered"],
      data.accounts.map(account => [
        account.name,
        account.email,
        account.role,
        new Date(account.createdAt).toLocaleDateString(),
      ])
    ),
    pager("accounts", data.total, loadRegisteredAccounts)
  );
}

async function loadUsers() {
  const box = $("#user-list");
  const data = await api.users({ page: paging.users, limit: PAGE_SIZE });
  box.replaceChildren();
  box.append(
    table(
      ["Name", "Email", "Role", "Joined", "Actions"],
      data.users.map(u => {
        const self = u.id === currentUser.id;
        const select = el("select");
        ["customer", "owner", "admin"].forEach(r => select.append(new Option(r, r)));
        select.value = u.role;
        select.disabled = self;
        select.setAttribute("aria-label", `Role for ${u.name}`);
        select.addEventListener("change", async () => {
          const ok = await attempt(() => api.setRole(u.id, select.value), "Role updated.");
          if (!ok) loadUsers();
        });
        return [
          u.name, u.email, select, new Date(u.createdAt).toLocaleDateString(),
          self ? "" : btn("Delete", "danger", async () => {
            if (!confirm(`Delete ${u.name}? Their upcoming bookings will be cancelled.`)) return;
            if (await attempt(() => api.deleteUser(u.id), "User deleted.")) loadUsers();
          }),
        ];
      })
    ),
    pager("users", data.total, loadUsers)
  );
}

/* ============ Forms ============ */
function wireForms() {
  $("#studio-form").addEventListener("submit", async e => {
    e.preventDefault();
    const id = $("#studio-id").value;
    if (!id) { $("#studio-error").textContent = "The studio profile is unavailable."; return; }
    const body = {
      name: $("#studio-name").value, city: $("#studio-city").value, address: $("#studio-address").value,
      blurb: $("#studio-blurb").value, tags: $("#studio-tags").value,
    };
    body.version = Number($("#studio-version").value);
    const ok = await attempt(() => api.updateStudio(id, body), "Studio profile updated.", $("#studio-error"));
    if (ok) {
      await Promise.all([loadStudios(), loadGigs()]);
    }
  });

  $("#room-form").addEventListener("submit", async e => {
    e.preventDefault();
    const id = $("#room-id").value;
    const body = {
      name: $("#room-name").value,
      desc: $("#room-desc").value,
      rate: $("#room-rate").value,
      image: $("#room-image").files[0] || null,
    };
    const studioId = studios[0]?.id;
    if (!id && !studioId) { $("#room-error").textContent = "Add a studio first."; return; }
    const ok = await attempt(() => (id ? api.updateRoom(id, body) : api.createRoom(studioId, body)), id ? "Room updated." : "Room added.", $("#room-error"));
    if (ok) {
      resetRoomForm();
      await loadStudios();
    }
  });
  $("#room-clear").addEventListener("click", resetRoomForm);

  $("#gig-form").addEventListener("submit", async e => {
    e.preventDefault();
    const studioId = studios[0]?.id;
    if (!studioId) { $("#gig-error").textContent = "The studio profile is unavailable."; return; }
    const start = Number($("#gig-start").value);
    const end = Number($("#gig-end").value);
    if (end <= start) {
      $("#gig-error").textContent = "The end time must be later than the start time.";
      return;
    }
    const body = {
      title: $("#gig-title").value, act: $("#gig-act").value, genre: $("#gig-genre").value, price: $("#gig-price").value,
      date: $("#gig-date").value, start, end,
      studioId,
      roomId: $("#gig-room").value,
    };
    if (!body.roomId) { $("#gig-error").textContent = "Add a room to the studio first."; return; }
    const ok = await attempt(() => api.createGig(body), "Gig added.", $("#gig-error"));
    if (ok) {
      $("#gig-form").reset();
      syncGigWhere();
      await Promise.all([loadGigs(), loadStudioBookings()]);
    }
  });
}

function fillHourSelects() {
  const start = $("#gig-start");
  const end = $("#gig-end");
  hours.forEach(h => start.append(new Option(fmtHour(h), h)));
  [...hours.slice(1), hours[hours.length - 1] + 1].forEach(h => end.append(new Option(fmtHour(h), h)));
  start.value = hours.includes(19) ? 19 : hours[0];
  end.value = hours.includes(21) ? 22 : hours[hours.length - 1] + 1;
  $("#gig-date").min = toISO(new Date());
}

/* ============ Start ============ */
async function load(job) {
  try { await job(); } catch (err) { toast(err.message); }
}

async function init() {
  $("#change-password-form").addEventListener("submit", async e => {
    e.preventDefault();
    const form = e.target;
    const button = form.querySelector("button[type=submit]");
    const errorBox = $("#password-error");
    const statusBox = $("#password-status");
    errorBox.textContent = "";
    statusBox.textContent = "";
    button.disabled = true;
    try {
      const newPassword = $("#new-password").value;
      if (newPassword !== $("#new-password-confirm").value) throw new Error("Passwords do not match.");
      await api.changePassword($("#current-password").value, newPassword);
      form.reset();
      statusBox.textContent = "Your password has been changed.";
    } catch (err) {
      errorBox.textContent = err.message;
    } finally {
      button.disabled = false;
    }
  });
  try {
    await initApp();
  } catch (err) {
    $("#page-sub").textContent = `Couldn't load your account: ${err.message}`;
    return;
  }
  if (!currentUser) {
    location.href = "login.html?next=dashboard.html";
    return;
  }
  $("#sec-account").hidden = false;
  $("#sec-notifications").hidden = false;
  $("#page-sub").textContent = `Signed in as ${currentUser.name} (${currentUser.role}).`;
  $("#account-name").textContent = currentUser.name;
  $("#account-role").textContent = `${currentUser.role} account`;
  $("#account-avatar").textContent = currentUser.name.trim().charAt(0).toUpperCase() || "S";
  $("#sec-bookings").hidden = false;
  const jobs = [load(loadMyBookings)];

  if (isManager()) {
    document.querySelectorAll("[data-manager]").forEach(node => { node.hidden = false; });
    ["#sec-studios", "#sec-gigs", "#sec-studio-bookings", "#sec-payment-review"].forEach(s => { $(s).hidden = false; });
    fillHourSelects();
    wireForms();
    jobs.push(load(loadStudios), load(loadGigs), load(loadStudioBookings), load(loadPendingPayments), load(loadBookingNotifications), load(loadIncomeSummary));
  }
  if (currentUser.role === "owner") {
    document.querySelectorAll("[data-owner]").forEach(node => { node.hidden = false; });
    $("#sec-accounts").hidden = false;
    jobs.push(load(loadRegisteredAccounts));
  }
  if (currentUser.role === "admin") {
    document.querySelectorAll("[data-admin]").forEach(node => { node.hidden = false; });
    $("#sec-users").hidden = false;
    jobs.push(load(loadUsers));
  }

  document.querySelectorAll(".dashboard-nav a").forEach(link => {
    link.addEventListener("click", () => {
      document.querySelectorAll(".dashboard-nav a").forEach(item => item.classList.remove("active"));
      link.classList.add("active");
    });
  });

  await Promise.all(jobs);
  window.setInterval(() => load(refreshBookingNotifications), 60000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") load(refreshBookingNotifications);
  });
}

init();
