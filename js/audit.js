// =============================================================================
// GASTROTIME - REGISTRO DE BORRADOS, EDICIONES Y POSIBLES FALLOS (AUDITORÍA)
// -----------------------------------------------------------------------------
// No cambia la lógica de db.js: envuelve las funciones de borrado para anotar
// qué se borró, cuándo y desde qué dispositivo, y vigila las semanas en tiempo
// real para detectar fichajes que desaparecen sin un borrado manual.
// Firestore: restaurants/{id}/audit_log/{entrada}   (colección nueva)
// Local:     gastrotime_audit_log_v1                 (clave nueva)
// =============================================================================

const AUDIT_LOCAL_KEY = 'gastrotime_audit_log_v1';
const AUDIT_DEVICE_KEY = 'gastrotime_device_id_v1';
const AUDIT_SNAPSHOT_KEY = 'gastrotime_audit_snapshot_v1';
const AUDIT_LOCAL_MAX = 500;
const AUDIT_GRACE_MS = 20000; // espera antes de decidir que una pérdida es un fallo
const AUDIT_MATCH_WINDOW_MS = 15 * 60 * 1000; // borrados manuales que pueden explicar una pérdida

const AUDIT_TYPES = {
  borrado_manual: 'Borrado manual',
  edicion_manual: 'Edición manual',
  fallo_sistema: 'Posible fallo del sistema'
};

// Origen de la acción en curso (el dashboard lo cambia mientras guarda)
let auditCurrentSource = 'Control Semanal (PIN de administrador)';

let auditWatch = { restaurantId: null, unsubs: [], snapshots: {} };

// --- Utilidades ---

function auditEscape(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function auditClone(obj) {
  return obj ? JSON.parse(JSON.stringify(obj)) : null;
}

function auditHash(text) {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

function auditDescribeUA() {
  const ua = navigator.userAgent || '';
  let os = 'Ordenador';
  if (/iPhone/.test(ua)) os = 'iPhone';
  else if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) os = 'iPad';
  else if (/Android/.test(ua)) os = /Mobile/.test(ua) ? 'Móvil Android' : 'Tablet Android';
  else if (/Windows/.test(ua)) os = 'PC Windows';
  else if (/Macintosh/.test(ua)) os = 'Mac';
  else if (/Linux/.test(ua)) os = 'Linux';
  let browser = '';
  if (/Edg\//.test(ua)) browser = 'Edge';
  else if (/SamsungBrowser/.test(ua)) browser = 'Samsung Internet';
  else if (/Firefox|FxiOS/.test(ua)) browser = 'Firefox';
  else if (/Chrome|CriOS/.test(ua)) browser = 'Chrome';
  else if (/Safari/.test(ua)) browser = 'Safari';
  return browser ? `${os} · ${browser}` : os;
}

function auditDeviceInfo() {
  let id = localStorage.getItem(AUDIT_DEVICE_KEY);
  if (!id) {
    id = Math.random().toString(36).slice(2, 8).toUpperCase();
    localStorage.setItem(AUDIT_DEVICE_KEY, id);
  }
  const isStation = typeof isPrintStation === 'function' && isPrintStation();
  return { id, label: `${auditDescribeUA()} · #${id}${isStation ? ' (PC de impresión)' : ''}` };
}

function auditShiftMinutes(shift) {
  return shift && shift.in && shift.out ? calculateDurationMinutes(shift.in, shift.out) : 0;
}

/**
 * Convierte un registro semanal en un mapa clave -> fichaje.
 * La clave identifica el fichaje por semana, trabajador, día y hora de entrada.
 */
function auditFlattenRecord(record, weekId) {
  const map = {};
  if (!record || !record.workers) return map;
  Object.keys(record.workers).forEach((wid) => {
    const wr = record.workers[wid] || {};
    const shifts = wr.shifts || {};
    DAYS_OF_WEEK.forEach((day) => {
      const seen = {};
      (shifts[day] || []).forEach((s) => {
        if (!s || !s.in) return;
        seen[s.in] = (seen[s.in] || 0) + 1;
        const key = `${weekId}|${wid}|${day}|${s.in}|${seen[s.in]}`;
        map[key] = {
          key,
          weekId,
          workerId: String(wid),
          workerName: wr.name || 'Trabajador',
          day,
          in: s.in,
          out: s.out || null,
          minutes: auditShiftMinutes(s)
        };
      });
    });
  });
  return map;
}

/**
 * Fichajes que se han perdido entre dos versiones: los que ya no están y los
 * que tenían salida y ahora la tienen distinta o vacía.
 */
function auditLostShifts(beforeMap, afterMap) {
  const lost = [];
  Object.keys(beforeMap).forEach((key) => {
    const b = beforeMap[key];
    const a = afterMap[key];
    if (!a) {
      lost.push({ ...b, kind: 'borrado' });
    } else if (b.out && a.out !== b.out) {
      lost.push({ ...b, kind: 'cambio', newIn: a.in, newOut: a.out, newMinutes: a.minutes });
    }
  });
  return lost;
}

async function auditReadWeek(restaurantId, weekId) {
  if (!restaurantId || !weekId) return null;
  if (isUsingFirebase()) {
    try {
      const snap = await getFirestoreDb()
        .collection('restaurants')
        .doc(restaurantId)
        .collection('weekly_records')
        .doc(weekId)
        .get();
      return snap.exists ? auditClone(snap.data()) : null;
    } catch (err) {
      console.warn('Auditoría: no se pudo leer la semana', err);
    }
  }
  const all = getLocalRestaurants();
  const rec = all[restaurantId] && all[restaurantId].weeklyRecords && all[restaurantId].weeklyRecords[weekId];
  return auditClone(rec || null);
}

// --- Escritura y lectura del registro ---

function auditLocalAll() {
  try {
    return JSON.parse(localStorage.getItem(AUDIT_LOCAL_KEY) || '{}');
  } catch (_) {
    return {};
  }
}

function auditSaveLocal(restaurantId, entry) {
  const all = auditLocalAll();
  const list = all[restaurantId] || [];
  if (!list.some((e) => e.id === entry.id)) list.unshift(entry);
  all[restaurantId] = list.slice(0, AUDIT_LOCAL_MAX);
  localStorage.setItem(AUDIT_LOCAL_KEY, JSON.stringify(all));
}

/**
 * Guarda una entrada del registro. Si se pasa fixedId, la entrada es única
 * (varios dispositivos pueden detectar el mismo fallo y solo cuenta una vez).
 */
async function auditWrite(restaurantId, entry, fixedId = null) {
  if (!restaurantId || !entry || !entry.items || entry.items.length === 0) return null;
  const now = new Date();
  const full = auditClone({
    ...entry,
    id: fixedId || `${now.getTime()}-${Math.random().toString(36).slice(2, 8)}`,
    at: now.toISOString(),
    atMs: now.getTime(),
    device: auditDeviceInfo(),
    restaurantId
  });

  if (isUsingFirebase()) {
    try {
      const ref = getFirestoreDb()
        .collection('restaurants')
        .doc(restaurantId)
        .collection('audit_log')
        .doc(full.id);
      if (fixedId) {
        const existing = await ref.get();
        if (existing.exists) return existing.data();
      }
      await ref.set(full);
      return full;
    } catch (err) {
      // Si otro dispositivo ya creó la misma entrada, las reglas impiden sobrescribirla
      if (fixedId && err && err.code === 'permission-denied') return null;
      console.warn('Auditoría: se guarda en este dispositivo', err);
    }
  }
  auditSaveLocal(restaurantId, full);
  return full;
}

/**
 * Lee el registro desde una fecha (ms). Devuelve las entradas más recientes primero.
 */
async function auditLoadEntries(restaurantId, sinceMs = 0, limit = 400) {
  let entries = [];
  if (isUsingFirebase()) {
    try {
      const snap = await getFirestoreDb()
        .collection('restaurants')
        .doc(restaurantId)
        .collection('audit_log')
        .where('atMs', '>=', sinceMs)
        .orderBy('atMs', 'desc')
        .limit(limit)
        .get();
      snap.forEach((doc) => entries.push({ ...doc.data(), id: doc.id }));
    } catch (err) {
      console.warn('Auditoría: no se pudo leer el registro en la nube', err);
    }
  }
  const local = (auditLocalAll()[restaurantId] || []).filter((e) => e.atMs >= sinceMs);
  const ids = new Set(entries.map((e) => e.id));
  local.forEach((e) => {
    if (!ids.has(e.id)) entries.push(e);
  });
  entries.sort((a, b) => b.atMs - a.atMs);
  return entries.slice(0, limit);
}

function auditItemsMinutes(items) {
  return items.reduce((acc, it) => {
    if (it.kind === 'borrado') return acc + (it.minutes || 0);
    if (it.kind === 'cambio') return acc + Math.max(0, (it.minutes || 0) - (it.newMinutes || 0));
    return acc;
  }, 0);
}

// --- Envolver los borrados manuales del Control Semanal ---

function auditWrapDeletion(fnName, action, getWeekIds, getNote) {
  const original = window[fnName];
  if (typeof original !== 'function' || original.__audited) return;
  const wrapped = async function (...args) {
    const restaurantId = args[0];
    const weekIds = [...new Set((getWeekIds(args) || []).filter(Boolean))];
    const before = {};
    for (const wId of weekIds) before[wId] = await auditReadWeek(restaurantId, wId);

    const result = await original.apply(this, args);

    try {
      const items = [];
      for (const wId of weekIds) {
        if (!before[wId]) continue;
        const after = await auditReadWeek(restaurantId, wId);
        items.push(...auditLostShifts(auditFlattenRecord(before[wId], wId), auditFlattenRecord(after, wId)));
      }
      if (items.length) {
        await auditWrite(restaurantId, {
          type: 'borrado_manual',
          action,
          source: auditCurrentSource,
          weekIds,
          note: getNote ? getNote(args, before) : '',
          items,
          totalMinutes: auditItemsMinutes(items)
        });
      }
    } catch (err) {
      console.warn('Auditoría: no se pudo anotar el borrado', err);
    }
    return result;
  };
  wrapped.__audited = true;
  window[fnName] = wrapped;
}

function auditWorkerNameFrom(before, workerId) {
  const w = (currentWorkers || []).find((x) => String(x.id) === String(workerId));
  if (w) return w.name;
  for (const rec of Object.values(before || {})) {
    if (rec && rec.workers && rec.workers[workerId]) return rec.workers[workerId].name;
  }
  return '';
}

function auditInstallWrappers() {
  auditWrapDeletion('dbDeleteShift', 'Borrar un fichaje', (a) => [a[1]]);
  auditWrapDeletion('dbClearWorkerWeekHours', 'Borrar las horas de un trabajador', (a) => [a[1]]);
  auditWrapDeletion('dbClearSelectedWorkersWeekHours', 'Borrar las horas de trabajadores seleccionados', (a) => [a[1]]);
  auditWrapDeletion('dbClearAllWeekHours', 'Borrar todas las horas de la semana', (a) => [a[1]]);
  auditWrapDeletion('dbDeleteHistoricalWeek', 'Borrar la semana completa', (a) => [a[1]]);
  auditWrapDeletion(
    'dbDeleteWorker',
    'Eliminar un trabajador (y sus horas)',
    () => {
      const ids = [getWeekId(getMondayOfDate(new Date()))];
      if (typeof selectedWeekMonday !== 'undefined' && selectedWeekMonday) ids.push(getWeekId(selectedWeekMonday));
      return ids;
    },
    (a, before) => {
      const name = auditWorkerNameFrom(before, String(a[1]));
      return name ? `Trabajador eliminado: ${name}` : '';
    }
  );
}

// --- Detector de fichajes que desaparecen sin borrado manual ---

function auditStoredSnapshots() {
  try {
    return JSON.parse(localStorage.getItem(AUDIT_SNAPSHOT_KEY) || '{}');
  } catch (_) {
    return {};
  }
}

function auditStoreSnapshot(restaurantId, weekId, map) {
  const all = auditStoredSnapshots();
  const key = `${restaurantId}|${weekId}`;
  all[key] = { savedAt: Date.now(), map };
  // Quedarse con las últimas 6 semanas vigiladas
  const keys = Object.keys(all).sort((a, b) => all[b].savedAt - all[a].savedAt);
  keys.slice(6).forEach((k) => delete all[k]);
  try {
    localStorage.setItem(AUDIT_SNAPSHOT_KEY, JSON.stringify(all));
  } catch (_) {}
}

function auditStopWatcher() {
  auditWatch.unsubs.forEach((u) => {
    try {
      u();
    } catch (_) {}
  });
  auditWatch = { restaurantId: null, unsubs: [], snapshots: {} };
}

function auditStartWatcher(restaurantId) {
  auditStopWatcher();
  if (!restaurantId || !isUsingFirebase()) return;
  auditWatch.restaurantId = restaurantId;
  const weeksRef = getFirestoreDb().collection('restaurants').doc(restaurantId).collection('weekly_records');
  const monday = getMondayOfDate(new Date());
  const prev = new Date(monday);
  prev.setDate(prev.getDate() - 7);
  [getWeekId(monday), getWeekId(prev)].forEach((weekId) => {
    const unsub = weeksRef.doc(weekId).onSnapshot(
      (doc) => auditOnWeekSnapshot(restaurantId, weekId, doc.exists ? doc.data() : null),
      (err) => console.warn('Auditoría: error vigilando la semana', err)
    );
    auditWatch.unsubs.push(unsub);
  });
}

function auditOnWeekSnapshot(restaurantId, weekId, data) {
  const now = auditFlattenRecord(data, weekId);
  let prev = auditWatch.snapshots[weekId];
  // Si la comparación es con lo que vio este dispositivo la última vez que estuvo
  // abierto, cualquier borrado manual desde entonces puede explicar la pérdida.
  let sinceMs = Date.now() - AUDIT_MATCH_WINDOW_MS;
  if (!prev) {
    const stored = auditStoredSnapshots()[`${restaurantId}|${weekId}`];
    prev = stored ? stored.map : null;
    if (stored) sinceMs = Math.min(sinceMs, stored.savedAt - 60000);
  }
  auditWatch.snapshots[weekId] = now;
  auditStoreSnapshot(restaurantId, weekId, now);
  if (!prev) return;
  const lost = auditLostShifts(prev, now);
  if (lost.length) setTimeout(() => auditVerifyLosses(restaurantId, weekId, lost, sinceMs), AUDIT_GRACE_MS);
}

/**
 * Pasado un margen, comprueba si las pérdidas siguen ahí y si algún borrado o
 * edición manual (de cualquier dispositivo) las explica. Las que no, se anotan.
 */
async function auditVerifyLosses(restaurantId, weekId, lost, sinceMs) {
  if (auditWatch.restaurantId !== restaurantId) return;
  try {
    const current = auditFlattenRecord(await auditReadWeek(restaurantId, weekId), weekId);
    const stillLost = auditLostShifts(
      Object.fromEntries(lost.map((l) => [l.key, l])),
      current
    );
    if (!stillLost.length) return;

    const recent = await auditLoadEntries(restaurantId, sinceMs, 400);
    const explained = new Set();
    recent
      .filter((e) => e.type !== 'fallo_sistema')
      .forEach((e) => (e.items || []).forEach((it) => explained.add(it.key)));
    const unexplained = stillLost.filter((l) => !explained.has(l.key));
    if (!unexplained.length) return;

    const fixedId = `fallo-${weekId}-${auditHash(unexplained.map((u) => `${u.key}>${u.out}`).sort().join(','))}`;
    await auditWrite(
      restaurantId,
      {
        type: 'fallo_sistema',
        action: 'Fichajes desaparecidos sin borrado manual',
        source: 'Detector automático',
        weekIds: [weekId],
        note:
          'Nadie los borró desde el Control Semanal ni desde el Dashboard. Causa más probable: un dispositivo con datos antiguos guardó la semana encima, o se perdió la conexión al guardar.',
        items: unexplained,
        totalMinutes: auditItemsMinutes(unexplained)
      },
      fixedId
    );
  } catch (err) {
    console.warn('Auditoría: no se pudo comprobar la pérdida', err);
  }
}

// --- Enganches con el arranque y cierre de la app (sin tocar main.js) ---

function auditHookListeners() {
  const wrap = (name, after) => {
    const original = window[name];
    if (typeof original !== 'function' || original.__auditHooked) return;
    const wrapped = function (...args) {
      const res = original.apply(this, args);
      try {
        after(args);
      } catch (err) {
        console.warn('Auditoría:', err);
      }
      return res;
    };
    wrapped.__auditHooked = true;
    window[name] = wrapped;
  };
  wrap('setupFirestoreListeners', (a) => auditStartWatcher(a[0]));
  wrap('resubscribeWeekListeners', (a) => auditStartWatcher(a[0]));
  wrap('teardownFirestoreListeners', () => auditStopWatcher());
}

auditInstallWrappers();
auditHookListeners();
