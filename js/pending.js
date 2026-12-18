// =============================================================================
// HORAS PENDIENTES DE SEMANAS ANTERIORES
// El jefe borra las horas cuando las paga. Lo que sigue sin borrar en las
// semanas anteriores es lo que falta por pagar: sale en la hoja semanal en la
// columna "Pendiente sem. anteriores" y se suma en "A PAGAR".
// Al borrar las horas de una semana también se borran esas horas pendientes
// (ya se han pagado con esta hoja), con las mismas reglas de siempre: los
// turnos en curso no se tocan.
// Solo lee semanas; no cambia db.js ni la forma de los datos. Igual que
// audit.js, envuelve funciones globales sin tocar su lógica.
// =============================================================================

const PENDING_LOOKBACK_WEEKS = 4;

// weekId de la semana mostrada -> { weekIds: [...], byWorker: { id: { name, role, minutes, days, byWeek: { weekId: minutos } } } }
const pendingHoursCache = {};

// Semanas anteriores a la de ese lunes, de la más reciente a la más antigua
function getPendingWeekIds(mondayDate) {
  const ids = [];
  for (let i = 1; i <= PENDING_LOOKBACK_WEEKS; i++) {
    const d = new Date(mondayDate);
    d.setDate(d.getDate() - 7 * i);
    ids.push(getWeekId(d));
  }
  return ids;
}

// Lee (sin crear ni guardar nada) un registro semanal
async function pendingReadWeekRecord(restaurantId, weekId) {
  try {
    if (isUsingFirebase()) {
      const snap = await getFirestoreDb()
        .collection('restaurants')
        .doc(restaurantId)
        .collection('weekly_records')
        .doc(weekId)
        .get();
      return snap.exists ? snap.data() : null;
    }
    const rest = getLocalRestaurants()[restaurantId];
    return (rest && rest.weeklyRecords && rest.weeklyRecords[weekId]) || null;
  } catch (err) {
    console.warn('No se pudo leer la semana ' + weekId + ' para las horas pendientes:', err);
    return null;
  }
}

// Días con al menos un turno cerrado (los turnos en curso no cuentan horas)
function countPendingDays(workerRec) {
  if (!workerRec || !workerRec.shifts) return 0;
  return DAYS_OF_WEEK.filter((d) => (workerRec.shifts[d] || []).some((s) => s && s.in && s.out)).length;
}

function buildPendingSummary(weekIds, records) {
  const byWorker = {};
  records.forEach((rec, i) => {
    if (!rec || !rec.workers) return;
    const weekId = weekIds[i];
    Object.keys(rec.workers).forEach((id) => {
      const wr = rec.workers[id];
      const minutes = calculateTotalMinutesForWorker(wr);
      if (!minutes) return;
      const entry = byWorker[id] || (byWorker[id] = { name: wr.name, role: wr.role, minutes: 0, days: 0, byWeek: {} });
      entry.minutes += minutes;
      entry.days += countPendingDays(wr);
      entry.byWeek[weekId] = minutes;
    });
  });
  return { weekIds, byWorker };
}

// Carga las horas pendientes para la semana de ese lunes y las guarda en caché
async function loadPendingHours(mondayDate) {
  if (!activeRestaurant || !mondayDate) return null;
  const weekId = getWeekId(mondayDate);
  const weekIds = getPendingWeekIds(mondayDate);
  const records = await Promise.all(weekIds.map((id) => pendingReadWeekRecord(activeRestaurant.id, id)));
  const summary = buildPendingSummary(weekIds, records);
  pendingHoursCache[weekId] = summary;
  return summary;
}

// Lo que usa renderWeeklyTable (admin.js)
function getPendingHoursForWeek(weekId) {
  return (weekId && pendingHoursCache[weekId]) || null;
}

// --- Carga junto a la semana (cuadrante, precarga de impresión) ---
(function wrapLoadAndRenderSelectedWeek() {
  const original = window.loadAndRenderSelectedWeek;
  if (typeof original !== 'function') return;
  window.loadAndRenderSelectedWeek = async function () {
    const monday = selectedWeekMonday ? new Date(selectedWeekMonday) : null;
    const pendingJob = loadPendingHours(monday).catch((e) => {
      console.warn('No se pudieron cargar las horas pendientes:', e);
    });
    const result = await original.apply(this, arguments);
    await pendingJob;
    // Volver a pintar solo si se sigue viendo la misma semana
    if (monday && selectedWeekMonday && isSameDate(selectedWeekMonday, monday)) {
      renderWeeklyTable();
    }
    return result;
  };
})();

// --- Impresión remota en el PC: cargar lo pendiente antes de imprimir ---
(function wrapExecuteRemotePrintJob() {
  const original = window.executeRemotePrintJob;
  if (typeof original !== 'function') return;
  window.executeRemotePrintJob = async function (weekId) {
    let monday = null;
    const parts = String(weekId || '').split('-');
    if (parts.length === 3) monday = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    if (!monday) monday = getMondayOfDate(new Date());
    try {
      await loadPendingHours(monday);
    } catch (e) {
      console.warn('No se pudieron cargar las horas pendientes para imprimir:', e);
    }
    return original.apply(this, arguments);
  };
})();

// --- Al borrar horas, borrar también las pendientes de esos trabajadores ---

let pendingClearContext = null; // { weekId, monday, workerIds|null, summary }
let pendingClearDone = false;

function pendingMinutesFor(summary, workerIds) {
  if (!summary) return 0;
  const ids = workerIds ? workerIds.map(String) : Object.keys(summary.byWorker);
  return ids.reduce((sum, id) => sum + ((summary.byWorker[id] && summary.byWorker[id].minutes) || 0), 0);
}

// Borra las horas pendientes de semanas anteriores (todos o solo esos trabajadores)
async function clearPendingHours(ctx) {
  const { summary, workerIds } = ctx;
  if (!summary || !activeRestaurant) return;
  const ids = workerIds ? workerIds.map(String) : null;

  for (const weekId of summary.weekIds) {
    const withHours = Object.keys(summary.byWorker).filter(
      (id) => summary.byWorker[id].byWeek[weekId] && (!ids || ids.includes(id))
    );
    if (withHours.length === 0) continue;

    let updated;
    if (!ids) {
      updated = await dbClearAllWeekHours(activeRestaurant.id, weekId);
    } else if (withHours.length === 1) {
      updated = await dbClearWorkerWeekHours(activeRestaurant.id, weekId, withHours[0]);
    } else {
      updated = await dbClearSelectedWorkersWeekHours(activeRestaurant.id, weekId, withHours);
    }
    if (updated && previousWeekRecord && previousWeekRecord.weekId === weekId) {
      if (!updated.weekId) updated.weekId = weekId;
      previousWeekRecord = updated;
    }
  }
}

function pendingConfirmLine(minutes) {
  return (
    `También se borrarán ${formatDuration(minutes)} pendientes de semanas anteriores, ` +
    `que salen en la columna "Pendiente" de esta hoja.`
  );
}

// Envuelve un botón de borrar: añade el aviso al mensaje de confirmación y,
// si la semana se ha borrado de verdad, borra también lo pendiente.
function wrapClearHandler(name, getWorkerIds, dbName) {
  const original = window[name];
  const originalDb = window[dbName];
  if (typeof original !== 'function' || typeof originalDb !== 'function') return;

  // Marca que el borrado de la semana se ha hecho (el usuario ha confirmado)
  window[dbName] = async function () {
    const result = await originalDb.apply(this, arguments);
    if (pendingClearContext && arguments[1] === pendingClearContext.weekId) pendingClearDone = true;
    return result;
  };

  window[name] = async function () {
    if (!activeRestaurant || !selectedWeekMonday || pendingClearContext) {
      return original.apply(this, arguments);
    }
    const monday = new Date(selectedWeekMonday);
    const weekId = getWeekId(monday);
    const workerIds = getWorkerIds(arguments);
    const summary = getPendingHoursForWeek(weekId);
    const minutes = pendingMinutesFor(summary, workerIds);

    pendingClearContext = { weekId, monday, workerIds, summary };
    pendingClearDone = false;

    const nativeConfirm = window.confirm;
    if (minutes > 0) {
      // El aviso va justo antes de la pregunta final del mensaje
      window.confirm = function (msg) {
        const text = String(msg);
        const cut = text.lastIndexOf('\n\n');
        const full =
          cut > 0
            ? `${text.slice(0, cut)}\n\n${pendingConfirmLine(minutes)}${text.slice(cut)}`
            : `${text}\n\n${pendingConfirmLine(minutes)}`;
        return nativeConfirm.call(window, full);
      };
    }

    let result;
    try {
      result = await original.apply(this, arguments);
    } finally {
      window.confirm = nativeConfirm;
    }

    const ctx = pendingClearContext;
    const done = pendingClearDone;
    pendingClearContext = null;
    pendingClearDone = false;

    if (done && minutes > 0) {
      try {
        await clearPendingHours(ctx);
        showToast(`Horas pendientes de semanas anteriores borradas (${formatDuration(minutes)}).`);
      } catch (err) {
        console.error('Error al borrar las horas pendientes:', err);
        showToast('No se pudieron borrar las horas pendientes: ' + err.message);
      }
    }
    if (done) {
      await loadPendingHours(ctx.monday).catch(() => {});
      if (selectedWeekMonday && isSameDate(selectedWeekMonday, ctx.monday)) {
        renderTerminalWorkers();
        renderWeeklyTable();
      }
    }
    return result;
  };
}

wrapClearHandler('handleClearAllWeekHours', () => null, 'dbClearAllWeekHours');
wrapClearHandler('handleClearWorkerWeekHours', (args) => [String(args[0])], 'dbClearWorkerWeekHours');
wrapClearHandler('handleClearSelectedWorkersHours', () => [...selectedWorkerIds].map(String), 'dbClearSelectedWorkersWeekHours');
