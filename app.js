// ساعتي - واجهة متصلة بالباك إند (Real API Client)
const OPEN_HOUR = 16;
const CLOSE_HOUR = 24;
const PRICE = 200;
const DEPOSIT_AMOUNT = 100;
const TOKEN_KEY = "saaty_auth_token";

let appState = {
  needsSetup: false,
  settings: { allowSelfSignup: true, autoBlockOnCancels: true },
  currentUser: null, // null | { role: "admin", name, phone } | { role: "user", id, name, phone, cancelCount, blocked }
  payDestinations: { wallet: "-", instapay: "-" },
  adminOverview: { bookings: [], users: [], settings: { allowSelfSignup: true, autoBlockOnCancels: true } }
};

let pendingSlot = null;
let selectedMethod = "card";
let adminFilter = "all";
let confirmCallback = null;
let resetTargetUserId = null;

// ---------- الاتصال بالباك إند ----------
function getToken() {
  try {
    return localStorage.getItem(TOKEN_KEY) || "";
  } catch {
    return "";
  }
}

function setToken(token) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // ignore
  }
}

async function apiFetch(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  const token = getToken();
  if (token) headers["Authorization"] = `Bearer ${token}`;
  if (options.body && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json; charset=utf-8";
  }

  let res;
  try {
    res = await fetch(url, { ...options, headers });
  } catch {
    throw new Error("تعذر الاتصال بالسيرفر. تأكد من تشغيل start-server.bat وفتح http://localhost:8000");
  }

  let data = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }

  if (!res.ok) {
    if (res.status === 401 && appState.currentUser) {
      setToken("");
      appState.currentUser = null;
      renderApp();
    }
    throw new Error(data.error || "حدث خطأ غير متوقع.");
  }
  return data;
}

// ---------- أدوات التاريخ والتنسيق ----------
function todayDateInt(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
}

function dateIntToInput(dateInt) {
  const y = Math.floor(dateInt / 10000);
  const m = String(Math.floor((dateInt / 100) % 100)).padStart(2, "0");
  const d = String(dateInt % 100).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(month, year) {
  if ([1, 3, 5, 7, 8, 10, 12].includes(month)) return 31;
  if ([4, 6, 9, 11].includes(month)) return 30;
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return 0;
}

function inputToDateInt(str) {
  if (!str) return -1;
  const parts = str.split("-");
  if (parts.length !== 3) return -1;
  const y = Number(parts[0]);
  const m = Number(parts[1]);
  const d = Number(parts[2]);
  if (y < 2026 || y > 2030 || m < 1 || m > 12 || d < 1 || d > daysInMonth(m, y)) return -1;
  return y * 10000 + m * 100 + d;
}

function formatDate(dateInt) {
  const y = Math.floor(dateInt / 10000);
  const m = String(Math.floor((dateInt / 100) % 100)).padStart(2, "0");
  const d = String(dateInt % 100).padStart(2, "0");
  return `${d}/${m}/${y}`;
}

function formatHour(h) {
  const next = (h + 1) % 24;
  return `${String(h).padStart(2, "0")}:00 - ${String(next).padStart(2, "0")}:00`;
}

const el = (id) => document.getElementById(id);

let toastTimer = null;
function showToast(msg, type = "success") {
  const t = el("toast");
  t.textContent = msg;
  t.className = `toast ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add("hidden"), 4000);
}

function showInlineAlert(id, msg, isSuccess = false) {
  const box = el(id);
  box.textContent = msg;
  box.className = isSuccess ? "inline-alert success" : "inline-alert";
}

function hideInlineAlert(id) {
  el(id).classList.add("hidden");
}

function methodLabel(m) {
  if (m === "card") return "بطاقة بنكية";
  if (m === "wallet") return "فودافون كاش";
  if (m === "instapay") return "إنستاباي";
  return m;
}

function statusBadgeHtml(status) {
  if (status === "paid") return `<span class="badge badge-paid">مدفوع بالكامل</span>`;
  if (status === "deposit") return `<span class="badge badge-deposit">عربون مدفوع</span>`;
  return `<span class="badge badge-pending">بانتظار التأكيد</span>`;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ---------- التهيئة والمصادقة ----------
async function refreshBootstrap() {
  try {
    const data = await apiFetch("/api/bootstrap");
    appState.needsSetup = data.needsSetup;
    appState.settings = data.settings;
    appState.currentUser = data.currentUser;
    renderApp();
  } catch (err) {
    el("authScreen").classList.remove("hidden");
    showInlineAlert("authAlert", err.message);
  }
}

async function handleAdminSetup(e) {
  e.preventDefault();
  hideInlineAlert("setupAlert");

  const name = el("setupAdminName").value.trim();
  const phone = el("setupAdminPhone").value.trim();
  const pass = el("setupAdminPass").value;
  const pass2 = el("setupAdminPass2").value;

  if (pass !== pass2) {
    showInlineAlert("setupAlert", "كلمتا المرور غير متطابقتين.");
    return;
  }

  try {
    const res = await apiFetch("/api/setup", {
      method: "POST",
      body: JSON.stringify({ name, phone, pass })
    });
    setToken(res.token);
    appState.needsSetup = false;
    appState.currentUser = res.user;
    el("setupForm").reset();
    renderApp();
    showToast("تم إنشاء حساب الإدارة بنجاح وتفعيل نظام ساعتي.");
  } catch (err) {
    showInlineAlert("setupAlert", err.message);
  }
}

function switchAuthTab(tab) {
  hideInlineAlert("authAlert");
  const isLogin = tab === "login";
  el("tabLogin").classList.toggle("active", isLogin);
  el("tabSignup").classList.toggle("active", !isLogin);
  el("loginForm").classList.toggle("hidden", !isLogin);
  el("signupForm").classList.toggle("hidden", isLogin);
}

async function handleLogin(e) {
  e.preventDefault();
  hideInlineAlert("authAlert");

  const name = el("loginName").value.trim();
  const pass = el("loginPass").value;

  try {
    const res = await apiFetch("/api/login", {
      method: "POST",
      body: JSON.stringify({ name, pass })
    });
    setToken(res.token);
    appState.currentUser = res.user;
    el("loginForm").reset();
    renderApp();
    showToast(res.user.role === "admin" ? "مرحباً بك في لوحة إدارة الملعب." : `أهلاً بك يا ${res.user.name}`);
  } catch (err) {
    showInlineAlert("authAlert", err.message);
  }
}

async function handleSelfSignup(e) {
  e.preventDefault();
  hideInlineAlert("authAlert");

  const name = el("signupName").value.trim();
  const phone = el("signupPhone").value.trim();
  const pass = el("signupPass").value;
  const pass2 = el("signupPass2").value;

  if (pass !== pass2) {
    showInlineAlert("authAlert", "كلمتا المرور غير متطابقتين.");
    return;
  }

  try {
    await apiFetch("/api/signup", {
      method: "POST",
      body: JSON.stringify({ name, phone, pass })
    });
    el("signupForm").reset();
    switchAuthTab("login");
    el("loginName").value = name;
    showInlineAlert("authAlert", "تم إنشاء الحساب بنجاح! سجل دخولك الآن.", true);
  } catch (err) {
    showInlineAlert("authAlert", err.message);
  }
}

// ---------- شبكة جدول الساعات ----------
function renderSlotsInto(container, dateInt, slots, mode) {
  container.innerHTML = "";
  let freeCount = 0;

  slots.forEach((slot) => {
    const card = document.createElement("div");
    if (slot.state === "free") {
      freeCount++;
      card.className = `slot-card available ${mode === "user" ? "clickable" : ""}`;
      card.innerHTML = `
        <div class="slot-top">
          <span class="slot-hour">${formatHour(slot.hour)}</span>
          <span class="badge badge-free">متاحة</span>
        </div>
        <div class="slot-meta">سعر الساعة: ${PRICE} جنيه</div>
        ${mode === "user" ? `<div class="slot-action-text">احجز وادفع الآن ←</div>` : ""}
      `;
      if (mode === "user") {
        card.addEventListener("click", () => openBookingModal(dateInt, slot.hour));
      }
    } else if (slot.state === "mine") {
      card.className = "slot-card mine";
      const metaText =
        slot.remainingAmount > 0
          ? `حجزك · مدفوع ${slot.paidAmount} ج (متبقي ${slot.remainingAmount} ج)`
          : `حجزك · مدفوع بالكامل (${slot.paidAmount} ج)`;
      card.innerHTML = `
        <div class="slot-top">
          <span class="slot-hour">${formatHour(slot.hour)}</span>
          ${statusBadgeHtml(slot.status)}
        </div>
        <div class="slot-meta">${metaText}</div>
      `;
    } else {
      const isPending = slot.status === "pending";
      card.className = `slot-card ${isPending ? "pending-slot" : "booked"}`;
      let badgeHtml = `<span class="badge badge-booked">محجوزة</span>`;
      let metaText = isPending ? "محجوزة مؤقتاً (بانتظار تأكيد السداد)" : "غير متاحة للحجز";

      if (mode === "admin") {
        badgeHtml = statusBadgeHtml(slot.status);
        metaText = `${escapeHtml(slot.userName)} (${escapeHtml(slot.userPhone)}) — ${methodLabel(slot.method)}`;
      }

      card.innerHTML = `
        <div class="slot-top">
          <span class="slot-hour">${formatHour(slot.hour)}</span>
          ${badgeHtml}
        </div>
        <div class="slot-meta">${metaText}</div>
      `;
    }
    container.appendChild(card);
  });

  return freeCount;
}

// ---------- واجهة اللاعب ----------
async function renderUserSchedule() {
  const dateInt = inputToDateInt(el("userDateInput").value);
  if (dateInt === -1) {
    showToast("يرجى اختيار تاريخ صحيح.", "error");
    return;
  }
  try {
    const data = await apiFetch(`/api/schedule?date=${dateInt}`);
    if (data.payDestinations) appState.payDestinations = data.payDestinations;
    const freeCount = renderSlotsInto(el("userScheduleGrid"), dateInt, data.slots, "user");
    const bookedCount = CLOSE_HOUR - OPEN_HOUR - freeCount;
    el("userScheduleSummary").textContent =
      `يوم ${formatDate(dateInt)} — المتاح: ${freeCount} ساعات | المحجوز: ${bookedCount} ساعات`;
  } catch (err) {
    showToast(err.message, "error");
  }
}

function getSelectedPayPlan() {
  const checked = document.querySelector('input[name="payPlan"]:checked');
  return checked ? checked.value : "full";
}

function updateCheckoutButton() {
  const amount = getSelectedPayPlan() === "full" ? PRICE : DEPOSIT_AMOUNT;
  el("btnConfirmBooking").textContent =
    selectedMethod === "card"
      ? `دفع ${amount} جنيه وتأكيد الحجز`
      : `إرسال بيانات التحويل (${amount} جنيه)`;
}

function setPaymentMethod(method) {
  selectedMethod = method;
  document.querySelectorAll(".method-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.method === method);
  });
  const isCard = method === "card";
  el("payFieldsCard").classList.toggle("hidden", !isCard);
  el("payFieldsTransfer").classList.toggle("hidden", isCard);

  if (method === "wallet") {
    el("transferDestinationLabel").textContent = "رقم فودافون كاش الخاص بالملعب:";
    el("transferDestinationValue").textContent = appState.payDestinations.wallet || "-";
  } else if (method === "instapay") {
    el("transferDestinationLabel").textContent = "حساب إنستاباي الخاص بالملعب:";
    el("transferDestinationValue").textContent = appState.payDestinations.instapay || "-";
  }
  updateCheckoutButton();
}

function openBookingModal(dateInt, hour) {
  pendingSlot = { dateInt, hour };
  el("paymentForm").reset();
  hideInlineAlert("paymentError");
  setPaymentMethod("card");

  el("bookingModalSummary").innerHTML = `
    <div class="receipt-row"><span>اسم اللاعب</span><strong>${escapeHtml(appState.currentUser.name)}</strong></div>
    <div class="receipt-row"><span>التاريخ</span><strong>${formatDate(dateInt)}</strong></div>
    <div class="receipt-row"><span>الميعاد</span><strong dir="ltr">${formatHour(hour)}</strong></div>
    <div class="receipt-row"><span>سعر الساعة</span><strong>${PRICE} جنيه</strong></div>
  `;
  el("bookingModal").classList.remove("hidden");
}

async function handlePaymentSubmit(e) {
  e.preventDefault();
  if (!pendingSlot) return;

  hideInlineAlert("paymentError");
  const payload = {
    date: pendingSlot.dateInt,
    hour: pendingSlot.hour,
    payPlan: getSelectedPayPlan(),
    method: selectedMethod,
    cardNumber: el("cardNumber").value,
    cardExpiry: el("cardExpiry").value.trim(),
    cardCvv: el("cardCvv").value.trim(),
    transferSender: el("transferSender").value.trim(),
    transferRef: el("transferRef").value.trim()
  };

  try {
    const res = await apiFetch("/api/bookings", {
      method: "POST",
      body: JSON.stringify(payload)
    });
    el("bookingModal").classList.add("hidden");
    const b = res.booking;
    pendingSlot = null;

    if (b.status === "pending") {
      showToast(`تم تسجيل الحجز (${formatDate(b.date)} | ${formatHour(b.hour)}) بانتظار تأكيد الإدارة للتحويل.`);
    } else {
      showToast(`تم دفع ${b.paidAmount} جنيه وتأكيد حجزك بنجاح!`);
    }
    await renderUserSchedule();
    await renderMyBookings();
  } catch (err) {
    showInlineAlert("paymentError", err.message);
  }
}

async function renderMyBookings() {
  try {
    const data = await apiFetch("/api/my-bookings");
    if (data.user) {
      appState.currentUser = { ...appState.currentUser, ...data.user };
      renderUserProfile();
    }
    const mine = data.bookings || [];

    const totalPaid = mine.reduce((sum, b) => sum + (b.status === "pending" ? 0 : b.paidAmount), 0);
    const totalRem = mine.reduce((sum, b) => sum + b.remainingAmount, 0);

    el("userStatCount").textContent = mine.length;
    el("userStatPaid").textContent = `${totalPaid} جنيه`;
    el("userStatRemaining").textContent = `${totalRem} جنيه`;

    if (mine.length === 0) {
      el("myBookingsList").innerHTML = `<div class="empty-state">لا توجد حجوزات مسجلة باسمك حالياً.</div>`;
      return;
    }

    const rows = mine
      .map(
        (b, i) => `
        <tr>
          <td>${i + 1}</td>
          <td>${formatDate(b.date)}</td>
          <td dir="ltr">${formatHour(b.hour)}</td>
          <td>${methodLabel(b.method)} <span class="muted">(${escapeHtml(b.ref)})</span></td>
          <td>${b.paidAmount} ج</td>
          <td>${b.remainingAmount} ج</td>
          <td>${statusBadgeHtml(b.status)}</td>
          <td>
            <button class="btn btn-sm btn-danger-outline" type="button" onclick="askCancelUserBooking(${b.date}, ${b.hour})">
              إلغاء الحجز
            </button>
          </td>
        </tr>`
      )
      .join("");

    el("myBookingsList").innerHTML = `
      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>التاريخ</th>
            <th>الساعة</th>
            <th>وسيلة الدفع</th>
            <th>المدفوع</th>
            <th>المتبقي بالملعب</th>
            <th>الحالة</th>
            <th>إجراء</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    `;
  } catch (err) {
    showToast(err.message, "error");
  }
}

function openConfirmModal(title, message, onConfirm) {
  el("confirmTitle").textContent = title;
  el("confirmMessage").textContent = message;
  confirmCallback = onConfirm;
  el("confirmModal").classList.remove("hidden");
}

window.askCancelUserBooking = function (dateInt, hour) {
  const cancels = appState.currentUser.cancelCount || 0;
  const msg =
    `هل أنت متأكد من إلغاء حجز ${formatDate(dateInt)} (${formatHour(hour)})؟ ` +
    `عدد مرات الإلغاء المسجلة عليك حتى الآن: ${cancels}. تكرار الإلغاء قد يؤدي لحظر الحساب.`;

  openConfirmModal("إلغاء الحجز", msg, async () => {
    try {
      const res = await apiFetch("/api/bookings/cancel", {
        method: "POST",
        body: JSON.stringify({ date: dateInt, hour })
      });
      if (res.autoBlocked) {
        setToken("");
        appState.currentUser = null;
        renderApp();
        showInlineAlert("authAlert", "تم إلغاء الحجز، وتم حظر حسابك تلقائياً لتكرار الإلغاء 3 مرات.");
        return;
      }
      showToast("تم إلغاء الحجز وإتاحة الساعة.");
      await renderMyBookings();
      await renderUserSchedule();
    } catch (err) {
      showToast(err.message, "error");
    }
  });
};

function renderUserProfile() {
  const u = appState.currentUser;
  if (!u || u.role !== "user") return;
  el("userProfileInfo").innerHTML = `
    <div class="profile-row"><span>اسم المستخدم</span><strong>${escapeHtml(u.name)}</strong></div>
    <div class="profile-row"><span>رقم الموبايل</span><strong dir="ltr">${escapeHtml(u.phone)}</strong></div>
    <div class="profile-row"><span>مرات إلغاء الحجز</span><strong>${u.cancelCount || 0}</strong></div>
    <div class="profile-row"><span>حالة الحساب</span><strong class="${u.blocked ? "text-amber" : "text-emerald"}">${u.blocked ? "محظور" : "نشط"}</strong></div>
  `;
}

async function handleChangePassword(e) {
  e.preventDefault();
  const oldPass = el("oldPassInput").value;
  const newPass = el("newPassInput").value;
  const confPass = el("confirmNewPassInput").value;

  if (newPass !== confPass) {
    showToast("كلمتا المرور غير متطابقتين.", "error");
    return;
  }

  try {
    await apiFetch("/api/account/password", {
      method: "POST",
      body: JSON.stringify({ oldPass, newPass })
    });
    el("changePassForm").reset();
    showToast("تم تحديث كلمة المرور بنجاح.");
  } catch (err) {
    showToast(err.message, "error");
  }
}

// ---------- لوحة صاحب الملعب (Admin) ----------
async function renderAdminDashboard() {
  try {
    const data = await apiFetch("/api/admin/overview");
    appState.adminOverview = data;
    appState.settings = data.settings;

    const bookings = data.bookings || [];
    const users = data.users || [];

    const collected = bookings.reduce((s, b) => s + (b.status === "pending" ? 0 : b.paidAmount), 0);
    const remaining = bookings.reduce((s, b) => s + b.remainingAmount, 0);
    const pendingCount = bookings.filter((b) => b.status === "pending").length;
    const blockedCount = users.filter((u) => u.blocked).length;

    el("adminKpis").innerHTML = `
      <div class="kpi-card">
        <div class="kpi-label">المحصّل فعلياً (مضمون)</div>
        <div class="kpi-value text-emerald">${collected} ج</div>
        <div class="kpi-sub">مدفوع ومؤكد</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">متبقي عند الحضور</div>
        <div class="kpi-value text-amber">${remaining} ج</div>
        <div class="kpi-sub">باقي حجوزات العربون</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">تحويلات بانتظار التأكيد</div>
        <div class="kpi-value">${pendingCount}</div>
        <div class="kpi-sub">تحتاج مراجعة التحويل</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">العملاء / المحظورين</div>
        <div class="kpi-value">${users.length} <span class="muted" style="font-size:0.9rem">/ ${blockedCount} محظور</span></div>
        <div class="kpi-sub">إجمالي الحجوزات: ${bookings.length}</div>
      </div>
    `;

    renderAdminBookingsTable();
    await renderAdminDayReport();
    renderAdminUsersTable();
    renderAdminSettings();
  } catch (err) {
    showToast(err.message, "error");
  }
}

function renderAdminBookingsTable() {
  const q = el("adminSearchInput").value.trim().toLowerCase();
  const list = (appState.adminOverview.bookings || []).filter((b) => {
    if (adminFilter !== "all" && b.status !== adminFilter) return false;
    if (!q) return true;
    return (
      b.userName.toLowerCase().includes(q) ||
      b.userPhone.includes(q) ||
      b.ref.toLowerCase().includes(q) ||
      formatDate(b.date).includes(q)
    );
  });

  if (list.length === 0) {
    el("adminBookingsTable").innerHTML = `<div class="empty-state">لا توجد حجوزات مطابقة.</div>`;
    return;
  }

  const rows = list
    .map((b, i) => {
      const canConfirm = b.status === "pending" || b.status === "deposit";
      const confirmBtnLabel = b.status === "pending" ? "تأكيد استلام التحويل" : "تحصيل المتبقي";

      return `
        <tr>
          <td>${i + 1}</td>
          <td>${formatDate(b.date)}</td>
          <td dir="ltr">${formatHour(b.hour)}</td>
          <td><strong>${escapeHtml(b.userName)}</strong><br/><span class="muted" dir="ltr">${escapeHtml(b.userPhone)}</span></td>
          <td>${methodLabel(b.method)}<br/><span class="muted" dir="ltr">${escapeHtml(b.ref)}</span></td>
          <td><strong>${b.paidAmount} ج</strong></td>
          <td>${b.remainingAmount > 0 ? `<span class="text-amber">${b.remainingAmount} ج</span>` : "0 ج"}</td>
          <td>${statusBadgeHtml(b.status)}</td>
          <td>
            <div class="actions-cell">
              ${
                canConfirm
                  ? `<button class="btn btn-sm btn-verify" type="button" onclick="adminMarkPaid(${b.date}, ${b.hour})">${confirmBtnLabel}</button>`
                  : ""
              }
              <button class="btn btn-sm btn-danger-outline" type="button" onclick="askAdminCancel(${b.date}, ${b.hour}, '${escapeHtml(b.userName)}')">
                تحرير الساعة
              </button>
            </div>
          </td>
        </tr>`;
    })
    .join("");

  el("adminBookingsTable").innerHTML = `
    <table>
      <thead>
        <tr>
          <th>#</th>
          <th>التاريخ</th>
          <th>الساعة</th>
          <th>العميل</th>
          <th>الوسيلة والمرجع</th>
          <th>المدفوع</th>
          <th>المتبقي</th>
          <th>الحالة</th>
          <th>إدارة</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  `;
}

window.adminMarkPaid = async function (dateInt, hour) {
  try {
    await apiFetch("/api/admin/bookings/confirm", {
      method: "POST",
      body: JSON.stringify({ date: dateInt, hour })
    });
    showToast("تم تحديث حالة الدفع بنجاح.");
    await renderAdminDashboard();
  } catch (err) {
    showToast(err.message, "error");
  }
};

window.askAdminCancel = function (dateInt, hour, userName) {
  openConfirmModal(
    "إلغاء الحجز وتحرير الساعة",
    `هل تريد إلغاء حجز ${userName} يوم ${formatDate(dateInt)} (${formatHour(hour)}) وإتاحة الساعة فوراً للآخرين؟`,
    async () => {
      try {
        await apiFetch("/api/admin/bookings/cancel", {
          method: "POST",
          body: JSON.stringify({ date: dateInt, hour })
        });
        showToast("تم إلغاء الحجز وتحرير الساعة.");
        await renderAdminDashboard();
      } catch (err) {
        showToast(err.message, "error");
      }
    }
  );
};

async function renderAdminDayReport() {
  const dateInt = inputToDateInt(el("adminDateInput").value);
  if (dateInt === -1) return;
  try {
    const data = await apiFetch(`/api/admin/schedule?date=${dateInt}`);
    const freeCount = renderSlotsInto(el("adminScheduleGrid"), dateInt, data.slots, "admin");
    const bookedSlots = data.slots.filter((s) => s.state !== "free");
    const collected = bookedSlots.reduce((s, b) => s + (b.status === "pending" ? 0 : b.paidAmount), 0);
    const rem = bookedSlots.reduce((s, b) => s + b.remainingAmount, 0);

    el("adminDayRevenueText").textContent =
      `يوم ${formatDate(dateInt)} — المحجوز: ${bookedSlots.length} ساعات | المتاح: ${freeCount} | المحصّل: ${collected} ج (متبقي: ${rem} ج)`;
  } catch (err) {
    showToast(err.message, "error");
  }
}

function renderAdminUsersTable() {
  const users = appState.adminOverview.users || [];
  if (users.length === 0) {
    el("adminUsersTable").innerHTML = `<div class="empty-state">لا يوجد عملاء بعد. اضغط على "+ إنشاء حساب عميل جديد" لإضافة أول عميل.</div>`;
    return;
  }

  const rows = users
    .map((u, idx) => {
      const cancels = u.cancelCount || 0;
      const cancelBadge = cancels >= 2 ? `<span class="badge badge-pending">${cancels} مرات</span>` : `<span>${cancels}</span>`;
      const statusBadge = u.blocked ? `<span class="badge badge-blocked">محظور</span>` : `<span class="badge badge-paid">نشط</span>`;

      return `
        <tr>
          <td>${idx + 1}</td>
          <td><strong>${escapeHtml(u.name)}</strong></td>
          <td dir="ltr">${escapeHtml(u.phone)}</td>
          <td>${u.bookingCount}</td>
          <td class="text-emerald">${u.totalPaid} ج</td>
          <td>${cancelBadge}</td>
          <td>${statusBadge}</td>
          <td>
            <div class="actions-cell">
              <button class="btn btn-sm ${u.blocked ? "btn-unblock" : "btn-danger-outline"}" type="button" onclick="toggleBlockUser('${u.id}', '${escapeHtml(u.name)}', ${u.blocked}, ${cancels})">
                ${u.blocked ? "فك الحظر" : "حظر العميل"}
              </button>
              <button class="btn btn-sm btn-ghost" type="button" onclick="openResetPassModal('${u.id}', '${escapeHtml(u.name)}', '${escapeHtml(u.phone)}')">
                تغيير الباسورد
              </button>
            </div>
          </td>
        </tr>`;
    })
    .join("");

  el("adminUsersTable").innerHTML = `
    <table>
      <thead>
        <tr>
          <th>#</th>
          <th>العميل</th>
          <th>الموبايل</th>
          <th>الحجوزات</th>
          <th>المدفوع</th>
          <th>مرات الإلغاء</th>
          <th>الحالة</th>
          <th>إدارة الحساب</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  `;
}

async function handleAdminCreateUser(e) {
  e.preventDefault();
  hideInlineAlert("createUserAlert");

  const name = el("adminNewUserName").value.trim();
  const phone = el("adminNewUserPhone").value.trim();
  const pass = el("adminNewUserPass").value;

  try {
    await apiFetch("/api/admin/users/create", {
      method: "POST",
      body: JSON.stringify({ name, phone, pass })
    });
    el("createUserForm").reset();
    el("createUserModal").classList.add("hidden");
    showToast(`تم إنشاء حساب العميل "${name}" بنجاح.`);
    await renderAdminDashboard();
  } catch (err) {
    showInlineAlert("createUserAlert", err.message);
  }
}

window.toggleBlockUser = function (userId, name, isBlocked, cancels) {
  if (!isBlocked) {
    openConfirmModal(
      "حظر العميل",
      `هل تريد حظر حساب "${name}" (عدد مرات الإلغاء: ${cancels}) ومنعه من تسجيل الدخول والحجز؟`,
      async () => {
        try {
          await apiFetch("/api/admin/users/toggle-block", {
            method: "POST",
            body: JSON.stringify({ userId })
          });
          showToast(`تم حظر العميل "${name}".`);
          await renderAdminDashboard();
        } catch (err) {
          showToast(err.message, "error");
        }
      }
    );
  } else {
    (async () => {
      try {
        await apiFetch("/api/admin/users/toggle-block", {
          method: "POST",
          body: JSON.stringify({ userId })
        });
        showToast(`تم فك الحظر عن "${name}" وتصفير عداد الإلغاء.`);
        await renderAdminDashboard();
      } catch (err) {
        showToast(err.message, "error");
      }
    })();
  }
};

window.openResetPassModal = function (userId, name, phone) {
  resetTargetUserId = userId;
  el("resetPassSubtitle").textContent = `العميل: ${name} (${phone})`;
  el("resetPassForm").reset();
  el("resetPassModal").classList.remove("hidden");
};

async function handleResetUserPassword(e) {
  e.preventDefault();
  if (!resetTargetUserId) return;
  const newPass = el("resetPassInput").value;
  try {
    await apiFetch("/api/admin/users/reset-password", {
      method: "POST",
      body: JSON.stringify({ userId: resetTargetUserId, newPass })
    });
    el("resetPassModal").classList.add("hidden");
    showToast("تم تحديث كلمة مرور العميل بنجاح.");
    resetTargetUserId = null;
  } catch (err) {
    showToast(err.message, "error");
  }
}

function renderAdminSettings() {
  el("toggleSelfSignup").checked = Boolean(appState.settings.allowSelfSignup);
  el("toggleAutoBlock").checked = Boolean(appState.settings.autoBlockOnCancels);
}

async function handleAdminChangePassword(e) {
  e.preventDefault();
  const oldPass = el("adminOldPass").value;
  const newPass = el("adminNewPass").value;
  const newPass2 = el("adminNewPass2").value;

  if (newPass !== newPass2) {
    showToast("كلمتا المرور غير متطابقتين.", "error");
    return;
  }

  try {
    await apiFetch("/api/admin/password", {
      method: "POST",
      body: JSON.stringify({ oldPass, newPass })
    });
    el("adminChangePassForm").reset();
    showToast("تم تحديث كلمة مرور الإدارة بنجاح.");
  } catch (err) {
    showToast(err.message, "error");
  }
}

// ---------- تبديل الواجهات ----------
function switchUserTab(tab) {
  document.querySelectorAll("[data-user-tab]").forEach((b) => {
    b.classList.toggle("active", b.dataset.userTab === tab);
  });
  el("userTabSchedule").classList.toggle("hidden", tab !== "schedule");
  el("userTabMyBookings").classList.toggle("hidden", tab !== "myBookings");
  el("userTabSecurity").classList.toggle("hidden", tab !== "security");
  if (tab === "myBookings") renderMyBookings();
  if (tab === "security") renderUserProfile();
}

function switchAdminTab(tab) {
  document.querySelectorAll("[data-admin-tab]").forEach((b) => {
    b.classList.toggle("active", b.dataset.adminTab === tab);
  });
  el("adminTabAllBookings").classList.toggle("hidden", tab !== "allBookings");
  el("adminTabDayReport").classList.toggle("hidden", tab !== "dayReport");
  el("adminTabUsers").classList.toggle("hidden", tab !== "users");
  el("adminTabSettings").classList.toggle("hidden", tab !== "settings");
}

function renderApp() {
  const needsSetup = appState.needsSetup;
  const isLoggedOut = !needsSetup && !appState.currentUser;
  const isUser = appState.currentUser && appState.currentUser.role === "user";
  const isAdmin = appState.currentUser && appState.currentUser.role === "admin";

  el("setupScreen").classList.toggle("hidden", !needsSetup);
  el("authScreen").classList.toggle("hidden", !isLoggedOut);
  el("appShell").classList.toggle("hidden", needsSetup || isLoggedOut);

  if (needsSetup) return;

  if (isLoggedOut) {
    const allowSignup = appState.settings.allowSelfSignup;
    el("authTabs").classList.toggle("hidden", !allowSignup);
    el("loginOnlyHeading").classList.toggle("hidden", allowSignup);
    switchAuthTab("login");
    return;
  }

  el("userSection").classList.toggle("hidden", !isUser);
  el("userNav").classList.toggle("hidden", !isUser);
  el("adminSection").classList.toggle("hidden", !isAdmin);
  el("adminNav").classList.toggle("hidden", !isAdmin);

  if (isUser) {
    el("brandRoleLabel").textContent = "حجز اللاعبين";
    el("userBadgeName").textContent = appState.currentUser.name;
    switchUserTab("schedule");
    renderUserSchedule();
    renderMyBookings();
    renderUserProfile();
  } else if (isAdmin) {
    el("brandRoleLabel").textContent = "لوحة صاحب الملعب";
    el("userBadgeName").textContent = appState.currentUser.name;
    switchAdminTab("allBookings");
    renderAdminDashboard();
  }
}

// ---------- ربط الأحداث ----------
function init() {
  const tomorrow = dateIntToInput(todayDateInt(1));
  el("userDateInput").value = tomorrow;
  el("adminDateInput").value = tomorrow;

  el("setupForm").addEventListener("submit", handleAdminSetup);
  el("tabLogin").addEventListener("click", () => switchAuthTab("login"));
  el("tabSignup").addEventListener("click", () => switchAuthTab("signup"));
  el("loginForm").addEventListener("submit", handleLogin);
  el("signupForm").addEventListener("submit", handleSelfSignup);

  el("btnLogout").addEventListener("click", async () => {
    try {
      await apiFetch("/api/logout", { method: "POST" });
    } catch {
      // ignore
    }
    setToken("");
    appState.currentUser = null;
    el("loginForm").reset();
    hideInlineAlert("authAlert");
    await refreshBootstrap();
  });

  document.querySelectorAll("[data-user-tab]").forEach((btn) => {
    btn.addEventListener("click", () => switchUserTab(btn.dataset.userTab));
  });
  document.querySelectorAll("[data-admin-tab]").forEach((btn) => {
    btn.addEventListener("click", () => switchAdminTab(btn.dataset.adminTab));
  });

  el("userDateInput").addEventListener("change", () => {
    document.querySelectorAll("[data-offset]").forEach((b) => b.classList.remove("active"));
    renderUserSchedule();
  });

  document.querySelectorAll("[data-offset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-offset]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      el("userDateInput").value = dateIntToInput(todayDateInt(Number(btn.dataset.offset)));
      renderUserSchedule();
    });
  });

  // الدفع
  document.querySelectorAll('input[name="payPlan"]').forEach((r) => {
    r.addEventListener("change", updateCheckoutButton);
  });
  document.querySelectorAll(".method-tab").forEach((btn) => {
    btn.addEventListener("click", () => setPaymentMethod(btn.dataset.method));
  });
  el("paymentForm").addEventListener("submit", handlePaymentSubmit);
  el("btnCancelModal").addEventListener("click", () => el("bookingModal").classList.add("hidden"));
  el("btnCancelModal2").addEventListener("click", () => el("bookingModal").classList.add("hidden"));

  el("cardNumber").addEventListener("input", (e) => {
    const digits = e.target.value.replace(/\D/g, "").slice(0, 16);
    e.target.value = digits.replace(/(.{4})/g, "$1 ").trim();
  });
  el("cardExpiry").addEventListener("input", (e) => {
    const digits = e.target.value.replace(/\D/g, "").slice(0, 4);
    e.target.value = digits.length > 2 ? `${digits.slice(0, 2)}/${digits.slice(2)}` : digits;
  });

  // فلاتر الإدارة
  document.querySelectorAll("[data-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-filter]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      adminFilter = btn.dataset.filter;
      renderAdminBookingsTable();
    });
  });

  el("adminSearchInput").addEventListener("input", renderAdminBookingsTable);
  el("adminDateInput").addEventListener("change", renderAdminDayReport);
  el("changePassForm").addEventListener("submit", handleChangePassword);

  // إدارة الحسابات للأدمن
  el("btnOpenCreateUser").addEventListener("click", () => {
    hideInlineAlert("createUserAlert");
    el("createUserForm").reset();
    el("createUserModal").classList.remove("hidden");
  });
  el("btnCloseCreateUser").addEventListener("click", () => el("createUserModal").classList.add("hidden"));
  el("btnCancelCreateUser").addEventListener("click", () => el("createUserModal").classList.add("hidden"));
  el("createUserForm").addEventListener("submit", handleAdminCreateUser);

  el("btnCloseResetPass").addEventListener("click", () => el("resetPassModal").classList.add("hidden"));
  el("btnCancelResetPass").addEventListener("click", () => el("resetPassModal").classList.add("hidden"));
  el("resetPassForm").addEventListener("submit", handleResetUserPassword);

  el("toggleSelfSignup").addEventListener("change", async (e) => {
    try {
      const res = await apiFetch("/api/admin/settings", {
        method: "POST",
        body: JSON.stringify({ allowSelfSignup: e.target.checked })
      });
      appState.settings = res.settings;
      showToast(e.target.checked ? "تم تفعيل التسجيل الذاتي للعملاء." : "تم قصر إنشاء الحسابات على الإدارة فقط.");
    } catch (err) {
      e.target.checked = !e.target.checked;
      showToast(err.message, "error");
    }
  });

  el("toggleAutoBlock").addEventListener("change", async (e) => {
    try {
      const res = await apiFetch("/api/admin/settings", {
        method: "POST",
        body: JSON.stringify({ autoBlockOnCancels: e.target.checked })
      });
      appState.settings = res.settings;
      showToast(e.target.checked ? "تم تفعيل الحظر التلقائي عند تكرار الإلغاء." : "تم إيقاف الحظر التلقائي.");
    } catch (err) {
      e.target.checked = !e.target.checked;
      showToast(err.message, "error");
    }
  });

  el("adminChangePassForm").addEventListener("submit", handleAdminChangePassword);

  // نافذة التأكيد
  el("btnCancelConfirm").addEventListener("click", () => {
    el("confirmModal").classList.add("hidden");
    confirmCallback = null;
  });
  el("btnConfirmAction").addEventListener("click", () => {
    const cb = confirmCallback;
    el("confirmModal").classList.add("hidden");
    confirmCallback = null;
    if (cb) cb();
  });

  refreshBootstrap();
}

init();
