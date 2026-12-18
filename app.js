
"use strict";

/* =========================================
   S2 COMMAND - FRONTEND APPLICATION
========================================= */

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];

const state = {
  user: null,
  sector: "SWAT",
  data: null,
  page: "dashboard",
  search: "",
  socket: null,
  refreshTimer: null
};

const sectorNames = {
  SWAT: "قوات SWAT",
  BORDER: "أمن الحدود",
  POLICE: "الشرطة",
  CID: "المباحث CID"
};

const pageNames = {
  dashboard: "لوحة القيادة",
  personnel: "إدارة الأفراد",
  online: "المتواجدون الآن",
  attendance: "الحضور والانصراف",
  radio: "مركز الراديو",
  protocols: "البروتوكولات",
  notifications: "الإشعارات",
  logs: "سجل العمليات",
  profile: "الملف الشخصي"
};

const escapeHTML = value =>
  String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[char]);

const formatDate = value => {
  if (!value) return "—";

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return "—";

  return new Intl.DateTimeFormat("ar-SA", {
    dateStyle: "medium",
    timeStyle: "short"
  }).format(date);
};

const timeAgo = value => {
  if (!value) return "غير معروف";

  const seconds = Math.max(
    0,
    Math.floor((Date.now() - new Date(value).getTime()) / 1000)
  );

  if (seconds < 60) return "الآن";
  if (seconds < 3600) return `قبل ${Math.floor(seconds / 60)} دقيقة`;
  if (seconds < 86400) return `قبل ${Math.floor(seconds / 3600)} ساعة`;

  return `قبل ${Math.floor(seconds / 86400)} يوم`;
};

function toast(message, type = "success") {
  const element = document.createElement("div");

  element.className = `toast ${type}`;
  element.textContent = message;

  $("#toast-container").appendChild(element);

  setTimeout(() => element.remove(), 4000);
}

async function api(url, options = {}) {
  const config = {
    credentials: "same-origin",
    ...options,
    headers: {
      ...(options.body instanceof FormData
        ? {}
        : { "Content-Type": "application/json" }),
      ...(options.headers || {})
    }
  };

  const response = await fetch(url, config);

  const contentType = response.headers.get("content-type") || "";

  if (!contentType.includes("application/json")) {
    if (!response.ok) {
      throw new Error("تعذر الاتصال بالخادم");
    }

    return {};
  }

  const result = await response.json();

  if (!response.ok) {
    throw new Error(result.error || "حدث خطأ أثناء تنفيذ الطلب");
  }

  return result;
}

function isAdmin() {
  return state.user?.role === "admin";
}

function isEmployee() {
  return state.user?.role === "employee";
}

function setBusy(button, busy, text = "جارٍ التنفيذ...") {
  if (!button) return;

  if (busy) {
    button.dataset.originalText = button.textContent;
    button.disabled = true;
    button.textContent = text;
  } else {
    button.disabled = false;
    button.textContent = button.dataset.originalText || "حفظ";
  }
}

/* =========================================
   LOGIN
========================================= */

function selectedSector() {
  return $(".sector-option.selected")?.dataset.sector || "SWAT";
}

function setupLogin() {
  $$(".sector-option").forEach(button => {
    button.addEventListener("click", () => {
      $$(".sector-option").forEach(item =>
        item.classList.remove("selected")
      );

      button.classList.add("selected");
      state.sector = button.dataset.sector;
    });
  });

  $("#toggle-password").addEventListener("click", () => {
    const input = $("#login-password");
    const showing = input.type === "text";

    input.type = showing ? "password" : "text";
    $("#toggle-password").textContent = showing ? "إظهار" : "إخفاء";
  });

  $("#login-form").addEventListener("submit", async event => {
    event.preventDefault();

    const button = event.submitter;
    const sector = selectedSector();
    const employeeNo = $("#employee-number").value.trim();
    const password = $("#login-password").value;

    if (!password) {
      toast("أدخل كلمة المرور", "error");
      return;
    }

    setBusy(button, true, "جارٍ التحقق...");

    try {
      const result = await api("/api/login", {
        method: "POST",
        body: JSON.stringify({
          sector,
          employeeNo,
          password
        })
      });

      state.user = result.user;
      state.sector = result.user.sector;

      toast("تم تسجيل الدخول بنجاح");
      await enterApplication();
    } catch (error) {
      toast(error.message, "error");
    } finally {
      setBusy(button, false);
    }
  });
}

/* =========================================
   APPLICATION STARTUP
========================================= */

async function checkSession() {
  try {
    const result = await api("/api/me");

    if (result.user) {
      state.user = result.user;
      state.sector = result.user.sector;
      await enterApplication();
    }
  } catch {
    // لا توجد جلسة حالية
  }
}

async function enterApplication() {
  $("#login-screen").classList.add("hidden");
  $("#app-screen").classList.remove("hidden");

  $("#sidebar-sector-name").textContent =
    state.user.sectorName || sectorNames[state.user.sector];

  $("#top-user-name").textContent = state.user.name;
  $("#top-user-role").textContent =
    isAdmin() ? "مسؤول القطاع" : "موظف عسكري";

  $$(".admin-only").forEach(element => {
    element.classList.toggle("hidden", !isAdmin());
  });

  $$(".employee-only").forEach(element => {
    element.classList.toggle("hidden", !isEmployee());
  });

  $("#profile-name").value = state.user.name || "";
  $("#profile-number").value = state.user.employeeNo || "حساب مسؤول";
  $("#profile-sector").value = state.user.sectorName || "";
  $("#profile-unit").value = "";

  if (isAdmin()) {
    $("#profile-name").disabled = true;
    $("#profile-unit").disabled = true;
  } else {
    $("#profile-name").disabled = false;
    $("#profile-unit").disabled = false;
  }

  connectSocket();
  startHeartbeat();
  await loadDashboard();
  showPage("dashboard");
}

function connectSocket() {
  if (typeof io !== "function") return;

  if (state.socket) {
    state.socket.disconnect();
  }

  state.socket = io();

  state.socket.on("refresh", () => {
    loadDashboard().catch(() => {});
  });

  state.socket.on("connect", () => {
    console.log("S2 COMMAND connected");
  });
}

function startHeartbeat() {
  if (state.refreshTimer) {
    clearInterval(state.refreshTimer);
  }

  const heartbeat = async () => {
    if (!state.user) return;

    try {
      await api("/api/ping", {
        method: "POST",
        body: JSON.stringify({})
      });
    } catch {
      // قد تنتهي الجلسة أو ينقطع الاتصال
    }
  };

  heartbeat();

  state.refreshTimer = setInterval(heartbeat, 20000);
}

/* =========================================
   NAVIGATION
========================================= */

function showPage(page) {
  if (!pageNames[page]) return;

  state.page = page;

  $$(".page-section").forEach(section => {
    section.classList.toggle(
      "active",
      section.id === `page-${page}`
    );
  });

  $$(".nav-link").forEach(button => {
    button.classList.toggle(
      "active",
      button.dataset.page === page
    );
  });

  $("#page-heading").textContent = pageNames[page];

  $("#sidebar").classList.remove("open");

  renderPage(page);
}

function setupNavigation() {
  $$(".nav-link").forEach(button => {
    button.addEventListener("click", () => {
      showPage(button.dataset.page);
    });
  });

  $$("[data-goto]").forEach(button => {
    button.addEventListener("click", () => {
      showPage(button.dataset.goto);
    });
  });

  $("#menu-toggle").addEventListener("click", () => {
    $("#sidebar").classList.toggle("open");
  });

  document.addEventListener("click", event => {
    if (
      window.innerWidth <= 760 &&
      !event.target.closest("#sidebar") &&
      !event.target.closest("#menu-toggle")
    ) {
      $("#sidebar").classList.remove("open");
    }
  });
}

async function renderPage(page) {
  if (!state.data) return;

  const renderers = {
    dashboard: renderDashboard,
    personnel: renderEmployees,
    online: renderOnline,
    attendance: renderAttendance,
    radio: renderWaves,
    protocols: renderProtocols,
    notifications: renderNotifications,
    logs: renderLogs,
    profile: renderProfile
  };

  renderers[page]?.();
}

/* =========================================
   LOAD DASHBOARD DATA
========================================= */

async function loadDashboard() {
  if (!state.user) return;

  try {
    const result = await api("/api/dashboard");

    state.data = result;

    renderPage(state.page);
    renderStats();
  } catch (error) {
    if (error.message.includes("تسجيل الدخول")) {
      showLogin();
    } else {
      toast(error.message, "error");
    }
  }
}

function renderStats() {
  if (!state.data) return;

  const stats = state.data.stats;

  $("#stat-total").textContent = stats.total ?? 0;
  $("#stat-active").textContent = stats.active ?? 0;
  $("#stat-present").textContent = stats.present ?? 0;
  $("#stat-online").textContent = stats.online ?? 0;
}

/* =========================================
   DASHBOARD
========================================= */

function renderDashboard() {
  const online = state.data.online || [];
  const notifications = state.data.notifications || [];

  $("#dashboard-online").innerHTML = online.length
    ? online.slice(0, 6).map(person => `
      <div class="mini-row">
        <div>
          <strong>${escapeHTML(person.name)}</strong>
          <small>${escapeHTML(person.rank || "بدون رتبة")} • ${escapeHTML(person.unit || "بدون وحدة")}</small>
        </div>
        <span class="status-pill status-active">متصل</span>
      </div>
    `).join("")
    : `<div class="empty-state">لا يوجد أفراد متصلون حالياً</div>`;

  $("#dashboard-notifications").innerHTML = notifications.length
    ? notifications.slice(0, 5).map(item => `
      <div class="mini-row">
        <div>
          <strong>${escapeHTML(item.title)}</strong>
          <small>${escapeHTML(item.body)}</small>
        </div>
        <small>${timeAgo(item.created_at)}</small>
      </div>
    `).join("")
    : `<div class="empty-state">لا توجد إشعارات حالياً</div>`;
}

/* =========================================
   EMPLOYEE MANAGEMENT
========================================= */

function statusLabel(status) {
  const labels = {
    active: "معتمد",
    pending: "بانتظار الاعتماد",
    suspended: "موقوف"
  };

  return labels[status] || status;
}

function statusClass(status) {
  return {
    active: "status-active",
    pending: "status-pending",
    suspended: "status-suspended"
  }[status] || "";
}

function renderEmployees() {
  const employees = state.data.employees || [];
  const query = state.search.toLowerCase();

  const filtered = employees.filter(person => {
    const text = [
      person.name,
      person.employeeNo,
      person.rank,
      person.unit
    ].join(" ").toLowerCase();

    return text.includes(query);
  });

  $("#employee-count").textContent = `${filtered.length} أفراد`;

  $("#employees-table").innerHTML = filtered.length
    ? filtered.map(person => `
      <tr>
        <td><strong>${escapeHTML(person.name)}</strong></td>
        <td>${escapeHTML(person.employeeNo)}</td>
        <td>${escapeHTML(person.rank || "—")}</td>
        <td>${escapeHTML(person.unit || "—")}</td>
        <td>
          <span class="status-pill ${statusClass(person.status)}">
            ${statusLabel(person.status)}
          </span>
        </td>
        <td>
          ${isAdmin() ? `
            <div class="action-group">
              ${person.status === "pending" ? `
                <button class="small-action" data-action="approve" data-id="${person.id}">اعتماد</button>
              ` : ""}
              <button class="small-action" data-action="edit-employee" data-id="${person.id}">تعديل</button>
              <button class="small-action danger" data-action="delete-employee" data-id="${person.id}">حذف</button>
            </div>
          ` : "—"}
        </td>
      </tr>
    `).join("")
    : `<tr><td colspan="6"><div class="empty-state">لا توجد نتائج</div></td></tr>`;
}

function openEmployeeModal(person = null) {
  if (!isAdmin()) return;

  const editing = Boolean(person);

  openModal(
    editing ? "تعديل بيانات الموظف" : "إضافة موظف جديد",
    `
      <label>الاسم الكامل</label>
      <input name="name" required maxlength="100" value="${escapeHTML(person?.name || "")}" placeholder="اسم الموظف">

      <label>الرقم الوظيفي</label>
      <input name="employeeNo" ${editing ? "disabled" : "required"} maxlength="40" value="${escapeHTML(person?.employeeNo || "")}" placeholder="الرقم الوظيفي">

      <label>الرتبة العسكرية</label>
      <input name="rank" maxlength="80" value="${escapeHTML(person?.rank || "")}" placeholder="مثال: رقيب أول">

      <label>الوحدة العسكرية</label>
      <input name="unit" maxlength="100" value="${escapeHTML(person?.unit || "")}" placeholder="اسم الوحدة">

      ${editing ? `
        <label>حالة الحساب</label>
        <select name="status">
          <option value="pending" ${person.status === "pending" ? "selected" : ""}>بانتظار الاعتماد</option>
          <option value="active" ${person.status === "active" ? "selected" : ""}>معتمد</option>
          <option value="suspended" ${person.status === "suspended" ? "selected" : ""}>موقوف</option>
        </select>
        <label>كلمة مرور جديدة (اختياري)</label>
        <input name="password" type="password" minlength="4" placeholder="اتركها فارغة دون تغيير">
      ` : `
        <label>كلمة المرور الأولية</label>
        <input name="password" type="password" required minlength="4" placeholder="4 خانات على الأقل">
      `}
    `,
    async values => {
      if (editing) {
        await api(`/api/employees/${person.id}`, {
          method: "PATCH",
          body: JSON.stringify(values)
        });

        toast("تم تحديث بيانات الموظف");
      } else {
        await api("/api/employees", {
          method: "POST",
          body: JSON.stringify(values)
        });

        toast("تم إنشاء الحساب وهو بانتظار الاعتماد");
      }

      closeModal();
      await loadDashboard();
    }
  );
}

async function approveEmployee(id) {
  if (!confirm("هل تريد اعتماد هذا الحساب؟")) return;

  try {
    await api(`/api/employees/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "active" })
    });

    toast("تم اعتماد الموظف");
    await loadDashboard();
  } catch (error) {
    toast(error.message, "error");
  }
}

async function deleteEmployee(id) {
  if (!confirm("هل أنت متأكد من حذف هذا الموظف؟ لا يمكن التراجع عن العملية.")) {
    return;
  }

  try {
    await api(`/api/employees/${id}`, {
      method: "DELETE"
    });

    toast("تم حذف الموظف");
    await loadDashboard();
  } catch (error) {
    toast(error.message, "error");
  }
}

/* =========================================
   ONLINE PERSONNEL
========================================= */

function renderOnline() {
  const people = state.data.online || [];

  $("#online-grid").innerHTML = people.length
    ? people.map(person => `
      <article class="person-card">
        <div class="user-avatar">${escapeHTML(person.name.slice(0, 1))}</div>
        <div>
          <strong>${escapeHTML(person.name)}</strong>
          <small>${escapeHTML(person.sectorName)} • ${escapeHTML(person.unit || "بدون وحدة")}</small>
          <small>${escapeHTML(person.rank || "بدون رتبة")} • ${timeAgo(person.lastSeen)}</small>
        </div>
        <span class="online-indicator"></span>
      </article>
    `).join("")
    : `<div class="panel empty-state">لا يوجد أفراد متصلون حالياً</div>`;
}

/* =========================================
   ATTENDANCE
========================================= */

function renderAttendance() {
  const records = state.data.attendance || [];

  $("#attendance-table").innerHTML = records.length
    ? records.map(record => `
      <tr>
        <td>${escapeHTML(record.employee_name)}</td>
        <td>${formatDate(record.check_in)}</td>
        <td>${formatDate(record.check_out)}</td>
        <td>
          <span class="status-pill ${record.check_out ? "" : "status-active"}">
            ${record.check_out ? "انصرف" : "على رأس العمل"}
          </span>
        </td>
      </tr>
    `).join("")
    : `<tr><td colspan="4"><div class="empty-state">لا توجد سجلات حضور</div></td></tr>`;
}

async function attendanceAction(action) {
  try {
    await api(`/api/attendance/${action}`, {
      method: "POST",
      body: JSON.stringify({})
    });

    toast(action === "in" ? "تم تسجيل الحضور" : "تم تسجيل الانصراف");
    await loadDashboard();
  } catch (error) {
    toast(error.message, "error");
  }
}

/* =========================================
   RADIO WAVES
========================================= */

function renderWaves() {
  const waves = state.data.waves || [];
  const people = state.data.wavePeople || [];

  const available = waves.filter(wave =>
    isAdmin() || wave.allowedSectors?.includes(state.sector)
  );

  $("#waves-grid").innerHTML = available.length
    ? available.map(wave => {
      const members = people.filter(person => person.wave_id === wave.id);

      return `
        <article class="wave-card">
          <span class="eyebrow">RADIO CHANNEL #${wave.id}</span>
          <h3>${escapeHTML(wave.name)}</h3>
          <p>موجة اتصال مشتركة بين القطاعات المصرح لها.</p>
          <div class="wave-sector-list">
            القطاعات: ${wave.allowedSectors.map(s => escapeHTML(sectorNames[s] || s)).join(" • ")}
          </div>
          <div class="muted-text">المتواجدون: ${members.length}</div>
          <div class="card-actions">
            ${isEmployee() ? `
              <button class="primary-button" data-action="join-wave" data-id="${wave.id}">دخول الموجة</button>
              <button class="secondary-button" data-action="leave-wave">مغادرة</button>
            ` : ""}
            ${isAdmin() ? `
              <button class="secondary-button" data-action="edit-wave" data-id="${wave.id}">تعديل</button>
              <button class="small-action danger" data-action="delete-wave" data-id="${wave.id}">حذف</button>
            ` : ""}
          </div>
        </article>
      `;
    }).join("")
    : `<div class="panel empty-state">لا توجد موجات متاحة حالياً</div>`;

  $("#wave-members-table").innerHTML = people.length
    ? people.map(person => `
      <tr>
        <td>${escapeHTML(person.employee_name)}</td>
        <td>${escapeHTML(sectorNames[person.sector] || person.sector)}</td>
        <td>${escapeHTML(person.wave_name)}</td>
        <td>${formatDate(person.joined_at)}</td>
      </tr>
    `).join("")
    : `<tr><td colspan="4"><div class="empty-state">لا يوجد أعضاء في الموجات حالياً</div></td></tr>`;
}

function waveFields(wave = null) {
  const selected = wave?.allowedSectors || [state.sector];

  return `
    <label>اسم الموجة</label>
    <input name="name" required maxlength="100" value="${escapeHTML(wave?.name || "")}" placeholder="مثال: القيادة العامة">

    <label>رابط الموجة</label>
    <input name="url" required type="url" value="${escapeHTML(wave?.url || "")}" placeholder="https://discord.gg/...">

    <label>القطاعات المسموح لها</label>
    <div class="check-grid">
      ${Object.entries(sectorNames).map(([id, name]) => `
        <label>
          <input type="checkbox" name="allowedSectors" value="${id}" ${selected.includes(id) ? "checked" : ""}>
          ${escapeHTML(name)}
        </label>
      `).join("")}
    </div>
  `;
}

function openWaveModal(wave = null) {
  if (!isAdmin()) return;

  openModal(
    wave ? "تعديل الموجة" : "إضافة موجة جديدة",
    waveFields(wave),
    async values => {
      const checkboxes = $$('input[name="allowedSectors"]:checked');

      values.allowedSectors = checkboxes.map(input => input.value);

      if (!values.allowedSectors.length) {
        throw new Error("اختر قطاعاً واحداً على الأقل");
      }

      await api(
        wave ? `/api/waves/${wave.id}` : "/api/waves",
        {
          method: wave ? "PATCH" : "POST",
          body: JSON.stringify(values)
        }
      );

      toast(wave ? "تم تحديث الموجة" : "تمت إضافة الموجة");
      closeModal();
      await loadDashboard();
    }
  );
}

async function joinWave(id) {
  try {
    const result = await api(`/api/waves/${id}/join`, {
      method: "POST",
      body: JSON.stringify({})
    });

    toast("تم تسجيل دخولك للموجة");

    if (result.url) {
      window.open(result.url, "_blank", "noopener,noreferrer");
    }

    await loadDashboard();
  } catch (error) {
    toast(error.message, "error");
  }
}

async function leaveWave() {
  try {
    await api("/api/waves/leave", {
      method: "POST",
      body: JSON.stringify({})
    });

    toast("تم تسجيل مغادرة الموجة");
    await loadDashboard();
  } catch (error) {
    toast(error.message, "error");
  }
}

async function deleteWave(id) {
  if (!confirm("هل تريد حذف هذه الموجة؟")) return;

  try {
    await api(`/api/waves/${id}`, {
      method: "DELETE"
    });

    toast("تم حذف الموجة");
    await loadDashboard();
  } catch (error) {
    toast(error.message, "error");
  }
}

/* =========================================
   PROTOCOLS
========================================= */

function renderProtocols() {
  const protocols = state.data.protocols || [];

  $("#protocols-list").innerHTML = protocols.length
    ? protocols.map(item => `
      <article class="protocol-card">
        <div class="panel-heading">
          <div>
            <span class="eyebrow">OFFICIAL DIRECTIVE</span>
            <h3>${escapeHTML(item.title)}</h3>
          </div>
          ${isAdmin() ? `
            <button class="small-action danger" data-action="delete-protocol" data-id="${item.id}">حذف</button>
          ` : ""}
        </div>
        <p>${escapeHTML(item.body)}</p>
        <small>${formatDate(item.created_at)}</small>
      </article>
    `).join("")
    : `<div class="panel empty-state">لا توجد بروتوكولات منشورة</div>`;
}

function openProtocolModal() {
  if (!isAdmin()) return;

  openModal(
    "إضافة بروتوكول",
    `
      <label>عنوان البروتوكول</label>
      <input name="title" required maxlength="120" placeholder="عنوان التعليمات">

      <label>نص البروتوكول</label>
      <textarea name="body" required maxlength="5000" placeholder="اكتب التعليمات والتفاصيل هنا"></textarea>
    `,
    async values => {
      await api("/api/protocols", {
        method: "POST",
        body: JSON.stringify(values)
      });

      toast("تم نشر البروتوكول");
      closeModal();
      await loadDashboard();
    }
  );
}

async function deleteProtocol(id) {
  if (!confirm("هل تريد حذف البروتوكول؟")) return;

  try {
    await api(`/api/protocols/${id}`, {
      method: "DELETE"
    });

    toast("تم حذف البروتوكول");
    await loadDashboard();
  } catch (error) {
    toast(error.message, "error");
  }
}

/* =========================================
   NOTIFICATIONS
========================================= */

function renderNotifications() {
  const items = state.data.notifications || [];

  $("#notifications-list").innerHTML = items.length
    ? items.map(item => `
      <article class="notification-card">
        <span class="eyebrow">SYSTEM ANNOUNCEMENT</span>
        <h3>${escapeHTML(item.title)}</h3>
        <p>${escapeHTML(item.body)}</p>
        <small>${formatDate(item.created_at)}</small>
      </article>
    `).join("")
    : `<div class="panel empty-state">لا توجد إشعارات</div>`;
}

function openNotificationModal() {
  if (!isAdmin()) return;

  openModal(
    "إرسال إشعار",
    `
      <label>عنوان الإشعار</label>
      <input name="title" required maxlength="120" placeholder="عنوان الإعلان">

      <label>نص الإشعار</label>
      <textarea name="body" required maxlength="1000" placeholder="اكتب تفاصيل الإعلان"></textarea>

      <label>
        <input type="checkbox" name="allSectors" value="true">
        إرسال لجميع القطاعات
      </label>
    `,
    async values => {
      values.allSectors = Boolean($('input[name="allSectors"]')?.checked);

      await api("/api/notifications", {
        method: "POST",
        body: JSON.stringify(values)
      });

      toast("تم إرسال الإشعار");
      closeModal();
      await loadDashboard();
    }
  );
}

/* =========================================
   ACTIVITY LOGS
========================================= */

function renderLogs() {
  const logs = state.data.logs || [];

  $("#logs-table").innerHTML = logs.length
    ? logs.map(item => `
      <tr>
        <td>${escapeHTML(item.actor)}</td>
        <td>${escapeHTML(item.action)}</td>
        <td>${escapeHTML(item.details || "—")}</td>
        <td>${formatDate(item.created_at)}</td>
      </tr>
    `).join("")
    : `<tr><td colspan="4"><div class="empty-state">لا توجد عمليات مسجلة</div></td></tr>`;
}

/* =========================================
   PROFILE
========================================= */

function renderProfile() {
  const person = state.data.employees.find(
    item => item.id === state.user.id
  );

  if (person) {
    $("#profile-name").value = person.name || "";
    $("#profile-unit").value = person.unit || "";
  }
}

async function saveProfile(event) {
  event.preventDefault();

  if (!isEmployee()) {
    toast("الملف الشخصي للمسؤول للعرض فقط", "error");
    return;
  }

  const values = {
    name: $("#profile-name").value.trim(),
    unit: $("#profile-unit").value.trim()
  };

  try {
    const result = await api("/api/profile", {
      method: "PATCH",
      body: JSON.stringify(values)
    });

    state.user = result.user;

    $("#top-user-name").textContent = result.user.name;

    toast("تم تحديث الملف الشخصي");
    await loadDashboard();
  } catch (error) {
    toast(error.message, "error");
  }
}

/* =========================================
   MODAL SYSTEM
========================================= */

let modalSubmitHandler = null;

function openModal(title, fields, submitHandler) {
  $("#modal-title").textContent = title;
  $("#modal-fields").innerHTML = fields;
  $("#modal-overlay").classList.remove("hidden");

  modalSubmitHandler = submitHandler;
}

function closeModal() {
  $("#modal-overlay").classList.add("hidden");
  $("#modal-form").reset();
  modalSubmitHandler = null;
}

function setupModal() {
  $("#modal-close").addEventListener("click", closeModal);
  $("#modal-cancel").addEventListener("click", closeModal);

  $("#modal-overlay").addEventListener("click", event => {
    if (event.target.id === "modal-overlay") {
      closeModal();
    }
  });

  $("#modal-form").addEventListener("submit", async event => {
    event.preventDefault();

    if (!modalSubmitHandler) return;

    const form = event.currentTarget;
    const button = form.querySelector('[type="submit"]');
    const formData = new FormData(form);
    const values = Object.fromEntries(formData.entries());

    setBusy(button, true);

    try {
      await modalSubmitHandler(values);
    } catch (error) {
      toast(error.message, "error");
    } finally {
      setBusy(button, false);
    }
  });
}

/* =========================================
   GLOBAL ACTION HANDLER
========================================= */

document.addEventListener("click", async event => {
  const button = event.target.closest("[data-action]");

  if (!button) return;

  const action = button.dataset.action;
  const id = Number(button.dataset.id);

  try {
    switch (action) {
      case "approve":
        await approveEmployee(id);
        break;

      case "edit-employee": {
        const person = state.data.employees.find(
          item => item.id === id
        );

        if (person) openEmployeeModal(person);
        break;
      }

      case "delete-employee":
        await deleteEmployee(id);
        break;

      case "join-wave":
        await joinWave(id);
        break;

      case "leave-wave":
        await leaveWave();
        break;

      case "edit-wave": {
        const wave = state.data.waves.find(
          item => item.id === id
        );

        if (wave) openWaveModal(wave);
        break;
      }

      case "delete-wave":
        await deleteWave(id);
        break;

      case "delete-protocol":
        await deleteProtocol(id);
        break;
    }
  } catch (error) {
    toast(error.message, "error");
  }
});

/* =========================================
   SEARCH
========================================= */

function setupSearch() {
  $("#employee-search").addEventListener("input", event => {
    state.search = event.target.value.trim();
    renderEmployees();
  });
}

/* =========================================
   BUTTONS AND FORMS
========================================= */

function setupActions() {
  $("#add-employee-open").addEventListener("click", () => {
    openEmployeeModal();
  });

  $("#add-wave-open").addEventListener("click", () => {
    openWaveModal();
  });

  $("#add-protocol-open").addEventListener("click", () => {
    openProtocolModal();
  });

  $("#add-notification-open").addEventListener("click", () => {
    openNotificationModal();
  });

  $("#checkin-button").addEventListener("click", () => {
    attendanceAction("in");
  });

  $("#checkout-button").addEventListener("click", () => {
    attendanceAction("out");
  });

  $("#profile-form").addEventListener("submit", saveProfile);

  $("#logout-button").addEventListener("click", logout);
}

/* =========================================
   LOGOUT
========================================= */

async function logout() {
  if (!confirm("هل تريد تسجيل الخروج من النظام؟")) return;

  try {
    await api("/api/logout", {
      method: "POST",
      body: JSON.stringify({})
    });
  } catch {
    // ننتقل لشاشة الدخول حتى لو انتهت الجلسة
  }

  if (state.socket) {
    state.socket.disconnect();
  }

  if (state.refreshTimer) {
    clearInterval(state.refreshTimer);
  }

  state.user = null;
  state.data = null;

  showLogin();
}

function showLogin() {
  $("#app-screen").classList.add("hidden");
  $("#login-screen").classList.remove("hidden");
  $("#login-password").value = "";
  $("#employee-number").value = "";
}

/* =========================================
   INITIALIZE
========================================= */

async function initialize() {
  setupLogin();
  setupNavigation();
  setupModal();
  setupSearch();
  setupActions();

  await checkSession();
}

document.addEventListener("DOMContentLoaded", initialize);
