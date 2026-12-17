// =============================================================================
// GASTROTIME - CAPA DE DATOS (FIREBASE FIRESTORE CON FALLBACK A LOCALSTORAGE)
// =============================================================================

function isUsingFirebase() {
  return typeof isFirebaseReady === 'function' && isFirebaseReady();
}

// --- LOCAL STORAGE HELPERS ---
function getLocalRestaurants() {
  return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
}

function saveLocalRestaurants(data) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
}

// Genera un registro de semana vacío para un conjunto de trabajadores
function createEmptyWeekRecord(weekMonday, workersList = []) {
  const weekId = getWeekId(weekMonday);
  const weekRange = getWeekRangeText(weekMonday);
  const workersObj = {};

  workersList.forEach((w) => {
    const shiftsByDay = {};
    DAYS_OF_WEEK.forEach((d) => (shiftsByDay[d] = []));
    workersObj[w.id] = {
      id: w.id,
      name: w.name,
      role: w.role,
      shifts: shiftsByDay,
      totalMinutes: 0,
      formattedTotal: '0h 00m'
    };
  });

  return {
    weekId,
    weekRange,
    year: weekMonday.getFullYear(),
    workers: workersObj,
    grandTotalMinutes: 0,
    grandTotalFormatted: '0h 00m',
    updatedAt: new Date().toISOString()
  };
}

// --- OPERACIONES ASÍNCRONAS CON FIRESTORE / LOCAL ---

// 1. Registro de Restaurante
async function dbRegisterRestaurant(name, password) {
  const cleanName = name.trim();
  const restKey = cleanName.toLowerCase().replace(/\s+/g, '_');

  const defaultWorkers = [];

  if (isUsingFirebase()) {
    const db = getFirestoreDb();
    const docRef = db.collection('restaurants').doc(restKey);
    const docSnap = await docRef.get();

    if (docSnap.exists) {
      throw new Error('Ya existe una empresa registrada con ese nombre.');
    }

    const restData = {
      id: restKey,
      name: cleanName,
      nameLower: cleanName.toLowerCase(),
      password,
      adminPin: null,
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    };

    await docRef.set(restData);

    // Guardar semana actual inicial limpia en Firebase
    const currentMonday = getMondayOfDate(new Date());
    const weekRec = createEmptyWeekRecord(currentMonday, defaultWorkers);
    const weekRef = docRef.collection('weekly_records').doc(weekRec.weekId);
    await weekRef.set(weekRec);

    // Guardar también en localStorage como respaldo/caché rápido
    const all = getLocalRestaurants();
    all[restKey] = {
      ...restData,
      workers: defaultWorkers,
      weeklyRecords: {
        [weekRec.weekId]: weekRec
      }
    };
    saveLocalRestaurants(all);

    return restData;
  } else {
    // Modo Local
    const all = getLocalRestaurants();
    if (all[restKey]) {
      throw new Error('Ya existe una empresa registrada con ese nombre.');
    }

    const currentMonday = getMondayOfDate(new Date());
    const weekRec = createEmptyWeekRecord(currentMonday, defaultWorkers);

    const restData = {
      id: restKey,
      name: cleanName,
      password,
      adminPin: null,
      workers: defaultWorkers,
      weeklyRecords: {
        [weekRec.weekId]: weekRec
      }
    };

    all[restKey] = restData;
    saveLocalRestaurants(all);
    return restData;
  }
}

// 2. Inicio de Sesión de Restaurante
async function dbLoginRestaurant(name, password) {
  const cleanName = name.trim();
  const restKey = cleanName.toLowerCase().replace(/\s+/g, '_');

  if (isUsingFirebase()) {
    const db = getFirestoreDb();
    const docRef = db.collection('restaurants').doc(restKey);
    let docSnap = await docRef.get();

    if (!docSnap.exists) {
      const querySnap = await db
        .collection('restaurants')
        .where('nameLower', '==', cleanName.toLowerCase())
        .limit(1)
        .get();
      if (!querySnap.empty) {
        docSnap = querySnap.docs[0];
      }
    }

    if (!docSnap.exists) {
      const allLocal = getLocalRestaurants();
      const localRest = allLocal[restKey];
      if (localRest && localRest.password === password) {
        await autoMigrateRestaurantToFirestore(restKey, localRest);
        return { ...localRest, id: restKey };
      }
      throw new Error('Restaurante no encontrado.');
    }

    const data = docSnap.data();
    if (data.password !== password) {
      throw new Error('Contraseña incorrecta.');
    }

    const all = getLocalRestaurants();
    all[docSnap.id] = { ...all[docSnap.id], ...data, id: docSnap.id };
    saveLocalRestaurants(all);

    return { ...data, id: docSnap.id };
  } else {
    const all = getLocalRestaurants();
    const restData = all[restKey];
    if (!restData || restData.password !== password) {
      throw new Error('Nombre de restaurante o contraseña incorrectos.');
    }
    return { ...restData, id: restKey };
  }
}

// 3. Cargar Trabajadores del Restaurante (con deduplicación)
async function dbLoadWorkers(restaurantId) {
  if (isUsingFirebase()) {
    const db = getFirestoreDb();
    const snap = await db
      .collection('restaurants')
      .doc(restaurantId)
      .collection('workers')
      .where('active', '==', true)
      .get();

    const workers = [];
    const seenKeys = new Map();
    const duplicateIdsToDeactivate = [];

    snap.forEach((doc) => {
      const data = doc.data();
      const worker = { ...data, id: data.id || doc.id };
      const normKey = `${(worker.name || '').trim().toLowerCase()}_${(worker.role || '').trim().toLowerCase()}`;

      if (seenKeys.has(normKey) || seenKeys.has(String(worker.id))) {
        duplicateIdsToDeactivate.push(doc.id);
      } else {
        seenKeys.set(normKey, doc.id);
        seenKeys.set(String(worker.id), doc.id);
        workers.push(worker);
      }
    });

    if (duplicateIdsToDeactivate.length > 0) {
      duplicateIdsToDeactivate.forEach((dupId) => {
        db.collection('restaurants')
          .doc(restaurantId)
          .collection('workers')
          .doc(dupId)
          .update({ active: false })
          .catch((e) => console.warn('Error desactivando duplicado:', e));
      });
    }

    return deduplicateWorkers(workers);
  } else {
    const all = getLocalRestaurants();
    const rest = all[restaurantId];
    const raw = (rest && rest.workers) || [];
    const clean = deduplicateWorkers(raw);
    if (rest && raw.length !== clean.length) {
      rest.workers = clean;
      saveLocalRestaurants(all);
    }
    return clean;
  }
}

// 4. Añadir Trabajador
async function dbAddWorker(restaurantId, workerObj) {
  if (isUsingFirebase()) {
    const db = getFirestoreDb();
    const restRef = db.collection('restaurants').doc(restaurantId);
    const workerRef = restRef.collection('workers').doc(String(workerObj.id));

    await workerRef.set({
      ...workerObj,
      active: true,
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });

    const currentMonday = getMondayOfDate(new Date());
    const weekId = getWeekId(currentMonday);
    const weekRef = restRef.collection('weekly_records').doc(weekId);
    const weekSnap = await weekRef.get();

    if (weekSnap.exists) {
      const shiftsByDay = {};
      DAYS_OF_WEEK.forEach((d) => (shiftsByDay[d] = []));
      await weekRef.update({
        [`workers.${workerObj.id}`]: {
          id: workerObj.id,
          name: workerObj.name,
          role: workerObj.role,
          shifts: shiftsByDay,
          totalMinutes: 0,
          formattedTotal: '0h 00m'
        }
      });
    }
  } else {
    const all = getLocalRestaurants();
    const rest = all[restaurantId];
    if (!rest) return;
    if (!rest.workers) rest.workers = [];
    rest.workers.push(workerObj);

    const currentMonday = getMondayOfDate(new Date());
    const weekId = getWeekId(currentMonday);
    if (rest.weeklyRecords && rest.weeklyRecords[weekId]) {
      const shiftsByDay = {};
      DAYS_OF_WEEK.forEach((d) => (shiftsByDay[d] = []));
      rest.weeklyRecords[weekId].workers[workerObj.id] = {
        id: workerObj.id,
        name: workerObj.name,
        role: workerObj.role,
        shifts: shiftsByDay,
        totalMinutes: 0,
        formattedTotal: '0h 00m'
      };
    }
    saveLocalRestaurants(all);
  }
}

// 5. Eliminar Trabajador (definitiva y permanentemente)
async function dbDeleteWorker(restaurantId, workerId) {
  if (isUsingFirebase()) {
    const db = getFirestoreDb();
    const restRef = db.collection('restaurants').doc(restaurantId);

    // 1. Eliminar permanentemente de la subcolección de trabajadores
    try {
      await restRef.collection('workers').doc(String(workerId)).delete();
    } catch (e) {
      console.warn('Error borrando documento del trabajador en workers:', e);
    }

    // 2. Eliminar al trabajador de los registros semanales actuales
    try {
      const currentMonday = getMondayOfDate(new Date());
      const currentWeekId = getWeekId(currentMonday);
      const weekRef = restRef.collection('weekly_records').doc(currentWeekId);
      const snap = await weekRef.get();
      if (snap.exists) {
        await weekRef.update({
          [`workers.${workerId}`]: firebase.firestore.FieldValue.delete()
        });
      }

      // Si hay una semana seleccionada diferente a la actual
      if (typeof selectedWeekMonday !== 'undefined' && selectedWeekMonday) {
        const selWeekId = getWeekId(selectedWeekMonday);
        if (selWeekId !== currentWeekId) {
          const selRef = restRef.collection('weekly_records').doc(selWeekId);
          const selSnap = await selRef.get();
          if (selSnap.exists) {
            await selRef.update({
              [`workers.${workerId}`]: firebase.firestore.FieldValue.delete()
            });
          }
        }
      }
    } catch (weekErr) {
      console.warn('Error eliminando trabajador del registro semanal:', weekErr);
    }
  } else {
    const all = getLocalRestaurants();
    const rest = all[restaurantId];
    if (!rest) return;
    rest.workers = (rest.workers || []).filter((w) => String(w.id) !== String(workerId));

    if (rest.weeklyRecords) {
      Object.keys(rest.weeklyRecords).forEach((wId) => {
        if (rest.weeklyRecords[wId].workers) {
          delete rest.weeklyRecords[wId].workers[workerId];
          delete rest.weeklyRecords[wId].workers[String(workerId)];
        }
      });
    }
    saveLocalRestaurants(all);
  }
}

// 5B. Actualizar PIN personal del Trabajador
async function dbUpdateWorkerPin(restaurantId, workerId, newPin) {
  if (isUsingFirebase()) {
    const db = getFirestoreDb();
    await db
      .collection('restaurants')
      .doc(restaurantId)
      .collection('workers')
      .doc(String(workerId))
      .update({ pin: String(newPin).trim() });
  } else {
    const all = getLocalRestaurants();
    const rest = all[restaurantId];
    if (rest && rest.workers) {
      const w = rest.workers.find((x) => String(x.id) === String(workerId));
      if (w) w.pin = String(newPin).trim();
      saveLocalRestaurants(all);
    }
  }
}

// 5C. Editar nombre y PIN de un trabajador (y su nombre en la semana actual y la anterior)
async function dbUpdateWorker(restaurantId, workerId, changes) {
  const wKey = String(workerId);
  const fields = {};
  if (typeof changes.name === 'string') fields.name = changes.name.trim();
  if (typeof changes.pin === 'string') fields.pin = changes.pin.trim();

  const currentMonday = getMondayOfDate(new Date());
  const prevMonday = new Date(currentMonday);
  prevMonday.setDate(prevMonday.getDate() - 7);
  const weekIds = [getWeekId(currentMonday), getWeekId(prevMonday)];

  if (isUsingFirebase()) {
    const restRef = getFirestoreDb().collection('restaurants').doc(restaurantId);
    await restRef.collection('workers').doc(wKey).update(fields);
    if (fields.name) {
      for (const weekId of weekIds) {
        const weekRef = restRef.collection('weekly_records').doc(weekId);
        const snap = await weekRef.get();
        if (snap.exists && snap.data().workers && snap.data().workers[wKey]) {
          await weekRef.update({ [`workers.${wKey}.name`]: fields.name });
        }
      }
    }
  } else {
    const all = getLocalRestaurants();
    const rest = all[restaurantId];
    if (rest) {
      const w = (rest.workers || []).find((x) => String(x.id) === wKey);
      if (w) Object.assign(w, fields);
      if (fields.name && rest.weeklyRecords) {
        weekIds.forEach((weekId) => {
          const rec = rest.weeklyRecords[weekId];
          if (rec && rec.workers && rec.workers[wKey]) rec.workers[wKey].name = fields.name;
        });
      }
      saveLocalRestaurants(all);
    }
  }
  return fields;
}

// 6. Cargar o Inicializar Registro Semanal
async function dbGetOrCreateWeekRecord(restaurantId, mondayDate, workersList) {
  const weekId = getWeekId(mondayDate);

  if (isUsingFirebase()) {
    const db = getFirestoreDb();
    const weekRef = db
      .collection('restaurants')
      .doc(restaurantId)
      .collection('weekly_records')
      .doc(weekId);

    const snap = await weekRef.get();
    if (snap.exists) {
      const data = snap.data();
      if (!data.workers) data.workers = {};
      const addedFields = []; // solo se escriben los trabajadores nuevos, nunca el mapa entero
      let updated = false;
      workersList.forEach((w) => {
        if (!data.workers[w.id]) {
          const shiftsByDay = {};
          DAYS_OF_WEEK.forEach((d) => (shiftsByDay[d] = []));
          data.workers[w.id] = {
            id: w.id,
            name: w.name,
            role: w.role,
            shifts: shiftsByDay,
            totalMinutes: 0,
            formattedTotal: '0h 00m'
          };
          addedFields.push(new firebase.firestore.FieldPath('workers', String(w.id)), data.workers[w.id]);
          updated = true;
        }
      });
      if (updated) {
        await weekRef.update(...addedFields);
      }
      return data;
    } else {
      const newRec = createEmptyWeekRecord(mondayDate, workersList);
      await weekRef.set(newRec);
      return newRec;
    }
  } else {
    const all = getLocalRestaurants();
    const rest = all[restaurantId];
    if (!rest) return createEmptyWeekRecord(mondayDate, workersList);

    if (!rest.weeklyRecords) rest.weeklyRecords = {};
    if (!rest.weeklyRecords[weekId]) {
      rest.weeklyRecords[weekId] = createEmptyWeekRecord(mondayDate, workersList);
      saveLocalRestaurants(all);
    } else {
      workersList.forEach((w) => {
        if (!rest.weeklyRecords[weekId].workers[w.id]) {
          const shiftsByDay = {};
          DAYS_OF_WEEK.forEach((d) => (shiftsByDay[d] = []));
          rest.weeklyRecords[weekId].workers[w.id] = {
            id: w.id,
            name: w.name,
            role: w.role,
            shifts: shiftsByDay,
            totalMinutes: 0,
            formattedTotal: '0h 00m'
          };
        }
      });
      saveLocalRestaurants(all);
    }
    return rest.weeklyRecords[weekId];
  }
}

// 7a. Turnos que cruzan la medianoche
// Un turno abierto del día anterior (p. ej. entrada 18:00, salida 01:30) se cierra
// con el siguiente fichaje y sus horas cuentan en el día de entrada.
// Límite de seguridad: si la entrada fue hace más de MAX_OPEN_SHIFT_HOURS, se
// entiende que el trabajador olvidó fichar la salida y se registra una entrada nueva.
const MAX_OPEN_SHIFT_HOURS = 18;
let previousWeekRecord = null; // Semana anterior (turnos del domingo que acaban el lunes)

function getDayNameOfDate(d) {
  const jsDay = d.getDay();
  return DAYS_OF_WEEK[jsDay === 0 ? 6 : jsDay - 1];
}

// Devuelve { record, weekId, day, shift, fromPreviousDay } del turno abierto del trabajador, o null
function findOpenShift(workerId, now = new Date()) {
  const wKey = String(workerId);
  const lastOpen = (rec, day) => {
    const wr = rec && rec.workers && rec.workers[wKey];
    const list = wr && wr.shifts && wr.shifts[day];
    const last = list && list.length ? list[list.length - 1] : null;
    return last && last.in && !last.out ? last : null;
  };
  const recordFor = (weekId) => {
    if (currentWeekRecord && (currentWeekRecord.weekId || weekId) === weekId) return currentWeekRecord;
    if (previousWeekRecord && previousWeekRecord.weekId === weekId) return previousWeekRecord;
    return null;
  };

  // 1. Turno abierto de hoy
  const todayWeekId = getWeekId(getMondayOfDate(now));
  const today = getDayNameOfDate(now);
  const todayRec = recordFor(todayWeekId);
  const todayShift = lastOpen(todayRec, today);
  if (todayShift) {
    return { record: todayRec, weekId: todayWeekId, day: today, shift: todayShift, fromPreviousDay: false };
  }

  // 2. Turno abierto de ayer (cruce de medianoche, también de domingo a lunes)
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const yWeekId = getWeekId(getMondayOfDate(yesterday));
  const yDay = getDayNameOfDate(yesterday);
  const yRec = recordFor(yWeekId);
  const yShift = lastOpen(yRec, yDay);
  if (!yShift) return null;

  const [h, m] = String(yShift.in).split(':').map(Number);
  const entry = new Date(yesterday);
  entry.setHours(h || 0, m || 0, 0, 0);
  if (now - entry > MAX_OPEN_SHIFT_HOURS * 60 * 60 * 1000) return null;

  return { record: yRec, weekId: yWeekId, day: yDay, shift: yShift, fromPreviousDay: true };
}

// Lee (sin crear) el registro de la semana anterior a la actual
async function dbLoadPreviousWeekRecord(restaurantId) {
  const prevMonday = getMondayOfDate(new Date());
  prevMonday.setDate(prevMonday.getDate() - 7);
  const prevWeekId = getWeekId(prevMonday);
  let rec = null;

  try {
    if (isUsingFirebase()) {
      const snap = await getFirestoreDb()
        .collection('restaurants')
        .doc(restaurantId)
        .collection('weekly_records')
        .doc(prevWeekId)
        .get();
      if (snap.exists) rec = snap.data();
    } else {
      const rest = getLocalRestaurants()[restaurantId];
      rec = (rest && rest.weeklyRecords && rest.weeklyRecords[prevWeekId]) || null;
    }
  } catch (err) {
    console.warn('No se pudo leer la semana anterior:', err);
  }

  if (rec && !rec.weekId) rec.weekId = prevWeekId;
  previousWeekRecord = rec;
  return rec;
}

// Guarda un registro semanal (Firestore o local)
async function dbPersistWeekRecord(restaurantId, weekId, record) {
  if (isUsingFirebase()) {
    const db = getFirestoreDb();
    const weekRef = db
      .collection('restaurants')
      .doc(restaurantId)
      .collection('weekly_records')
      .doc(weekId);

    await weekRef.set(record, { merge: true });
  } else {
    const all = getLocalRestaurants();
    const rest = all[restaurantId];
    if (rest) {
      if (!rest.weeklyRecords) rest.weeklyRecords = {};
      rest.weeklyRecords[weekId] = record;
      saveLocalRestaurants(all);
    }
  }
}

// 7. Guardar o Actualizar Fichaje (Entrada / Salida) y Calcular Horas Semanales
//
// Con Firestore el fichaje se guarda en una transacción: se lee la semana tal
// como está en la nube en ese momento, se aplica el fichaje y se guarda. Así un
// dispositivo con datos antiguos (tablet o móvil que estaba en reposo, conexión
// lenta, dos fichajes a la vez en dos dispositivos) nunca pisa los fichajes que
// otros han hecho mientras tanto (antes se borraban entradas ajenas y parecía que
// a esas personas "se les cerraba" el turno).
//
// expectedAction ('in' | 'out', opcional): lo que la persona confirmó en pantalla.
// Si los datos reales dicen otra cosa (p. ej. ya fichó la entrada en otro
// dispositivo), no se guarda nada y se avisa, para no cerrar un turno sin querer.

function punchStateChangedError(workerName, open) {
  const msg = open
    ? `${workerName} ya tenía la entrada registrada a las ${open.shift.in} (desde otro dispositivo). No se ha cambiado nada: revisa la pantalla y vuelve a fichar si quieres salir.`
    : `${workerName} ya no tiene un turno abierto (se registró la salida desde otro dispositivo). No se ha cambiado nada: revisa la pantalla y vuelve a fichar si quieres entrar.`;
  return Object.assign(new Error(msg), { code: 'gastrotime/punch-state-changed' });
}

// Aplica el fichaje sobre currentWeekRecord / previousWeekRecord (en memoria)
function applyPunchInMemory(workerId, timeHHMM, now, expectedAction) {
  const today = getDayNameOfDate(now);
  const weekId = getWeekId(getMondayOfDate(now));
  const wKey = String(workerId);
  const worker = currentWorkers.find((w) => String(w.id) === wKey);
  const workerName = worker ? worker.name : 'Trabajador';

  if (!currentWeekRecord.workers) currentWeekRecord.workers = {};
  if (!currentWeekRecord.workers[wKey]) {
    const shiftsByDay = {};
    DAYS_OF_WEEK.forEach((d) => (shiftsByDay[d] = []));
    currentWeekRecord.workers[wKey] = {
      id: workerId,
      name: workerName,
      role: worker ? worker.role : 'Personal',
      shifts: shiftsByDay,
      totalMinutes: 0,
      formattedTotal: '0h 00m'
    };
  }

  let actionDone = '';
  let targetRecord = currentWeekRecord;
  let targetWeekId = weekId;

  const open = findOpenShift(wKey, now);
  if (expectedAction === 'in' || expectedAction === 'out') {
    if ((expectedAction === 'out') !== Boolean(open)) throw punchStateChangedError(workerName, open);
  }

  if (open) {
    open.shift.out = timeHHMM;
    targetRecord = open.record;
    targetWeekId = open.weekId;
    actionDone = open.fromPreviousDay
      ? `Salida registrada para ${workerName} a las ${timeHHMM} (turno del ${open.day.toLowerCase()})`
      : `Salida registrada para ${workerName} a las ${timeHHMM}`;
  } else {
    const workerRecord = currentWeekRecord.workers[wKey];
    if (!workerRecord.shifts) workerRecord.shifts = {};
    if (!workerRecord.shifts[today]) {
      workerRecord.shifts[today] = [];
    }
    workerRecord.shifts[today].push({ in: timeHHMM, out: null });
    actionDone = `Entrada registrada para ${workerName} a las ${timeHHMM}`;
  }

  const workerRecord = targetRecord.workers[wKey];
  workerRecord.totalMinutes = calculateTotalMinutesForWorker(workerRecord);
  workerRecord.formattedTotal = formatDuration(workerRecord.totalMinutes);

  let grandTotal = 0;
  Object.values(targetRecord.workers).forEach((w) => {
    grandTotal += w.totalMinutes || 0;
  });
  targetRecord.grandTotalMinutes = grandTotal;
  targetRecord.grandTotalFormatted = formatDuration(grandTotal);
  targetRecord.updatedAt = new Date().toISOString();

  return { actionDone, targetRecord, targetWeekId };
}

async function dbSavePunch(restaurantId, workerId, timeHHMM, expectedAction = null) {
  const now = new Date();
  const currentMonday = getMondayOfDate(now);
  const weekId = getWeekId(currentMonday);

  if (isUsingFirebase()) {
    const db = getFirestoreDb();
    const weeksRef = db.collection('restaurants').doc(restaurantId).collection('weekly_records');
    const prevMonday = new Date(currentMonday);
    prevMonday.setDate(prevMonday.getDate() - 7);
    const prevWeekId = getWeekId(prevMonday);
    const weekRef = weeksRef.doc(weekId);
    const prevRef = weeksRef.doc(prevWeekId);

    // Si la app sigue abierta desde la semana pasada, cambiar las escuchas a la semana actual
    const weekChanged = !currentWeekRecord || (currentWeekRecord.weekId && currentWeekRecord.weekId !== weekId);

    // Copia de lo leído de la nube, sin el fichaje: si el guardado falla, la
    // pantalla muestra los datos reales y no un fichaje que no se guardó
    let fresh = null;
    let result;
    try {
      result = await db.runTransaction(async (tx) => {
        const curSnap = await tx.get(weekRef);
        const prevSnap = await tx.get(prevRef);
        const cur = curSnap.exists ? curSnap.data() : createEmptyWeekRecord(currentMonday, currentWorkers);
        if (!cur.weekId) cur.weekId = weekId;
        const prev = prevSnap.exists ? { weekId: prevWeekId, ...prevSnap.data() } : null;
        fresh = { cur: JSON.parse(JSON.stringify(cur)), prev: prev && JSON.parse(JSON.stringify(prev)) };
        currentWeekRecord = cur;
        previousWeekRecord = prev;

        const res = applyPunchInMemory(workerId, timeHHMM, now, expectedAction);
        const targetRef = res.targetWeekId === weekId ? weekRef : weeksRef.doc(res.targetWeekId);
        tx.set(targetRef, res.targetRecord, { merge: true });
        return res;
      });
    } catch (err) {
      if (fresh) {
        currentWeekRecord = fresh.cur;
        previousWeekRecord = fresh.prev;
      }
      if (err && err.code === 'gastrotime/punch-state-changed') throw err;
      const offline =
        (typeof navigator !== 'undefined' && navigator.onLine === false) ||
        /unavailable|offline|network/i.test(`${(err && err.code) || ''} ${(err && err.message) || ''}`);
      if (offline) {
        throw Object.assign(
          new Error('sin conexión a internet. El fichaje NO se ha guardado: comprueba la conexión y vuelve a intentarlo.'),
          { code: 'gastrotime/offline' }
        );
      }
      throw err;
    }

    if (weekChanged && typeof resubscribeWeekListeners === 'function') resubscribeWeekListeners(restaurantId);
    return result.actionDone;
  }

  // Modo local (sin Firestore): un único dispositivo, misma lógica en memoria
  if (!currentWeekRecord || (currentWeekRecord.weekId && currentWeekRecord.weekId !== weekId)) {
    currentWeekRecord = await dbGetOrCreateWeekRecord(restaurantId, currentMonday, currentWorkers);
  }
  // El lunes, releer la semana anterior por si hay un turno del domingo sin cerrar
  if (currentMonday.getDate() === now.getDate()) {
    await dbLoadPreviousWeekRecord(restaurantId);
  }

  const { actionDone, targetRecord, targetWeekId } = applyPunchInMemory(workerId, timeHHMM, now, expectedAction);
  await dbPersistWeekRecord(restaurantId, targetWeekId, targetRecord);
  return actionDone;
}

// 8. Obtener Lista de Todas las Semanas Guardadas
async function dbGetHistoricalWeeksList(restaurantId) {
  if (isUsingFirebase()) {
    const db = getFirestoreDb();
    const snap = await db
      .collection('restaurants')
      .doc(restaurantId)
      .collection('weekly_records')
      .get();

    const list = [];
    snap.forEach((doc) => {
      const data = doc.data();
      list.push({
        weekId: doc.id,
        weekRange: data.weekRange || doc.id,
        grandTotalFormatted: data.grandTotalFormatted || '0h 00m'
      });
    });
    list.sort((a, b) => b.weekId.localeCompare(a.weekId));
    return list;
  } else {
    const all = getLocalRestaurants();
    const rest = all[restaurantId];
    if (!rest || !rest.weeklyRecords) return [];

    const list = Object.keys(rest.weeklyRecords).map((wId) => {
      const rec = rest.weeklyRecords[wId];
      return {
        weekId: wId,
        weekRange: rec.weekRange || wId,
        grandTotalFormatted: rec.grandTotalFormatted || '0h 00m'
      };
    });
    list.sort((a, b) => b.weekId.localeCompare(a.weekId));
    return list;
  }
}

// 9. Actualizar PIN del Administrador
async function dbUpdateAdminPin(restaurantId, newPin) {
  if (isUsingFirebase()) {
    const db = getFirestoreDb();
    await db.collection('restaurants').doc(restaurantId).update({ adminPin: newPin });
  } else {
    const all = getLocalRestaurants();
    if (all[restaurantId]) {
      all[restaurantId].adminPin = newPin;
      saveLocalRestaurants(all);
    }
  }
}

// 10. Auto-migración transparente a Firebase si existían datos locales previos
async function autoMigrateRestaurantToFirestore(restKey, localRest) {
  try {
    const db = getFirestoreDb();
    if (!db) return;
    const restRef = db.collection('restaurants').doc(restKey);

    await restRef.set(
      {
        id: restKey,
        name: localRest.name,
        nameLower: (localRest.name || restKey).toLowerCase(),
        password: localRest.password,
        adminPin: localRest.adminPin || null,
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      },
      { merge: true }
    );

    if (localRest.workers && Array.isArray(localRest.workers)) {
      for (const w of localRest.workers) {
        await restRef.collection('workers').doc(String(w.id)).set(
          {
            ...w,
            active: true
          },
          { merge: true }
        );
      }
    }

    if (localRest.weeklyRecords) {
      for (const wId of Object.keys(localRest.weeklyRecords)) {
        const wRec = localRest.weeklyRecords[wId];
        await restRef.collection('weekly_records').doc(wId).set(wRec, { merge: true });
      }
    }

    console.log(`✅ Restaurante "${localRest.name}" sincronizado con Firebase.`);
  } catch (err) {
    console.warn('Aviso en migración a Firebase:', err);
  }
}

// 11. Eliminar permanentemente una semana histórica
async function dbDeleteHistoricalWeek(restaurantId, weekId) {
  if (isUsingFirebase()) {
    const db = getFirestoreDb();
    await db
      .collection('restaurants')
      .doc(restaurantId)
      .collection('weekly_records')
      .doc(weekId)
      .delete();
  }

  const all = getLocalRestaurants();
  if (all[restaurantId] && all[restaurantId].weeklyRecords) {
    delete all[restaurantId].weeklyRecords[weekId];
    saveLocalRestaurants(all);
  }
}

// 12a. Turnos en curso: un turno abierto (entrada sin salida) cuya entrada fue hace
// menos de MAX_OPEN_SHIFT_HOURS es un trabajador que está trabajando ahora mismo.
// Al borrar horas se conserva el día completo de ese turno (p. ej. el domingo).
function getWeekMondayFromId(weekId) {
  const [y, m, d] = String(weekId).split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

function getActiveShiftDays(workerRec, weekId, now = new Date()) {
  const days = [];
  if (!workerRec || !workerRec.shifts) return days;
  const monday = getWeekMondayFromId(weekId);
  DAYS_OF_WEEK.forEach((day, i) => {
    const list = workerRec.shifts[day] || [];
    const hasActive = list.some((s) => {
      if (!s || !s.in || s.out) return false;
      const [h, m] = String(s.in).split(':').map(Number);
      const entry = new Date(monday);
      entry.setDate(monday.getDate() + i);
      entry.setHours(h || 0, m || 0, 0, 0);
      const diff = now - entry;
      return diff >= 0 && diff <= MAX_OPEN_SHIFT_HOURS * 60 * 60 * 1000;
    });
    if (hasActive) days.push(day);
  });
  return days;
}

// Cuenta los trabajadores de un registro semanal que tienen un turno en curso
function countWorkersWithActiveShift(record, weekId, workerId = null, now = new Date()) {
  if (!record || !record.workers) return 0;
  const ids = workerId != null ? [String(workerId)] : Object.keys(record.workers);
  return ids.filter((id) => getActiveShiftDays(record.workers[id], weekId, now).length > 0).length;
}

// Vacía las horas de un registro semanal (de un trabajador o de todos) en memoria,
// conservando los turnos en curso y los fichajes de ese mismo día. Recalcula totales.
function clearWeekRecordHours(record, weekId, workerId = null, now = new Date()) {
  if (!record || !record.workers) return record;
  const ids = workerId != null ? [String(workerId)] : Object.keys(record.workers);
  ids.forEach((id) => {
    const wr = record.workers[id];
    if (!wr) return;
    const keepDays = getActiveShiftDays(wr, weekId, now);
    const shiftsByDay = {};
    DAYS_OF_WEEK.forEach((d) => {
      shiftsByDay[d] = keepDays.includes(d) ? (wr.shifts[d] || []).map((s) => ({ ...s })) : [];
    });
    wr.shifts = shiftsByDay;
    wr.totalMinutes = calculateTotalMinutesForWorker(wr);
    wr.formattedTotal = formatDuration(wr.totalMinutes);
  });
  let grandTotal = 0;
  Object.values(record.workers).forEach((w) => {
    grandTotal += w.totalMinutes || 0;
  });
  record.grandTotalMinutes = grandTotal;
  record.grandTotalFormatted = formatDuration(grandTotal);
  record.updatedAt = new Date().toISOString();
  return record;
}

// Lee la semana y la modifica en una transacción: si alguien ficha justo a la
// vez, Firestore repite la operación con los datos nuevos y no se pierde nada.
// mutate(data) devuelve true si hay que guardar. Devuelve los datos guardados o null.
async function dbMutateWeekInTransaction(weekRef, mutate) {
  return getFirestoreDb().runTransaction(async (tx) => {
    const snap = await tx.get(weekRef);
    if (!snap.exists) return null;
    const data = snap.data();
    if (!mutate(data)) return null;
    tx.set(weekRef, data, { merge: true });
    return data;
  });
}

// 12. Borrar las horas registradas de un empleado en una semana concreta
// (nunca borra un turno en curso ni los fichajes de ese día)
async function dbClearWorkerWeekHours(restaurantId, weekId, workerId) {
  if (isUsingFirebase()) {
    const db = getFirestoreDb();
    const weekRef = db
      .collection('restaurants')
      .doc(restaurantId)
      .collection('weekly_records')
      .doc(weekId);

    const saved = await dbMutateWeekInTransaction(weekRef, (data) => {
      if (!(data.workers && data.workers[workerId])) return false;
      clearWeekRecordHours(data, weekId, workerId);
      return true;
    });
    if (saved) return saved;
  }

  const all = getLocalRestaurants();
  if (all[restaurantId] && all[restaurantId].weeklyRecords && all[restaurantId].weeklyRecords[weekId]) {
    const wRec = all[restaurantId].weeklyRecords[weekId];
    if (wRec.workers && wRec.workers[workerId]) {
      clearWeekRecordHours(wRec, weekId, workerId);
      saveLocalRestaurants(all);
      return wRec;
    }
  }
  return null;
}

// 13. Borrar todas las horas del cuadrante de una semana completa
// (nunca borra los turnos en curso ni los fichajes de ese día)
async function dbClearAllWeekHours(restaurantId, weekId) {
  if (isUsingFirebase()) {
    const db = getFirestoreDb();
    const weekRef = db
      .collection('restaurants')
      .doc(restaurantId)
      .collection('weekly_records')
      .doc(weekId);

    const saved = await dbMutateWeekInTransaction(weekRef, (data) => {
      clearWeekRecordHours(data, weekId);
      return true;
    });
    if (saved) return saved;
  }

  const all = getLocalRestaurants();
  if (all[restaurantId] && all[restaurantId].weeklyRecords && all[restaurantId].weeklyRecords[weekId]) {
    const wRec = all[restaurantId].weeklyRecords[weekId];
    clearWeekRecordHours(wRec, weekId);
    saveLocalRestaurants(all);
    return wRec;
  }
  return null;
}

// 13a. Borrar las horas de varios empleados seleccionados en una semana
// (nunca borra los turnos en curso ni los fichajes de ese día)
async function dbClearSelectedWorkersWeekHours(restaurantId, weekId, workerIds) {
  const ids = (workerIds || []).map(String);
  const apply = (rec) => {
    ids.forEach((id) => {
      if (rec.workers && rec.workers[id]) clearWeekRecordHours(rec, weekId, id);
    });
  };

  if (isUsingFirebase()) {
    const weekRef = getFirestoreDb()
      .collection('restaurants')
      .doc(restaurantId)
      .collection('weekly_records')
      .doc(weekId);
    const saved = await dbMutateWeekInTransaction(weekRef, (data) => {
      apply(data);
      return true;
    });
    if (saved) return saved;
  }

  const all = getLocalRestaurants();
  const rec = all[restaurantId] && all[restaurantId].weeklyRecords && all[restaurantId].weeklyRecords[weekId];
  if (rec) {
    apply(rec);
    saveLocalRestaurants(all);
    return rec;
  }
  return null;
}

// 13b. Borrar un único fichaje (un turno de un día) de un empleado en una semana
async function dbDeleteShift(restaurantId, weekId, workerId, day, index) {
  const apply = (rec) => {
    const wr = rec && rec.workers && rec.workers[workerId];
    const list = wr && wr.shifts && wr.shifts[day];
    if (!list || index < 0 || index >= list.length) return false;
    list.splice(index, 1);
    wr.totalMinutes = calculateTotalMinutesForWorker(wr);
    wr.formattedTotal = formatDuration(wr.totalMinutes);
    let grandTotal = 0;
    Object.values(rec.workers).forEach((w) => {
      grandTotal += w.totalMinutes || 0;
    });
    rec.grandTotalMinutes = grandTotal;
    rec.grandTotalFormatted = formatDuration(grandTotal);
    rec.updatedAt = new Date().toISOString();
    return true;
  };

  if (isUsingFirebase()) {
    const weekRef = getFirestoreDb()
      .collection('restaurants')
      .doc(restaurantId)
      .collection('weekly_records')
      .doc(weekId);
    return dbMutateWeekInTransaction(weekRef, (data) => apply(data));
  }

  const all = getLocalRestaurants();
  const rec = all[restaurantId] && all[restaurantId].weeklyRecords && all[restaurantId].weeklyRecords[weekId];
  if (rec && apply(rec)) {
    saveLocalRestaurants(all);
    return rec;
  }
  return null;
}

// 14. Obtener Cuadrante Diario de Zonas
async function dbGetDailyZones(restaurantId, dateKey) {
  if (isUsingFirebase()) {
    const db = getFirestoreDb();
    const doc = await db
      .collection('restaurants')
      .doc(restaurantId)
      .collection('daily_zones')
      .doc(dateKey)
      .get();
    if (doc.exists) return doc.data();
  }

  const all = getLocalRestaurants();
  const rest = all[restaurantId];
  if (rest && rest.dailyZones && rest.dailyZones[dateKey]) {
    return rest.dailyZones[dateKey];
  }
  return null;
}

// 15. Guardar Cuadrante Diario de Zonas
async function dbSaveDailyZones(restaurantId, dateKey, data) {
  if (isUsingFirebase()) {
    const db = getFirestoreDb();
    await db
      .collection('restaurants')
      .doc(restaurantId)
      .collection('daily_zones')
      .doc(dateKey)
      .set(
        {
          ...data,
          updatedAt: firebase.firestore.FieldValue.serverTimestamp()
        },
        { merge: true }
      );
  }

  const all = getLocalRestaurants();
  const rest = all[restaurantId];
  if (rest) {
    if (!rest.dailyZones) rest.dailyZones = {};
    rest.dailyZones[dateKey] = data;
    saveLocalRestaurants(all);
  }
}

// 16. Obtener Plantilla Predeterminada de Cuadrante de Zonas
async function dbGetDefaultZones(restaurantId) {
  if (isUsingFirebase()) {
    const db = getFirestoreDb();
    const doc = await db
      .collection('restaurants')
      .doc(restaurantId)
      .collection('settings')
      .doc('default_zones')
      .get();
    if (doc.exists) return doc.data();
  }

  const all = getLocalRestaurants();
  const rest = all[restaurantId];
  if (rest && rest.defaultZones) {
    return rest.defaultZones;
  }
  return null;
}

// 17. Guardar Plantilla Predeterminada de Cuadrante de Zonas
async function dbSaveDefaultZones(restaurantId, data) {
  if (isUsingFirebase()) {
    const db = getFirestoreDb();
    await db
      .collection('restaurants')
      .doc(restaurantId)
      .collection('settings')
      .doc('default_zones')
      .set(
        {
          ...data,
          updatedAt: firebase.firestore.FieldValue.serverTimestamp()
        },
        { merge: true }
      );
  }

  const all = getLocalRestaurants();
  const rest = all[restaurantId];
  if (rest) {
    rest.defaultZones = data;
    saveLocalRestaurants(all);
  }
}

// 18. Obtener Lista de Plantillas con Nombre para Cuadrante de Zonas
async function dbGetNamedTemplates(restaurantId) {
  if (isUsingFirebase()) {
    const db = getFirestoreDb();
    const snap = await db
      .collection('restaurants')
      .doc(restaurantId)
      .collection('named_templates')
      .get();
    const list = [];
    snap.forEach((doc) => {
      list.push({ id: doc.id, ...doc.data() });
    });
    list.sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id));
    return list;
  }

  const all = getLocalRestaurants();
  const rest = all[restaurantId];
  if (rest && rest.namedTemplates) {
    const list = Object.keys(rest.namedTemplates).map((k) => rest.namedTemplates[k]);
    list.sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id));
    return list;
  }
  return [];
}

// 19. Guardar Plantilla con Nombre
async function dbSaveNamedTemplate(restaurantId, templateName, templateData) {
  const normKey = templateName.trim();
  const docData = {
    id: normKey,
    name: normKey,
    ...templateData,
    updatedAt: new Date().toISOString()
  };

  if (isUsingFirebase()) {
    const db = getFirestoreDb();
    await db
      .collection('restaurants')
      .doc(restaurantId)
      .collection('named_templates')
      .doc(normKey)
      .set(docData, { merge: true });
  }

  const all = getLocalRestaurants();
  const rest = all[restaurantId];
  if (rest) {
    if (!rest.namedTemplates) rest.namedTemplates = {};
    rest.namedTemplates[normKey] = docData;
    saveLocalRestaurants(all);
  }
  return docData;
}

// 20. Eliminar Plantilla con Nombre
async function dbDeleteNamedTemplate(restaurantId, templateName) {
  const normKey = templateName.trim();
  if (isUsingFirebase()) {
    const db = getFirestoreDb();
    await db
      .collection('restaurants')
      .doc(restaurantId)
      .collection('named_templates')
      .doc(normKey)
      .delete();
  }

  const all = getLocalRestaurants();
  const rest = all[restaurantId];
  if (rest && rest.namedTemplates) {
    delete rest.namedTemplates[normKey];
    saveLocalRestaurants(all);
  }
}
