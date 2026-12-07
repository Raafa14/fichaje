// =============================================================================
// GASTROTIME - ORQUESTACIÓN PRINCIPAL, VISTAS Y LISTENERS EN TIEMPO REAL
// =============================================================================

/**
 * Muestra la vista del Terminal de Fichaje y oculta el Panel de Control.
 */
function showTerminalView() {
  document.getElementById('terminal-section').classList.remove('hidden');
  document.getElementById('admin-section').classList.add('hidden');
  document.getElementById('nav-terminal').classList.add('active');
  document.getElementById('nav-admin').classList.remove('active');
  renderTerminalWorkers();
}

/**
 * Muestra el Panel de Control Semanal y oculta el Terminal de Fichaje.
 */
async function showAdminView() {
  document.getElementById('terminal-section').classList.add('hidden');
  document.getElementById('admin-section').classList.remove('hidden');
  document.getElementById('nav-terminal').classList.remove('active');
  document.getElementById('nav-admin').classList.add('active');
  // Mantener botón y panel de subpestaña sincronizados
  switchAdminSubTab(currentAdminSubTab || 'cuadrante');

  // Inicializar semana seleccionada a la semana actual si no está definida
  if (!selectedWeekMonday) {
    selectedWeekMonday = getMondayOfDate(new Date());
  }

  await loadAndRenderSelectedWeek();
  await refreshHistoricalWeeksDropdown();
  renderAdminWorkersList();
}

/**
 * Configura los observadores en tiempo real (onSnapshot) de Firestore.
 * Sincroniza al instante trabajadores, fichajes semanales y estación de impresión.
 * @param {string} restaurantId 
 */
function setupFirestoreListeners(restaurantId) {
  teardownFirestoreListeners();

  if (!isUsingFirebase()) {
    // Modo local: cargar la semana anterior para los turnos del domingo que acaban el lunes
    dbLoadPreviousWeekRecord(restaurantId).then(() => renderTerminalWorkers());
    return;
  }
  const db = getFirestoreDb();

  // 1. Escuchar lista de trabajadores activos
  unsubscribeWorkers = db
    .collection('restaurants')
    .doc(restaurantId)
    .collection('workers')
    .where('active', '==', true)
    .onSnapshot(
      (snapshot) => {
        const updated = [];
        snapshot.forEach((doc) => updated.push({ ...doc.data(), id: doc.data().id || doc.id }));
        currentWorkers = deduplicateWorkers(updated);
        renderTerminalWorkers();
        if (!document.getElementById('admin-section').classList.contains('hidden')) {
          renderWeeklyTable();
          renderAdminWorkersList();
        }
      },
      (err) => console.warn('Error escuchando trabajadores:', err)
    );

  // 2. Escuchar la semana actual y la anterior (turnos que cruzan la medianoche)
  resubscribeWeekListeners(restaurantId);

  // 3. Estación de Impresión (PC)
  if (isPrintStation()) {
    startPrintStationService(restaurantId);
  }

  // 4. Escuchar estado de conexión de la estación de impresión (para móviles)
  listenPrintStationStatus(restaurantId);
}

let unsubscribePreviousWeek = null;
let lastSeenDayKey = null;

/**
 * (Re)suscribe la semana actual y la anterior. Se llama al iniciar y cuando
 * cambia la semana con la app abierta (domingo -> lunes a medianoche).
 * @param {string} restaurantId
 */
function resubscribeWeekListeners(restaurantId) {
  if (unsubscribeCurrentWeek) {
    unsubscribeCurrentWeek();
    unsubscribeCurrentWeek = null;
  }
  if (unsubscribePreviousWeek) {
    unsubscribePreviousWeek();
    unsubscribePreviousWeek = null;
  }
  if (!isUsingFirebase()) return;
  const db = getFirestoreDb();
  const weeksRef = db.collection('restaurants').doc(restaurantId).collection('weekly_records');

  const currentMonday = getMondayOfDate(new Date());
  const currentWeekId = getWeekId(currentMonday);
  const prevMonday = new Date(currentMonday);
  prevMonday.setDate(prevMonday.getDate() - 7);
  const prevWeekId = getWeekId(prevMonday);

  const adminVisible = () => !document.getElementById('admin-section').classList.contains('hidden');

  unsubscribeCurrentWeek = weeksRef.doc(currentWeekId).onSnapshot(
    (doc) => {
      if (doc.exists) {
        currentWeekRecord = doc.data();
        if (!currentWeekRecord.weekId) currentWeekRecord.weekId = currentWeekId;
        renderTerminalWorkers();
        if (selectedWeekMonday && isSameDate(selectedWeekMonday, currentMonday) && adminVisible()) {
          selectedWeekRecord = currentWeekRecord;
          renderWeeklyTable();
        }
      }
    },
    (err) => console.warn('Error escuchando semana actual:', err)
  );

  unsubscribePreviousWeek = weeksRef.doc(prevWeekId).onSnapshot(
    (doc) => {
      previousWeekRecord = doc.exists ? { weekId: prevWeekId, ...doc.data() } : null;
      renderTerminalWorkers();
      if (selectedWeekMonday && isSameDate(selectedWeekMonday, prevMonday) && adminVisible() && previousWeekRecord) {
        selectedWeekRecord = previousWeekRecord;
        renderWeeklyTable();
      }
    },
    (err) => console.warn('Error escuchando semana anterior:', err)
  );
}

/**
 * Vigila el cambio de día con la app abierta: refresca el terminal (los turnos
 * abiertos de ayer siguen "en turno") y, si empieza semana nueva, carga la semana.
 */
function startDayChangeWatcher() {
  const dayKey = () => getWeekId(new Date()); // YYYY-MM-DD de hoy
  lastSeenDayKey = dayKey();
  setInterval(async () => {
    const key = dayKey();
    if (key === lastSeenDayKey) return;
    lastSeenDayKey = key;
    if (!activeRestaurant) return;
    const monday = getMondayOfDate(new Date());
    const weekId = getWeekId(monday);
    try {
      if (!currentWeekRecord || (currentWeekRecord.weekId && currentWeekRecord.weekId !== weekId)) {
        currentWeekRecord = await dbGetOrCreateWeekRecord(activeRestaurant.id, monday, currentWorkers);
        if (isUsingFirebase()) resubscribeWeekListeners(activeRestaurant.id);
      }
      if (!isUsingFirebase()) await dbLoadPreviousWeekRecord(activeRestaurant.id);
    } catch (err) {
      console.warn('Error al cambiar de día:', err);
    }
    renderTerminalWorkers();
  }, 30000);
}

/**
 * Cancela todas las suscripciones activas a Firestore para evitar fugas de memoria.
 */
function teardownFirestoreListeners() {
  if (unsubscribeWorkers) {
    unsubscribeWorkers();
    unsubscribeWorkers = null;
  }
  if (unsubscribeCurrentWeek) {
    unsubscribeCurrentWeek();
    unsubscribeCurrentWeek = null;
  }
  if (unsubscribePreviousWeek) {
    unsubscribePreviousWeek();
    unsubscribePreviousWeek = null;
  }
  if (unsubscribeSelectedWeek) {
    unsubscribeSelectedWeek();
    unsubscribeSelectedWeek = null;
  }
  stopPrintStationService();
  if (unsubscribeStationStatus) {
    unsubscribeStationStatus();
    unsubscribeStationStatus = null;
  }
}

/**
 * Inicialización de la aplicación al cargar el DOM.
 */
document.addEventListener('DOMContentLoaded', async () => {
  startLiveClock();
  startDayChangeWatcher();

  // Restaurar sesión activa si existe y no ha expirado (1 mes de validez)
  const savedSession = localStorage.getItem(SESSION_KEY);
  if (savedSession) {
    try {
      const parsed = JSON.parse(savedSession);
      const now = Date.now();

      // Comprobar expiración tras 1 mes (30 días)
      if (parsed.loginTimestamp && (now - parsed.loginTimestamp > SESSION_EXPIRATION_MS)) {
        console.info('Sesión caducada tras 1 mes de inactividad.');
        localStorage.removeItem(SESSION_KEY);
        showToast('Tu sesión ha expirado tras 1 mes. Por favor, inicia sesión de nuevo.');
        return;
      }

      // Si no tenía timestamp previo, inicializarlo con la fecha actual
      if (!parsed.loginTimestamp) {
        parsed.loginTimestamp = now;
        localStorage.setItem(SESSION_KEY, JSON.stringify(parsed));
      }

      if (parsed && parsed.id) {
        await restoreSession(parsed);
      }
    } catch (e) {
      console.warn('Error restaurando sesión:', e);
      localStorage.removeItem(SESSION_KEY);
    }
  }
});

/**
 * Restaura la sesión del restaurante, cargando datos de Firestore o LocalStorage.
 * @param {Object} sessionObj 
 */
async function restoreSession(sessionObj) {
  try {
    activeRestaurant = sessionObj;

    // Sincronizar datos frescos desde Firestore si está disponible
    if (isUsingFirebase()) {
      const db = getFirestoreDb();
      if (db) {
        try {
          const docSnap = await db.collection('restaurants').doc(activeRestaurant.id).get();
          if (docSnap.exists) {
            activeRestaurant = { ...activeRestaurant, ...docSnap.data(), id: docSnap.id };
            saveActiveSession(activeRestaurant, false);
          } else {
            const allLocal = getLocalRestaurants();
            if (allLocal[activeRestaurant.id]) {
              await autoMigrateRestaurantToFirestore(activeRestaurant.id, allLocal[activeRestaurant.id]);
            }
          }
        } catch (dbErr) {
          console.warn('Sincronización inicial con Firestore:', dbErr);
        }
      }
    }

    currentWorkers = await dbLoadWorkers(activeRestaurant.id);
    const currentMonday = getMondayOfDate(new Date());
    currentWeekRecord = await dbGetOrCreateWeekRecord(activeRestaurant.id, currentMonday, currentWorkers);

    openAppView(activeRestaurant);
    setupFirestoreListeners(activeRestaurant.id);
  } catch (err) {
    console.warn('No se pudo restaurar sesión activa:', err);
    localStorage.removeItem(SESSION_KEY);
  }
}
