// =============================================================================
// GASTROTIME - DASHBOARD DE CONTROL (ACCESO CON CUENTA DE FIREBASE)
// -----------------------------------------------------------------------------
// Resumen de la semana, avisos, actividad de hoy, editor de horas y registro de
// borrados/cambios. El acceso se comprueba con Firebase Authentication y la
// sesión no se guarda: al salir del dashboard o recargar hay que volver a entrar.
// =============================================================================

const DASH_EMAIL_DOMAIN = 'gastrotime.app'; // usuario "raafa14" -> raafa14@gastrotime.app
const DASH_LOG_DAYS_DEFAULT = 30;
const DASH_LONG_SHIFT_MIN = 12 * 60;
const DASH_SHORT_SHIFT_MIN = 3;

let dashWeekMonday = null;
let dashRecord = null;
let dashWeekEntries = [];
let dashLogEntries = [];
let dashEdit = null; // { workerId, weekId, baseline, draft, dirty }
let dashRefreshTimer = null;

// --- Acceso ---

// El dashboard usa su propia instancia de Firebase para que su sesión (raafa14)
// no cierre la del restaurante en el terminal, y viceversa.
const DASH_APP_NAME = 'gastrotime-dashboard';

function dashGetAuth() {
  try {
    if (typeof firebase === 'undefined' || typeof firebase.auth !== 'function') return null;
    if (typeof isFirebaseReady === 'function' && !isFirebaseReady()) return null;
    const existing = (firebase.apps || []).find((a) => a.name === DASH_APP_NAME);
    const app = existing || firebase.initializeApp(firebase.app().options, DASH_APP_NAME);
    return app.auth();
  } catch (_) {
    return null;
  }
}

function dashUserLabel() {
  const auth = dashGetAuth();
  const email = auth && auth.currentUser ? auth.currentUser.email || '' : '';
  return email.endsWith(`@${DASH_EMAIL_DOMAIN}`) ? email.split('@')[0] : email;
}

function dashIsVisible() {
  const el = document.getElementById('dashboard-section');
  return Boolean(el && !el.classList.contains('hidden'));
}

function openDashboard() {
  if (!activeRestaurant) return;
  const auth = dashGetAuth();
  if (!auth) {
    showToast('El Dashboard necesita conexión con Firebase. Revisa internet y vuelve a intentarlo.');
    return;
  }
  if (auth.currentUser) {
    showDashboardView();
  } else {
    openDashLoginModal();
  }
}

function openDashLoginModal() {
  const modal = document.getElementById('dash-login-modal');
  document.getElementById('dash-login-error').classList.add('hidden');
  document.getElementById('dash-login-password').value = '';
  cancelModalClose(modal);
  modal.classList.remove('hidden');
  lockBodyScroll();
  setTimeout(() => document.getElementById('dash-login-user').focus(), 50);
}

function closeDashLoginModal() {
  hideModalAnimated(document.getElementById('dash-login-modal'));
  unlockBodyScroll();
}

function dashAuthErrorText(err) {
  const code = (err && err.code) || '';
  if (/invalid-credential|wrong-password|user-not-found|invalid-email|invalid-login/.test(code)) {
    return 'Usuario o contraseña incorrectos.';
  }
  if (/operation-not-allowed|configuration-not-found|admin-restricted/.test(code)) {
    return 'Falta activar el acceso con Email/Contraseña en Firebase (mira la guía FIREBASE_GUIA.md).';
  }
  if (/too-many-requests/.test(code)) return 'Demasiados intentos. Espera unos minutos y vuelve a probar.';
  if (/network-request-failed/.test(code)) return 'Sin conexión a internet.';
  return 'No se pudo entrar. Inténtalo de nuevo.';
}

async function handleDashLogin(e) {
  e.preventDefault();
  const auth = dashGetAuth();
  const userRaw = document.getElementById('dash-login-user').value.trim().toLowerCase();
  const pass = document.getElementById('dash-login-password').value;
  const errorEl = document.getElementById('dash-login-error');
  const btn = document.getElementById('dash-login-submit');
  if (!auth) {
    errorEl.textContent = 'Sin conexión con Firebase.';
    errorEl.classList.remove('hidden');
    return;
  }
  const email = userRaw.includes('@') ? userRaw : `${userRaw}@${DASH_EMAIL_DOMAIN}`;
  errorEl.classList.add('hidden');
  btn.disabled = true;
  btn.textContent = 'Entrando...';
  try {
    // Sin sesión guardada: el terminal es compartido y nadie más debe poder entrar después
    const persistence =
      typeof firebase !== 'undefined' && firebase.auth && firebase.auth.Auth && firebase.auth.Auth.Persistence;
    if (persistence) await auth.setPersistence(persistence.NONE);
    await auth.signInWithEmailAndPassword(email, pass);
    closeDashLoginModal();
    showDashboardView();
  } catch (err) {
    errorEl.textContent = dashAuthErrorText(err);
    errorEl.classList.remove('hidden');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Entrar al Dashboard';
  }
}

function dashSignOut() {
  const auth = dashGetAuth();
  if (auth && auth.currentUser) auth.signOut().catch(() => {});
}

function dashLogout() {
  if (dashEdit && dashEdit.dirty && !confirm('Tienes cambios de horas sin guardar. ¿Salir igualmente?')) return;
  showTerminalView();
}

// --- Vista ---

function showDashboardView() {
  document.getElementById('terminal-section').classList.add('hidden');
  document.getElementById('admin-section').classList.add('hidden');
  document.getElementById('dashboard-section').classList.remove('hidden');
  document.getElementById('nav-terminal').classList.remove('active');
  document.getElementById('nav-admin').classList.remove('active');
  document.getElementById('nav-dashboard').classList.add('active');
  document.getElementById('dash-user').textContent = `Sesión: ${dashUserLabel()} · se cierra al salir`;
  if (!dashWeekMonday) dashWeekMonday = getMondayOfDate(new Date());
  window.scrollTo(0, 0);
  dashInitLogFilters();
  dashLoadWeek();
  dashLoadLog();
}

function dashHideView() {
  const wasVisible = dashIsVisible();
  document.getElementById('dashboard-section').classList.add('hidden');
  document.getElementById('nav-dashboard').classList.remove('active');
  if (wasVisible) {
    dashEdit = null;
    dashSignOut();
  }
}

function dashCurrentWeekId() {
  return getWeekId(getMondayOfDate(new Date()));
}

function dashWeekId() {
  return getWeekId(dashWeekMonday);
}

function dashIsCurrentWeek() {
  return dashWeekId() === dashCurrentWeekId();
}

function dashNavigateWeek(delta) {
  if (dashEdit && dashEdit.dirty && !confirm('Tienes cambios de horas sin guardar. ¿Cambiar de semana igualmente?')) return;
  const next = new Date(dashWeekMonday);
  next.setDate(next.getDate() + delta * 7);
  if (next > getMondayOfDate(new Date())) return;
  dashWeekMonday = next;
  dashEdit = null;
  dashLoadWeek();
}

function dashGoToCurrentWeek() {
  if (dashEdit && dashEdit.dirty && !confirm('Tienes cambios de horas sin guardar. ¿Cambiar de semana igualmente?')) return;
  dashWeekMonday = getMondayOfDate(new Date());
  dashEdit = null;
  dashLoadWeek();
}

function dashRefresh() {
  dashLoadWeek(true);
  dashLoadLog();
}

async function dashLoadWeek(fresh = false) {
  if (!activeRestaurant) return;
  const weekId = dashWeekId();
  document.getElementById('dash-title').textContent = getWeekRangeText(dashWeekMonday);
  document.getElementById('dash-week-pill').textContent = dashIsCurrentWeek() ? 'Semana actual' : 'Semana pasada';
  document.getElementById('dash-week-pill').classList.toggle('is-past', !dashIsCurrentWeek());
  document.getElementById('dash-next-btn').disabled = dashIsCurrentWeek();

  let rec = null;
  if (!fresh && dashIsCurrentWeek() && currentWeekRecord && (!currentWeekRecord.weekId || currentWeekRecord.weekId === weekId)) {
    rec = auditClone(currentWeekRecord);
  } else {
    rec = await auditReadWeek(activeRestaurant.id, weekId);
  }
  if (weekId !== dashWeekId()) return; // el usuario cambió de semana mientras cargaba
  dashRecord = rec || createEmptyWeekRecord(dashWeekMonday, []);

  const since = dashWeekMonday.getTime() - 24 * 3600 * 1000;
  const entries = await auditLoadEntries(activeRestaurant.id, since, 400);
  dashWeekEntries = entries.filter((e) => (e.weekIds || []).includes(weekId));
  dashRenderWeek();
}

// --- Cálculos ---

function dashDateOfDay(weekMonday, day) {
  const d = new Date(weekMonday);
  d.setDate(d.getDate() + DAYS_OF_WEEK.indexOf(day));
  return d;
}

function dashShortDate(d) {
  return d.toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', month: 'numeric' });
}

function dashMondayFromWeekId(weekId) {
  const [y, m, d] = String(weekId).split('-').map(Number);
  return new Date(y, m - 1, d);
}

function dashTodayName() {
  return DAYS_OF_WEEK[(new Date().getDay() + 6) % 7];
}

function dashNowMinutes() {
  const n = new Date();
  return n.getHours() * 60 + n.getMinutes();
}

// Minutos de un turno; si está abierto y es de hoy o ayer, cuenta hasta ahora
function dashLiveMinutes(shift, dateOfShift) {
  if (shift.out) return calculateDurationMinutes(shift.in, shift.out);
  const start = new Date(dateOfShift);
  const [h, m] = shift.in.split(':').map(Number);
  start.setHours(h, m, 0, 0);
  const diff = Math.floor((Date.now() - start.getTime()) / 60000);
  return diff > 0 && diff < 24 * 60 ? diff : 0;
}

function dashWorkerRows(rec) {
  const rows = [];
  const seen = new Set();
  const add = (id, name, wr, active) => {
    const key = String(id);
    if (seen.has(key)) return;
    seen.add(key);
    rows.push({ id: key, name: name || (wr && wr.name) || 'Trabajador', wr: wr || null, active });
  };
  (currentWorkers || []).forEach((w) => add(w.id, w.name, rec && rec.workers ? rec.workers[String(w.id)] : null, true));
  if (rec && rec.workers) {
    Object.keys(rec.workers).forEach((id) => add(id, rec.workers[id].name, rec.workers[id], false));
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }));
}

function dashWeekStats(rec) {
  const stats = { totalMin: 0, shifts: 0, open: 0, perWorker: [], perDay: {}, todayMin: 0, todayPunches: 0 };
  DAYS_OF_WEEK.forEach((d) => (stats.perDay[d] = 0));
  const today = dashIsCurrentWeek() ? dashTodayName() : null;
  dashWorkerRows(rec).forEach((row) => {
    let min = 0;
    const shifts = (row.wr && row.wr.shifts) || {};
    DAYS_OF_WEEK.forEach((day) => {
      (shifts[day] || []).forEach((s) => {
        if (!s || !s.in) return;
        stats.shifts++;
        if (!s.out) stats.open++;
        const m = s.out ? calculateDurationMinutes(s.in, s.out) : 0;
        min += m;
        stats.perDay[day] += m;
        if (day === today) {
          stats.todayMin += dashLiveMinutes(s, dashDateOfDay(dashWeekMonday, day));
          stats.todayPunches += s.out ? 2 : 1;
        }
      });
    });
    stats.totalMin += min;
    if (min > 0 || row.active) stats.perWorker.push({ id: row.id, name: row.name, minutes: min, active: row.active });
  });
  stats.perWorker.sort((a, b) => b.minutes - a.minutes);
  return stats;
}

// --- Render principal ---

function dashRenderWeek() {
  if (!dashRecord) return;
  const stats = dashWeekStats(dashRecord);
  dashRenderKpis(stats);
  dashRenderWorkersChart(stats);
  dashRenderDaysChart(stats);
  dashRenderAlerts();
  dashRenderActivity();
  dashRenderEditorPicker();
  if (!dashEdit || !dashEdit.dirty) dashOpenEditor(dashEdit ? dashEdit.workerId : null, true);
}

function dashKpi(label, value, sub, tone = '') {
  return `<div class="dash-kpi ${tone}">
    <span class="dash-kpi-label">${auditEscape(label)}</span>
    <strong class="dash-kpi-value">${auditEscape(value)}</strong>
    <span class="dash-kpi-sub">${sub}</span>
  </div>`;
}

function dashRenderKpis(stats) {
  const current = dashIsCurrentWeek();
  const working = current ? (currentWorkers || []).filter((w) => isWorkerWorking(w.id)) : [];
  const workingNames = working.map((w) => auditEscape(w.name.split(' ')[0])).slice(0, 3).join(', ');
  const withHours = stats.perWorker.filter((w) => w.minutes > 0).length;
  const manual = dashWeekEntries.filter((e) => e.type !== 'fallo_sistema').length;
  const fallos = dashWeekEntries.filter((e) => e.type === 'fallo_sistema').length;

  document.getElementById('dash-kpis').innerHTML = [
    dashKpi(
      'En turno ahora',
      current ? String(working.length) : '—',
      current ? (working.length ? workingNames + (working.length > 3 ? '…' : '') : 'Nadie fichado') : 'Solo en la semana actual',
      current && working.length ? 'is-live' : ''
    ),
    dashKpi(
      'Horas hoy',
      current ? formatDuration(stats.todayMin) : '—',
      current ? `${stats.todayPunches} fichajes hoy` : 'Solo en la semana actual'
    ),
    dashKpi(
      'Horas de la semana',
      formatDuration(stats.totalMin),
      withHours ? `Media ${formatDuration(Math.round(stats.totalMin / withHours))} por persona` : 'Sin horas todavía'
    ),
    dashKpi('Turnos', String(stats.shifts), stats.open ? `${stats.open} sin salida` : 'Todos cerrados'),
    dashKpi(
      'Borrados y cambios',
      String(manual + fallos),
      fallos
        ? `<span class="dash-text-danger">${fallos} posible${fallos > 1 ? 's' : ''} fallo${fallos > 1 ? 's' : ''}</span>`
        : `${manual} manual${manual === 1 ? '' : 'es'} · 0 fallos`,
      fallos ? 'is-danger' : ''
    )
  ].join('');
}

function dashRenderWorkersChart(stats) {
  const el = document.getElementById('dash-workers-chart');
  const rows = stats.perWorker;
  if (!rows.length) {
    el.innerHTML = '<p class="dash-empty">Todavía no hay trabajadores ni horas esta semana.</p>';
    return;
  }
  const max = Math.max(...rows.map((r) => r.minutes), 1);
  el.innerHTML = rows
    .map((r) => {
      const pct = Math.max(r.minutes ? 2 : 0, Math.round((r.minutes / max) * 100));
      const live = dashIsCurrentWeek() && r.active && isWorkerWorking(r.id);
      return `<button type="button" class="dash-bar-row" onclick="dashOpenEditor('${auditEscape(r.id)}')" title="Editar horas de ${auditEscape(r.name)}">
        <span class="dash-bar-name">${live ? '<span class="dash-live-dot" aria-label="En turno"></span>' : ''}${auditEscape(r.name)}${r.active ? '' : ' <em>(eliminado)</em>'}</span>
        <span class="dash-bar-track"><span class="dash-bar-fill" style="--w:${pct}%"></span></span>
        <span class="dash-bar-value">${formatDuration(r.minutes)}</span>
      </button>`;
    })
    .join('');
}

function dashCompact(min) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h}h ${String(m).padStart(2, '0')}` : `${h}h`;
}

function dashRenderDaysChart(stats) {
  const el = document.getElementById('dash-days-chart');
  const max = Math.max(...DAYS_OF_WEEK.map((d) => stats.perDay[d]), 1);
  const today = dashIsCurrentWeek() ? dashTodayName() : null;
  el.innerHTML = DAYS_OF_WEEK.map((day) => {
    const min = stats.perDay[day];
    const pct = Math.round((min / max) * 100);
    const date = dashDateOfDay(dashWeekMonday, day);
    return `<div class="dash-col ${day === today ? 'is-today' : ''}">
      <span class="dash-col-value">${min ? dashCompact(min) : '—'}</span>
      <span class="dash-col-track"><span class="dash-col-fill" style="--h:${pct}%"></span></span>
      <span class="dash-col-label">${day.slice(0, 3)}<small>${date.getDate()}</small></span>
    </div>`;
  }).join('');
}

function dashCollectAlerts() {
  const alerts = [];
  const rec = dashRecord;
  if (!rec || !rec.workers) return alerts;
  const now = Date.now();
  Object.keys(rec.workers).forEach((wid) => {
    const wr = rec.workers[wid];
    const shifts = wr.shifts || {};
    DAYS_OF_WEEK.forEach((day) => {
      const date = dashDateOfDay(dashWeekMonday, day);
      (shifts[day] || []).forEach((s) => {
        if (!s || !s.in) return;
        const label = `${auditEscape(wr.name)} · ${dashShortDate(date)}`;
        if (!s.out) {
          const start = new Date(date);
          const [h, m] = s.in.split(':').map(Number);
          start.setHours(h, m, 0, 0);
          const hours = Math.floor((now - start.getTime()) / 3600000);
          if (hours >= 12) {
            alerts.push({ tone: 'warn', wid, text: `${label}: entró a las ${s.in} y no ha fichado la salida (hace ${hours} h).` });
          }
          return;
        }
        const min = calculateDurationMinutes(s.in, s.out);
        if (min >= DASH_LONG_SHIFT_MIN) {
          alerts.push({ tone: 'warn', wid, text: `${label}: turno muy largo, ${s.in}–${s.out} (${formatDuration(min)}).` });
        } else if (min < DASH_SHORT_SHIFT_MIN) {
          alerts.push({ tone: 'info', wid, text: `${label}: turno de ${min} min (${s.in}–${s.out}). ¿Doble toque al fichar?` });
        }
      });
    });
  });
  const fallos = dashWeekEntries.filter((e) => e.type === 'fallo_sistema');
  fallos.forEach((e) => {
    alerts.unshift({
      tone: 'danger',
      wid: null,
      text: `${new Date(e.atMs).toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'short' })}: desaparecieron ${e.items.length} fichaje${e.items.length > 1 ? 's' : ''} sin borrado manual. Revisa el registro.`
    });
  });
  return alerts;
}

function dashRenderAlerts() {
  const el = document.getElementById('dash-alerts');
  const alerts = dashCollectAlerts();
  if (!alerts.length) {
    el.innerHTML = '<p class="dash-empty dash-ok">Todo en orden: sin turnos raros ni fallos esta semana.</p>';
    return;
  }
  el.innerHTML = `<ul class="dash-alert-list">${alerts
    .map(
      (a) => `<li class="dash-alert is-${a.tone}">
        <span>${a.text}</span>
        ${
          a.wid
            ? `<button type="button" class="btn btn-outline btn-sm" onclick="dashOpenEditor('${auditEscape(a.wid)}', false, true)">Corregir</button>`
            : `<button type="button" class="btn btn-outline btn-sm" onclick="dashScrollTo('dash-log-card')">Ver registro</button>`
        }
      </li>`
    )
    .join('')}</ul>`;
}

function dashRenderActivity() {
  const el = document.getElementById('dash-activity');
  if (!dashIsCurrentWeek()) {
    el.innerHTML = '<p class="dash-empty">La actividad en directo solo se muestra en la semana actual.</p>';
    return;
  }
  const today = dashTodayName();
  const events = [];
  Object.keys((dashRecord && dashRecord.workers) || {}).forEach((wid) => {
    const wr = dashRecord.workers[wid];
    ((wr.shifts || {})[today] || []).forEach((s) => {
      if (!s || !s.in) return;
      events.push({ time: s.in, kind: 'in', name: wr.name });
      if (s.out) events.push({ time: s.out, kind: 'out', name: wr.name });
    });
  });
  events.sort((a, b) => parseMinutes(b.time) - parseMinutes(a.time));
  if (!events.length) {
    el.innerHTML = '<p class="dash-empty">Hoy todavía no ha fichado nadie.</p>';
    return;
  }
  el.innerHTML = `<ul class="dash-activity-list">${events
    .map(
      (ev) => `<li>
        <span class="dash-activity-time">${ev.time}</span>
        <span class="dash-chip ${ev.kind === 'in' ? 'is-in' : 'is-out'}">${ev.kind === 'in' ? 'Entrada' : 'Salida'}</span>
        <span class="dash-activity-name">${auditEscape(ev.name)}</span>
      </li>`
    )
    .join('')}</ul>`;
}

function dashScrollTo(id) {
  const el = document.getElementById(id);
  if (!el) return;
  const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  el.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
}

// --- Editor de horas ---

function dashRenderEditorPicker() {
  const sel = document.getElementById('dash-edit-worker');
  const rows = dashWorkerRows(dashRecord);
  const current = dashEdit ? dashEdit.workerId : sel.value;
  sel.innerHTML =
    '<option value="">Elige un trabajador…</option>' +
    rows
      .map(
        (r) =>
          `<option value="${auditEscape(r.id)}">${auditEscape(r.name)}${r.active ? '' : ' (eliminado)'}</option>`
      )
      .join('');
  if (current && rows.some((r) => r.id === current)) sel.value = current;
}

function dashSelectEditWorker(workerId) {
  if (dashEdit && dashEdit.dirty && !confirm('Tienes cambios sin guardar. ¿Descartarlos?')) {
    document.getElementById('dash-edit-worker').value = dashEdit.workerId;
    return;
  }
  dashOpenEditor(workerId || null, true);
}

function dashShiftsOf(rec, workerId) {
  const wr = rec && rec.workers ? rec.workers[String(workerId)] : null;
  const out = {};
  DAYS_OF_WEEK.forEach((day) => {
    out[day] = ((wr && wr.shifts && wr.shifts[day]) || [])
      .filter((s) => s && s.in)
      .map((s, i) => ({ in: s.in, out: s.out || null, orig: i }));
  });
  return out;
}

function dashOpenEditor(workerId, silent = false, scroll = false) {
  if (!silent && dashEdit && dashEdit.dirty && dashEdit.workerId !== workerId) {
    if (!confirm('Tienes cambios sin guardar. ¿Descartarlos?')) return;
  }
  if (!workerId) {
    dashEdit = null;
  } else {
    const baseline = dashShiftsOf(dashRecord, workerId);
    dashEdit = { workerId: String(workerId), weekId: dashWeekId(), baseline, draft: auditClone(baseline), dirty: false };
  }
  document.getElementById('dash-edit-worker').value = dashEdit ? dashEdit.workerId : '';
  dashRenderEditor();
  if (!silent || scroll) dashScrollTo('dash-editor-card');
}

const DASH_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function dashValidTime(v) {
  return typeof v === 'string' && DASH_TIME_RE.test(v);
}

// "930" -> "09:30", "1745" -> "17:45"; deja escribir con o sin los dos puntos
function dashFormatTimeInput(raw) {
  const digits = String(raw || '').replace(/\D/g, '').slice(0, 4);
  if (digits.length <= 2) return digits;
  return `${digits.slice(0, 2)}:${digits.slice(2)}`;
}

function dashRowMinutesText(s) {
  if (dashValidTime(s.in) && dashValidTime(s.out)) return formatDuration(calculateDurationMinutes(s.in, s.out));
  if (dashValidTime(s.in) && !s.out) return 'En turno';
  return '—';
}

function dashDraftMinutes(shifts) {
  let total = 0;
  DAYS_OF_WEEK.forEach((day) =>
    (shifts[day] || []).forEach((s) => {
      if (dashValidTime(s.in) && dashValidTime(s.out)) total += calculateDurationMinutes(s.in, s.out);
    })
  );
  return total;
}

function dashSignedDuration(min) {
  if (!min) return '±0h 00m';
  return `${min > 0 ? '+' : '−'}${formatDuration(Math.abs(min))}`;
}

function dashRenderEditor() {
  const el = document.getElementById('dash-editor');
  if (!dashEdit) {
    el.innerHTML = '<p class="dash-empty">Elige un trabajador para ver y corregir sus fichajes de esta semana.</p>';
    return;
  }
  const { draft, baseline } = dashEdit;
  const today = dashIsCurrentWeek() ? dashTodayName() : null;
  const days = DAYS_OF_WEEK.map((day) => {
    const date = dashDateOfDay(dashWeekMonday, day);
    const rows = draft[day]
      .map(
        (s, i) => `<div class="dash-shift-row">
          <label class="dash-time"><span>Entrada</span>
            <input type="text" inputmode="numeric" maxlength="5" placeholder="hh:mm" autocomplete="off" value="${auditEscape(s.in || '')}" data-day="${day}" data-i="${i}" data-field="in" oninput="dashEditField(this)" aria-label="Entrada ${day}" required>
          </label>
          <label class="dash-time"><span>Salida</span>
            <input type="text" inputmode="numeric" maxlength="5" placeholder="hh:mm" autocomplete="off" value="${auditEscape(s.out || '')}" data-day="${day}" data-i="${i}" data-field="out" oninput="dashEditField(this)" aria-label="Salida ${day}">
          </label>
          <span class="dash-shift-total">${dashRowMinutesText(s)}</span>
          <button type="button" class="btn-danger-sm dash-shift-del" onclick="dashRemoveShift('${day}', ${i})" aria-label="Quitar fichaje" title="Quitar fichaje">${FLAT_TRASH_SVG}</button>
        </div>`
      )
      .join('');
    return `<div class="dash-day ${day === today ? 'is-today' : ''}">
      <div class="dash-day-head">
        <strong>${day}</strong><span>${date.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' })}</span>
      </div>
      <div class="dash-day-body">${rows || '<span class="dash-day-empty">Sin fichajes</span>'}</div>
      <button type="button" class="btn btn-ghost btn-sm dash-add-shift" onclick="dashAddShift('${day}')">+ Añadir fichaje</button>
    </div>`;
  }).join('');

  const before = dashDraftMinutes(baseline);
  const after = dashDraftMinutes(draft);
  el.innerHTML = `<div class="dash-days">${days}</div>
    <div class="dash-editor-foot">
      <div class="dash-editor-total">
        <span>Total de la semana</span>
        <strong>${formatDuration(after)}</strong>
        ${dashEdit.dirty ? `<span class="dash-delta ${after - before < 0 ? 'is-neg' : 'is-pos'}">${dashSignedDuration(after - before)} respecto a antes</span>` : ''}
      </div>
      <p id="dash-editor-error" class="error-text hidden"></p>
      <div class="dash-editor-actions">
        <button type="button" class="btn btn-secondary" onclick="dashDiscardEdits()" ${dashEdit.dirty ? '' : 'disabled'}>Descartar</button>
        <button type="button" class="btn btn-primary" id="dash-save-btn" onclick="dashSaveEdits()" ${dashEdit.dirty ? '' : 'disabled'}>Guardar cambios</button>
      </div>
    </div>`;
}

function dashMarkDirty() {
  dashEdit.dirty = JSON.stringify(dashEdit.draft) !== JSON.stringify(dashEdit.baseline);
}

function dashEditField(input) {
  if (!dashEdit) return;
  const s = dashEdit.draft[input.dataset.day][Number(input.dataset.i)];
  if (!s) return;
  const formatted = dashFormatTimeInput(input.value);
  if (formatted !== input.value) input.value = formatted;
  s[input.dataset.field] = formatted || null;
  input.classList.toggle('is-invalid', formatted.length === 5 && !dashValidTime(formatted));
  dashMarkDirty();
  // Actualizar solo el total de la fila y el pie, sin perder el foco del campo
  const row = input.closest('.dash-shift-row');
  row.querySelector('.dash-shift-total').textContent = dashRowMinutesText(s);
  const foot = document.querySelector('#dash-editor .dash-editor-foot');
  const before = dashDraftMinutes(dashEdit.baseline);
  const after = dashDraftMinutes(dashEdit.draft);
  foot.querySelector('.dash-editor-total strong').textContent = formatDuration(after);
  let delta = foot.querySelector('.dash-delta');
  if (dashEdit.dirty) {
    if (!delta) {
      delta = document.createElement('span');
      foot.querySelector('.dash-editor-total').appendChild(delta);
    }
    delta.className = `dash-delta ${after - before < 0 ? 'is-neg' : 'is-pos'}`;
    delta.textContent = `${dashSignedDuration(after - before)} respecto a antes`;
  } else if (delta) {
    delta.remove();
  }
  foot.querySelectorAll('.dash-editor-actions .btn').forEach((b) => (b.disabled = !dashEdit.dirty));
}

function dashAddShift(day) {
  if (!dashEdit) return;
  dashEdit.draft[day].push({ in: null, out: null, orig: null });
  dashMarkDirty();
  dashRenderEditor();
  const inputs = document.querySelectorAll(`#dash-editor input[data-day="${day}"][data-field="in"]`);
  if (inputs.length) inputs[inputs.length - 1].focus();
}

function dashRemoveShift(day, i) {
  if (!dashEdit) return;
  dashEdit.draft[day].splice(i, 1);
  dashMarkDirty();
  dashRenderEditor();
}

function dashDiscardEdits() {
  if (!dashEdit) return;
  dashEdit.draft = auditClone(dashEdit.baseline);
  dashEdit.dirty = false;
  dashRenderEditor();
}

function dashEditorError(msg) {
  const el = document.getElementById('dash-editor-error');
  el.textContent = msg;
  el.classList.remove('hidden');
}

// Compara antes/después de un trabajador y devuelve los cambios para el registro
function dashEditItems(baseline, draft, workerId, workerName, weekId) {
  const items = [];
  DAYS_OF_WEEK.forEach((day) => {
    const seen = {};
    const keys = baseline[day].map((s) => {
      seen[s.in] = (seen[s.in] || 0) + 1;
      return `${weekId}|${workerId}|${day}|${s.in}|${seen[s.in]}`;
    });
    const base = { weekId, workerId, workerName, day };
    baseline[day].forEach((b, idx) => {
      const d = draft[day].find((x) => x.orig === b.orig);
      const minutes = b.out ? calculateDurationMinutes(b.in, b.out) : 0;
      if (!d) {
        items.push({ ...base, key: keys[idx], kind: 'borrado', in: b.in, out: b.out, minutes });
      } else if (d.in !== b.in || (d.out || null) !== (b.out || null)) {
        items.push({
          ...base,
          key: keys[idx],
          kind: 'cambio',
          in: b.in,
          out: b.out,
          minutes,
          newIn: d.in,
          newOut: d.out || null,
          newMinutes: d.out ? calculateDurationMinutes(d.in, d.out) : 0
        });
      }
    });
    draft[day]
      .filter((d) => d.orig === null)
      .forEach((d) =>
        items.push({
          ...base,
          key: `${weekId}|${workerId}|${day}|${d.in}|nuevo`,
          kind: 'nuevo',
          in: null,
          out: null,
          minutes: 0,
          newIn: d.in,
          newOut: d.out || null,
          newMinutes: d.out ? calculateDurationMinutes(d.in, d.out) : 0
        })
      );
  });
  return items;
}

function dashNormalize(shifts) {
  const out = {};
  DAYS_OF_WEEK.forEach((day) => {
    out[day] = (shifts[day] || []).map((s) => ({ in: s.in, out: s.out || null }));
  });
  return out;
}

async function dashSaveEdits() {
  if (!dashEdit || !dashEdit.dirty || !activeRestaurant) return;
  const { workerId, weekId, baseline, draft } = dashEdit;

  for (const day of DAYS_OF_WEEK) {
    for (const s of draft[day]) {
      if (!dashValidTime(s.in)) return dashEditorError(`Revisa la hora de entrada del ${day.toLowerCase()} (formato 09:30).`);
      if (s.out && !dashValidTime(s.out)) return dashEditorError(`Revisa la hora de salida del ${day.toLowerCase()} (formato 17:45).`);
      if (s.out && s.out === s.in) return dashEditorError(`La entrada y la salida del ${day.toLowerCase()} son iguales.`);
    }
  }

  const btn = document.getElementById('dash-save-btn');
  btn.disabled = true;
  btn.textContent = 'Guardando...';
  try {
    const monday = dashMondayFromWeekId(weekId);
    const fresh = (await auditReadWeek(activeRestaurant.id, weekId)) || createEmptyWeekRecord(monday, []);
    if (!fresh.workers) fresh.workers = {};
    if (!fresh.weekId) fresh.weekId = weekId;

    // ¿Alguien fichó o borró algo de este trabajador mientras se editaba?
    const freshShifts = dashShiftsOf(fresh, workerId);
    if (JSON.stringify(dashNormalize(freshShifts)) !== JSON.stringify(dashNormalize(baseline))) {
      dashRecord = fresh;
      dashEdit.baseline = freshShifts;
      dashEditorError('Los fichajes de este trabajador han cambiado mientras editabas. Revisa los datos nuevos y vuelve a guardar.');
      btn.textContent = 'Guardar cambios';
      btn.disabled = false;
      dashMarkDirty();
      return;
    }

    const worker = (currentWorkers || []).find((w) => String(w.id) === workerId);
    const prevWr = fresh.workers[workerId];
    const workerName = (worker && worker.name) || (prevWr && prevWr.name) || 'Trabajador';
    const wr = prevWr || {
      id: worker ? worker.id : workerId,
      name: workerName,
      role: worker ? worker.role : 'Personal'
    };
    wr.shifts = dashNormalize(draft);
    wr.totalMinutes = calculateTotalMinutesForWorker(wr);
    wr.formattedTotal = formatDuration(wr.totalMinutes);
    fresh.workers[workerId] = wr;
    let grand = 0;
    Object.values(fresh.workers).forEach((w) => (grand += w.totalMinutes || 0));
    fresh.grandTotalMinutes = grand;
    fresh.grandTotalFormatted = formatDuration(grand);
    fresh.updatedAt = new Date().toISOString();

    const items = dashEditItems(baseline, draft, workerId, workerName, weekId);
    await dbPersistWeekRecord(activeRestaurant.id, weekId, fresh);

    // Reflejar al momento en el terminal y en el Control Semanal
    if (currentWeekRecord && (currentWeekRecord.weekId || dashCurrentWeekId()) === weekId) currentWeekRecord = fresh;
    if (typeof previousWeekRecord !== 'undefined' && previousWeekRecord && previousWeekRecord.weekId === weekId) {
      previousWeekRecord = fresh;
    }
    if (selectedWeekMonday && getWeekId(selectedWeekMonday) === weekId) selectedWeekRecord = fresh;
    renderTerminalWorkers();

    const delta = dashDraftMinutes(draft) - dashDraftMinutes(baseline);
    await auditWrite(activeRestaurant.id, {
      type: 'edicion_manual',
      action: `Edición de horas de ${workerName}`,
      source: `Dashboard (${dashUserLabel() || 'administrador'})`,
      weekIds: [weekId],
      note: `Total semanal: ${formatDuration(dashDraftMinutes(baseline))} → ${formatDuration(dashDraftMinutes(draft))} (${dashSignedDuration(delta)})`,
      items,
      totalMinutes: auditItemsMinutes(items),
      deltaMinutes: delta
    });

    showToast(`Horas de ${workerName} guardadas (${dashSignedDuration(delta)}).`);
    dashRecord = fresh;
    dashEdit = null;
    dashOpenEditor(workerId, true);
    await dashLoadWeek();
    dashLoadLog();
  } catch (err) {
    console.error(err);
    dashEditorError('No se pudieron guardar los cambios. Revisa la conexión y vuelve a intentarlo.');
    btn.textContent = 'Guardar cambios';
    btn.disabled = false;
  }
}

// --- Registro de borrados y cambios ---

function dashDateInputValue(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function dashInitLogFilters() {
  const from = document.getElementById('dash-log-from');
  const to = document.getElementById('dash-log-to');
  if (!from.value) {
    const d = new Date();
    d.setDate(d.getDate() - DASH_LOG_DAYS_DEFAULT);
    from.value = dashDateInputValue(d);
  }
  if (!to.value) to.value = dashDateInputValue(new Date());
}

async function dashLoadLog() {
  if (!activeRestaurant) return;
  const fromVal = document.getElementById('dash-log-from').value;
  const fromMs = fromVal ? new Date(`${fromVal}T00:00:00`).getTime() : 0;
  document.getElementById('dash-log').innerHTML = '<p class="dash-empty">Cargando registro…</p>';
  dashLogEntries = await auditLoadEntries(activeRestaurant.id, fromMs, 500);
  dashRenderLogWorkerFilter();
  dashRenderLog();
}

function dashRenderLogWorkerFilter() {
  const sel = document.getElementById('dash-log-worker');
  const current = sel.value;
  const names = {};
  (currentWorkers || []).forEach((w) => (names[String(w.id)] = w.name));
  dashLogEntries.forEach((e) => (e.items || []).forEach((it) => (names[it.workerId] = names[it.workerId] || it.workerName)));
  sel.innerHTML =
    '<option value="">Todos</option>' +
    Object.keys(names)
      .sort((a, b) => String(names[a]).localeCompare(String(names[b]), 'es', { sensitivity: 'base' }))
      .map((id) => `<option value="${auditEscape(id)}">${auditEscape(names[id])}</option>`)
      .join('');
  if (names[current]) sel.value = current;
}

function dashFilteredLog() {
  const type = document.getElementById('dash-log-type').value;
  const worker = document.getElementById('dash-log-worker').value;
  const toVal = document.getElementById('dash-log-to').value;
  const toMs = toVal ? new Date(`${toVal}T23:59:59`).getTime() : Infinity;
  return dashLogEntries.filter(
    (e) =>
      e.atMs <= toMs &&
      (!type || e.type === type) &&
      (!worker || (e.items || []).some((it) => String(it.workerId) === worker))
  );
}

function dashItemText(it) {
  const date = dashDateOfDay(dashMondayFromWeekId(it.weekId), it.day);
  const when = `${auditEscape(it.workerName)} · ${dashShortDate(date)}`;
  const range = (a, b) => `${a || '?'}–${b || 'sin salida'}`;
  if (it.kind === 'borrado') {
    return `${when}: <s>${range(it.in, it.out)}</s> <b>${it.minutes ? '−' + formatDuration(it.minutes) : ''}</b>`;
  }
  if (it.kind === 'nuevo') {
    return `${when}: añadido ${range(it.newIn, it.newOut)} <b>${it.newMinutes ? '+' + formatDuration(it.newMinutes) : ''}</b>`;
  }
  const diff = (it.newMinutes || 0) - (it.minutes || 0);
  return `${when}: ${range(it.in, it.out)} → ${range(it.newIn, it.newOut)} <b>${diff ? dashSignedDuration(diff) : ''}</b>`;
}

function dashEntryMinutes(e) {
  if (e.type === 'edicion_manual' && typeof e.deltaMinutes === 'number') return dashSignedDuration(e.deltaMinutes);
  return e.totalMinutes ? `−${formatDuration(e.totalMinutes)}` : '0h 00m';
}

function dashPlural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

function dashRenderLog() {
  const list = dashFilteredLog();
  const summary = document.getElementById('dash-log-summary');
  const count = (t) => list.filter((e) => e.type === t).length;
  const removed = list
    .filter((e) => e.type !== 'edicion_manual')
    .reduce((acc, e) => acc + (e.totalMinutes || 0), 0);
  summary.innerHTML = `
    <span class="dash-chip">${list.length} registro${list.length === 1 ? '' : 's'}</span>
    <span class="dash-chip is-manual">${dashPlural(count('borrado_manual'), 'borrado manual', 'borrados manuales')}</span>
    <span class="dash-chip is-edit">${dashPlural(count('edicion_manual'), 'edición', 'ediciones')}</span>
    <span class="dash-chip is-fail">${dashPlural(count('fallo_sistema'), 'posible fallo', 'posibles fallos')}</span>
    <span class="dash-chip">Horas borradas: <b>${formatDuration(removed)}</b></span>`;

  const el = document.getElementById('dash-log');
  if (!list.length) {
    el.innerHTML =
      '<p class="dash-empty">No hay borrados ni cambios en estas fechas. Se registra todo lo que pase a partir de hoy.</p>';
    return;
  }
  el.innerHTML = `<div class="table-responsive"><table class="dash-log-table">
    <thead><tr><th>Fecha y hora</th><th>Tipo</th><th>Qué pasó</th><th>Fichajes afectados</th><th>Horas</th><th>Quién / dispositivo</th></tr></thead>
    <tbody>${list
      .map((e) => {
        const d = new Date(e.atMs);
        const items = (e.items || []).map((it) => `<li>${dashItemText(it)}</li>`).join('');
        return `<tr class="dash-log-row is-${e.type}">
          <td data-label="Fecha y hora" class="dash-num"><div><b>${d.toLocaleDateString('es-ES')}</b> ${d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</div></td>
          <td data-label="Tipo"><div><span class="dash-type is-${e.type}">${AUDIT_TYPES[e.type] || auditEscape(e.type)}</span></div></td>
          <td data-label="Qué pasó"><div>${auditEscape(e.action)}${e.note ? `<small class="dash-note">${auditEscape(e.note)}</small>` : ''}</div></td>
          <td data-label="Fichajes"><div><ul class="dash-items">${items}</ul></div></td>
          <td data-label="Horas" class="dash-num"><div>${dashEntryMinutes(e)}</div></td>
          <td data-label="Quién"><div>${auditEscape(e.source || '')}<small class="dash-note">${auditEscape((e.device && e.device.label) || '')}</small></div></td>
        </tr>`;
      })
      .join('')}</tbody></table></div>`;
}

function dashCsvCell(v) {
  const s = String(v == null ? '' : v);
  return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function dashExportLogCsv() {
  const list = dashFilteredLog();
  const lines = [
    ['Fecha', 'Hora', 'Tipo', 'Acción', 'Trabajador', 'Día', 'Antes', 'Después', 'Minutos', 'Origen', 'Dispositivo', 'Nota'].join(';')
  ];
  list.forEach((e) => {
    const d = new Date(e.atMs);
    (e.items || []).forEach((it) => {
      const date = dashDateOfDay(dashMondayFromWeekId(it.weekId), it.day).toLocaleDateString('es-ES');
      const minutes = it.kind === 'borrado' ? -(it.minutes || 0) : (it.newMinutes || 0) - (it.minutes || 0);
      lines.push(
        [
          d.toLocaleDateString('es-ES'),
          d.toLocaleTimeString('es-ES'),
          AUDIT_TYPES[e.type] || e.type,
          e.action,
          it.workerName,
          `${it.day} ${date}`,
          it.in ? `${it.in}-${it.out || ''}` : '',
          it.kind === 'borrado' ? '' : `${it.newIn || ''}-${it.newOut || ''}`,
          minutes,
          e.source,
          e.device && e.device.label,
          e.note
        ]
          .map(dashCsvCell)
          .join(';')
      );
    });
  });
  const blob = new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `registro-borrados-${dashDateInputValue(new Date())}.csv`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 500);
}

// --- Enganches con las vistas existentes (sin tocar main.js ni auth.js) ---

(function dashHookViews() {
  const wrap = (name, before, after) => {
    const original = window[name];
    if (typeof original !== 'function' || original.__dashHooked) return;
    const wrapped = function (...args) {
      if (before) before(args);
      const res = original.apply(this, args);
      if (after) after(args);
      return res;
    };
    wrapped.__dashHooked = true;
    window[name] = wrapped;
  };
  wrap('showTerminalView', () => dashHideView());
  wrap('showAdminView', () => dashHideView());
  wrap('logoutRestaurant', () => {
    dashHideView();
    dashSignOut();
  });
  // Los fichajes en directo refrescan el dashboard si está abierto en la semana actual
  wrap('renderTerminalWorkers', null, () => {
    if (!dashIsVisible() || !dashIsCurrentWeek()) return;
    clearTimeout(dashRefreshTimer);
    dashRefreshTimer = setTimeout(() => {
      if (dashIsVisible() && dashIsCurrentWeek() && currentWeekRecord) {
        dashRecord = auditClone(currentWeekRecord);
        dashRenderWeek();
      }
    }, 600);
  });
})();
