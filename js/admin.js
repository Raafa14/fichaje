// =============================================================================
// GASTROTIME - CONTROL SEMANAL (ADMIN), HORAS, TRABAJADORES Y AJUSTES
// =============================================================================

// --- GESTIÓN DEL PIN DE ADMINISTRADOR ---

function requestAdminAccess() {
  if (!activeRestaurant) return;

  const modal = document.getElementById('pin-modal');
  const title = document.getElementById('pin-modal-title');
  const desc = document.getElementById('pin-modal-desc');
  const btn = document.getElementById('pin-submit-btn');
  const input = document.getElementById('pin-input');
  const errorEl = document.getElementById('pin-error');

  input.value = '';
  errorEl.classList.add('hidden');

  const hasMasterPin = typeof MASTER_ADMIN_PIN === 'string' && MASTER_ADMIN_PIN.trim().length === 4;
  if (!activeRestaurant.adminPin && !hasMasterPin) {
    pinModalMode = 'create';
    title.textContent = 'Crea tu PIN de Administrador';
    desc.textContent = 'Elige un PIN de 4 dígitos para proteger el Control Semanal.';
    btn.textContent = 'Guardar PIN';
  } else {
    pinModalMode = 'verify';
    title.textContent = 'Control Semanal Protegido';
    desc.textContent = 'Introduce tu PIN de 4 dígitos para acceder.';
    btn.textContent = 'Entrar';
  }

  cancelModalClose(modal);
  modal.classList.remove('hidden');
  lockBodyScroll();
  setTimeout(() => input.focus(), 50);
}

function openChangePinModal() {
  pinModalMode = 'change';
  document.getElementById('pin-modal-title').textContent = 'Cambiar PIN de Administrador';
  document.getElementById('pin-modal-desc').textContent = 'Introduce el nuevo PIN de 4 dígitos.';
  document.getElementById('pin-submit-btn').textContent = 'Actualizar PIN';
  document.getElementById('pin-input').value = '';
  document.getElementById('pin-error').classList.add('hidden');
  cancelModalClose(document.getElementById('pin-modal'));
  document.getElementById('pin-modal').classList.remove('hidden');
  lockBodyScroll();
  setTimeout(() => document.getElementById('pin-input').focus(), 50);
}

function closePinModal() {
  hideModalAnimated(document.getElementById('pin-modal'));
  unlockBodyScroll();
  pendingActionAfterPin = null;
}

function handlePinAutoInput(inputEl) {
  const pin = inputEl.value.trim();
  if (pin.length === 4) {
    processPinValidation(pin, inputEl);
  }
}

async function processPinValidation(pin, inputEl) {
  const errorEl = document.getElementById('pin-error');
  if (!/^\d{4}$/.test(pin)) {
    if (errorEl) {
      errorEl.textContent = 'El PIN debe tener exactamente 4 números.';
      errorEl.classList.remove('hidden');
    }
    return;
  }

  if (pinModalMode === 'create') {
    activeRestaurant.adminPin = pin;
    await dbUpdateAdminPin(activeRestaurant.id, pin);
    saveActiveSession(activeRestaurant, false);
    closePinModal();
    showAdminView();
    showToast('PIN de Administrador guardado.');
  } else if (pinModalMode === 'change') {
    activeRestaurant.adminPin = pin;
    await dbUpdateAdminPin(activeRestaurant.id, pin);
    saveActiveSession(activeRestaurant, false);
    closePinModal();
    showToast('PIN de Administrador actualizado.');
  } else {
    const isMasterValid = typeof MASTER_ADMIN_PIN === 'string' && MASTER_ADMIN_PIN.trim().length === 4 && pin === MASTER_ADMIN_PIN.trim();
    const isDbValid = activeRestaurant.adminPin && pin === activeRestaurant.adminPin;

    if (isDbValid || isMasterValid) {
      if (errorEl) errorEl.classList.add('hidden');
      closePinModal();
      if (pendingActionAfterPin === 'openPrintModal') {
        pendingActionAfterPin = null;
        showAdminView();
        openPrintModal();
      } else {
        showAdminView();
      }
    } else {
      if (errorEl) {
        errorEl.textContent = 'PIN incorrecto.';
        errorEl.classList.remove('hidden');
      }
      if (inputEl) {
        inputEl.classList.add('shake');
        setTimeout(() => {
          inputEl.value = '';
          inputEl.classList.remove('shake');
          inputEl.focus();
        }, 360);
      }
    }
  }
}

async function handlePinSubmit(e) {
  if (e) e.preventDefault();
  const inputEl = document.getElementById('pin-input');
  const pin = inputEl ? inputEl.value.trim() : '';
  await processPinValidation(pin, inputEl);
}

// --- NAVEGADOR DE SEMANAS E HISTORIAL PERMANENTE ---

// Cambia la semana en visualización (+1 o -1 semana)
async function navigateWeek(delta) {
  if (!selectedWeekMonday) {
    selectedWeekMonday = getMondayOfDate(new Date());
  }
  selectedWeekMonday.setDate(selectedWeekMonday.getDate() + delta * 7);
  await loadAndRenderSelectedWeek();
}

// Vuelve a la semana actual en curso
async function goToCurrentWeek() {
  selectedWeekMonday = getMondayOfDate(new Date());
  await loadAndRenderSelectedWeek();
}

// Carga una semana seleccionada desde el menú desplegable del historial
async function handleSelectHistoricalWeek(weekId) {
  if (!weekId) return;
  const parts = weekId.split('-');
  if (parts.length === 3) {
    selectedWeekMonday = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    await loadAndRenderSelectedWeek();
  }
}

async function loadAndRenderSelectedWeek() {
  if (!activeRestaurant) return;

  const loadingWeekId = selectedWeekMonday ? getWeekId(selectedWeekMonday) : null;
  if (loadingWeekId !== selectionWeekId) {
    selectedWorkerIds.clear();
    selectionWeekId = loadingWeekId;
  }

  const currentMonday = getMondayOfDate(new Date());
  const isCurrentWeek = isSameDate(selectedWeekMonday, currentMonday);
  const isPastWeek = selectedWeekMonday < currentMonday;

  const rangeText = getWeekRangeText(selectedWeekMonday);
  const weekTitleEl = document.getElementById('selected-week-title');
  const printRangeEl = document.getElementById('print-week-range');
  const screenRangeEl = document.getElementById('screen-week-range');
  const statusBadge = document.getElementById('week-status-badge');
  const currentWeekQuickBtn = document.getElementById('btn-current-week-quick');
  const deleteWeekBtn = document.getElementById('btn-delete-week');

  if (weekTitleEl) weekTitleEl.textContent = rangeText;
  if (printRangeEl) printRangeEl.textContent = rangeText;
  if (screenRangeEl) screenRangeEl.textContent = `${rangeText} — Registro semanal oficial.`;

  if (deleteWeekBtn) {
    deleteWeekBtn.classList.toggle('hidden', !isPastWeek);
  }

  if (statusBadge) {
    if (isCurrentWeek) {
      statusBadge.innerHTML = '<span class="status-dot-pulse"></span> Semana actual en curso';
      statusBadge.className = 'badge-status-pill active';
    } else if (isPastWeek) {
      statusBadge.innerHTML = '<span class="status-dot-pulse historical"></span> Registro Histórico Guardado';
      statusBadge.className = 'badge-status-pill historical';
    } else {
      statusBadge.innerHTML = '<span class="status-dot-pulse" style="background:#94a3b8;"></span> Semana futura';
      statusBadge.className = 'badge-status-pill';
    }
  }

  if (currentWeekQuickBtn) {
    currentWeekQuickBtn.classList.toggle('active-week-btn', isCurrentWeek);
  }

  selectedWeekRecord = await dbGetOrCreateWeekRecord(activeRestaurant.id, selectedWeekMonday, currentWorkers);
  renderWeeklyTable();
  renderAdminWorkersList();
}

// Elimina permanentemente una semana histórica anterior de la base de datos
async function handleDeleteSelectedWeek() {
  if (!activeRestaurant || !selectedWeekMonday) return;
  const currentMonday = getMondayOfDate(new Date());
  if (isSameDate(selectedWeekMonday, currentMonday)) {
    alert('No se puede eliminar la semana en curso.');
    return;
  }

  const weekId = getWeekId(selectedWeekMonday);
  const weekRange = getWeekRangeText(selectedWeekMonday);

  const activeCount = countWorkersWithActiveShift(selectedWeekRecord, weekId);
  if (activeCount > 0) {
    alert(
      `No se puede eliminar la "${weekRange}" porque hay ${activeCount === 1 ? '1 trabajador' : activeCount + ' trabajadores'} en turno ahora mismo.\n\n` +
      `Usa "Borrar todas las horas": borra el resto y conserva el turno en curso.`
    );
    return;
  }

  const confirmed = confirm(
    `¿Estás seguro de que deseas eliminar permanentemente de la base de datos el registro de la "${weekRange}"?\n\nEsta acción borrará todas las horas registradas de esa semana.`
  );
  if (!confirmed) return;

  try {
    await dbDeleteHistoricalWeek(activeRestaurant.id, weekId);
    showToast('Registro de la semana eliminado de la base de datos.');
    await refreshHistoricalWeeksDropdown();
    await goToCurrentWeek();
  } catch (err) {
    console.error('Error al eliminar semana:', err);
    showToast('Error al eliminar semana: ' + err.message);
  }
}

// Aplica un registro semanal recién borrado a la memoria (semana seleccionada,
// semana actual o anterior) para que terminal y cuadrante se vean al momento
function applyClearedWeekRecord(weekId, updated, workerId = null) {
  if (updated) {
    if (!updated.weekId) updated.weekId = weekId;
    selectedWeekRecord = updated;
  } else if (selectedWeekRecord) {
    clearWeekRecordHours(selectedWeekRecord, weekId, workerId);
  }
  const rec = selectedWeekRecord;
  const currentId = getWeekId(getMondayOfDate(new Date()));
  if (weekId === currentId) {
    currentWeekRecord = rec;
  } else if (typeof previousWeekRecord !== 'undefined' && previousWeekRecord && previousWeekRecord.weekId === weekId) {
    previousWeekRecord = rec;
  }
}

// Texto del aviso cuando hay trabajadores en turno que no se van a borrar
function activeShiftNotice(count) {
  if (!count) return '';
  return count === 1
    ? 'Hay 1 trabajador en turno ahora mismo: su turno en curso y los fichajes de ese día NO se borran.'
    : `Hay ${count} trabajadores en turno ahora mismo: sus turnos en curso y los fichajes de ese día NO se borran.`;
}

// Borra las horas de un empleado específico en la semana seleccionada (SIN eliminar al trabajador)
// Si está en turno, se conserva su turno en curso y los fichajes de ese día.
async function handleClearWorkerWeekHours(workerId) {
  if (!activeRestaurant || !selectedWeekMonday) return;
  const weekId = getWeekId(selectedWeekMonday);
  const weekRange = getWeekRangeText(selectedWeekMonday);

  const wData =
    (selectedWeekRecord && selectedWeekRecord.workers && selectedWeekRecord.workers[workerId]) ||
    currentWorkers.find((w) => String(w.id) === String(workerId));
  const workerName = wData ? wData.name : 'este empleado';
  const isActive = countWorkersWithActiveShift(selectedWeekRecord, weekId, workerId) > 0;

  const confirmed = confirm(
    `¿Deseas borrar y reiniciar a 0h las horas de ${workerName} para la "${weekRange}"?\n\n` +
    (isActive ? `${workerName} está en turno ahora mismo: su turno en curso y los fichajes de ese día NO se borran.\n\n` : '') +
    `(El trabajador seguirá dado de alta en la plantilla, solo se borran sus horas de esta semana)`
  );
  if (!confirmed) return;

  try {
    const updated = await dbClearWorkerWeekHours(activeRestaurant.id, weekId, String(workerId));
    applyClearedWeekRecord(weekId, updated, String(workerId));

    renderTerminalWorkers();
    renderWeeklyTable();
    await refreshHistoricalWeeksDropdown();
    showToast(
      isActive
        ? `Horas de ${workerName} borradas. Se conserva su turno en curso.`
        : `Horas de ${workerName} borradas para esta semana.`
    );
  } catch (err) {
    console.error('Error al borrar horas del trabajador:', err);
    showToast('Error al borrar horas: ' + err.message);
  }
}

// Borra un único fichaje (un turno de un día) de un empleado en la semana seleccionada
async function handleDeleteShift(workerId, day, index) {
  if (!activeRestaurant || !selectedWeekMonday || !selectedWeekRecord) return;
  const weekId = getWeekId(selectedWeekMonday);
  const wRec = selectedWeekRecord.workers && selectedWeekRecord.workers[workerId];
  const shift = wRec && wRec.shifts && wRec.shifts[day] && wRec.shifts[day][index];
  if (!shift) return;
  const workerName = wRec.name || 'este empleado';
  const label = `${shift.in} - ${shift.out || 'Activo'}`;

  if (!confirm(`¿Borrar el fichaje ${label} del ${day.toLowerCase()} de ${workerName}?`)) return;

  try {
    const updated = await dbDeleteShift(activeRestaurant.id, weekId, String(workerId), day, index);
    if (!updated) {
      showToast('No se encontró ese fichaje. Recarga la semana e inténtalo de nuevo.');
      return;
    }
    selectedWeekRecord = updated;
    if (currentWeekRecord && (currentWeekRecord.weekId === weekId || isSameDate(selectedWeekMonday, getMondayOfDate(new Date())))) {
      currentWeekRecord = updated;
    } else if (typeof previousWeekRecord !== 'undefined' && previousWeekRecord && previousWeekRecord.weekId === weekId) {
      previousWeekRecord = updated;
    }
    renderTerminalWorkers();
    renderWeeklyTable();
    await refreshHistoricalWeeksDropdown();
    showToast(`Fichaje ${label} del ${day.toLowerCase()} borrado.`);
  } catch (err) {
    console.error('Error al borrar fichaje:', err);
    showToast('Error al borrar fichaje: ' + err.message);
  }
}

// --- SELECCIÓN DE TRABAJADORES EN EL CUADRANTE (borrar horas de los marcados) ---

const selectedWorkerIds = new Set();
let selectionWeekId = null;

function toggleWorkerSelection(workerId, checked) {
  if (checked) selectedWorkerIds.add(String(workerId));
  else selectedWorkerIds.delete(String(workerId));
  updateSelectionControls();
}

function getShownWorkerCheckboxes() {
  return [...document.querySelectorAll('#weekly-table-body .worker-select-cb')];
}

function toggleSelectAllWorkers() {
  const boxes = getShownWorkerCheckboxes();
  const allSelected = boxes.length > 0 && boxes.every((cb) => selectedWorkerIds.has(cb.value));
  boxes.forEach((cb) => {
    cb.checked = !allSelected;
    if (allSelected) selectedWorkerIds.delete(cb.value);
    else selectedWorkerIds.add(cb.value);
  });
  updateSelectionControls();
}

function updateSelectionControls() {
  const count = selectedWorkerIds.size;
  const btn = document.getElementById('btn-clear-selected');
  const label = document.getElementById('btn-clear-selected-label');
  if (btn) btn.disabled = count === 0;
  if (label) label.textContent = count ? `Borrar seleccionados (${count})` : 'Borrar seleccionados';

  const boxes = getShownWorkerCheckboxes();
  const allSelected = boxes.length > 0 && boxes.every((cb) => selectedWorkerIds.has(cb.value));
  const toggleBtn = document.getElementById('btn-toggle-select-all');
  if (toggleBtn) {
    toggleBtn.disabled = boxes.length === 0;
    toggleBtn.textContent = allSelected ? 'Quitar selección' : 'Seleccionar todos';
    toggleBtn.setAttribute('aria-pressed', allSelected ? 'true' : 'false');
  }
  boxes.forEach((cb) => {
    const row = cb.closest('tr');
    if (row) row.classList.toggle('is-selected', selectedWorkerIds.has(cb.value));
  });
}

// Borra las horas de los trabajadores marcados en la semana seleccionada.
// Igual que el resto de borrados: nunca quita un turno en curso ni los fichajes de ese día.
async function handleClearSelectedWorkersHours() {
  if (!activeRestaurant || !selectedWeekMonday || selectedWorkerIds.size === 0) return;
  const weekId = getWeekId(selectedWeekMonday);
  const weekRange = getWeekRangeText(selectedWeekMonday);
  const ids = [...selectedWorkerIds];

  const nameOf = (id) => {
    const rec = selectedWeekRecord && selectedWeekRecord.workers && selectedWeekRecord.workers[id];
    const w = currentWorkers.find((x) => String(x.id) === String(id));
    return (rec && rec.name) || (w && w.name) || 'Empleado';
  };
  const names = ids.map(nameOf);
  const activeNames = ids.filter((id) => countWorkersWithActiveShift(selectedWeekRecord, weekId, id) > 0).map(nameOf);

  const confirmed = confirm(
    `¿Borrar las horas de ${ids.length === 1 ? 'este trabajador' : `estos ${ids.length} trabajadores`} en la "${weekRange}"?\n\n` +
    `• ${names.join('\n• ')}\n\n` +
    (activeNames.length
      ? `En turno ahora mismo: ${activeNames.join(', ')}. Su turno en curso y los fichajes de ese día NO se borran.\n\n`
      : '') +
    `Esta acción no se puede deshacer. Los trabajadores seguirán dados de alta en la plantilla.`
  );
  if (!confirmed) return;

  const btn = document.getElementById('btn-clear-selected');
  if (btn) btn.disabled = true;
  try {
    const updated = await dbClearSelectedWorkersWeekHours(activeRestaurant.id, weekId, ids);
    if (updated) {
      applyClearedWeekRecord(weekId, updated);
    } else {
      ids.forEach((id) => applyClearedWeekRecord(weekId, null, id));
    }
    selectedWorkerIds.clear();

    renderTerminalWorkers();
    renderWeeklyTable();
    await refreshHistoricalWeeksDropdown();
    const base = ids.length === 1 ? `Horas de ${names[0]} borradas.` : `Horas de ${ids.length} trabajadores borradas.`;
    showToast(activeNames.length ? `${base} Se conservan los turnos en curso.` : base);
  } catch (err) {
    console.error('Error al borrar horas de los seleccionados:', err);
    showToast('Error al borrar horas: ' + err.message);
    updateSelectionControls();
  }
}

// Borra todas las horas de toda la semana de todos los empleados (SIN eliminar a los trabajadores)
// Nunca borra los turnos en curso (gente trabajando ahora) ni los fichajes de ese día.
async function handleClearAllWeekHours() {
  if (!activeRestaurant || !selectedWeekMonday) return;
  const weekId = getWeekId(selectedWeekMonday);
  const weekRange = getWeekRangeText(selectedWeekMonday);

  const recWorkers = (selectedWeekRecord && selectedWeekRecord.workers) || {};
  const workerCount = Object.keys(recWorkers).length;
  const totalText = (selectedWeekRecord && selectedWeekRecord.grandTotalFormatted) || '0h 00m';
  const activeCount = countWorkersWithActiveShift(selectedWeekRecord, weekId);
  const notice = activeShiftNotice(activeCount);

  const confirmed = confirm(
    `⚠️ BORRAR TODAS LAS HORAS\n\n` +
    `Se borrarán todos los fichajes de los ${workerCount} empleados de la "${weekRange}" (${totalText} en total) y quedarán a 0h.\n\n` +
    (notice ? notice + '\n\n' : '') +
    `Esta acción no se puede deshacer. Los trabajadores seguirán dados de alta en la plantilla.\n\n` +
    `¿Seguro que quieres borrarlo todo?`
  );
  if (!confirmed) return;

  try {
    const updated = await dbClearAllWeekHours(activeRestaurant.id, weekId);
    applyClearedWeekRecord(weekId, updated);

    renderTerminalWorkers();
    renderWeeklyTable();
    await refreshHistoricalWeeksDropdown();
    showToast(
      activeCount
        ? `Horas de la semana borradas. Se conservan ${activeCount === 1 ? '1 turno en curso' : activeCount + ' turnos en curso'}.`
        : `Cuadrante de la semana "${weekRange}" reiniciado a 0h.`
    );
  } catch (err) {
    console.error('Error al reiniciar cuadrante semanal:', err);
    showToast('Error al reiniciar cuadrante: ' + err.message);
  }
}

async function refreshHistoricalWeeksDropdown() {
  if (!activeRestaurant) return;
  const select = document.getElementById('history-weeks-select');
  if (!select) return;

  try {
    const list = await dbGetHistoricalWeeksList(activeRestaurant.id);
    select.innerHTML = '<option value="">-- Elige una semana guardada --</option>';

    const currentMonday = getMondayOfDate(new Date());
    const currentWeekId = getWeekId(currentMonday);

    list.forEach((item) => {
      const isCurr = item.weekId === currentWeekId;
      const opt = document.createElement('option');
      opt.value = item.weekId;
      opt.textContent = `${item.weekRange} (${item.grandTotalFormatted || '0h'}) ${isCurr ? '★ Actual' : ''}`;
      if (selectedWeekMonday && item.weekId === getWeekId(selectedWeekMonday)) {
        opt.selected = true;
      }
      select.appendChild(opt);
    });
  } catch (err) {
    console.warn('Error cargando historial de semanas:', err);
  }
}

// --- RENDERIZADO DEL CUADRANTE SEMANAL ---

function renderWeeklyTable() {
  const tbody = document.getElementById('weekly-table-body');
  if (!tbody) return;
  tbody.innerHTML = '';

  const weekRec = selectedWeekRecord || currentWeekRecord;
  if (!weekRec || !weekRec.workers) return;

  const currentMonday = getMondayOfDate(new Date());
  const isPastWeek = selectedWeekMonday ? selectedWeekMonday < currentMonday : false;

  let grandTotalMinutes = 0;

  // Horas sin borrar de semanas anteriores (js/pending.js): columnas Pendiente y A PAGAR
  const renderWeekId = selectedWeekMonday ? getWeekId(selectedWeekMonday) : weekRec.weekId;
  const pending = typeof getPendingHoursForWeek === 'function' ? getPendingHoursForWeek(renderWeekId) : null;
  const pendingByWorker = (pending && pending.byWorker) || {};
  let grandPendingMinutes = 0;

  const currentWorkerIdSet = new Set(currentWorkers.map((w) => String(w.id)));

  // En la semana en curso (o futura), mostrar estrictamente los trabajadores activos
  // En semanas pasadas, mostrar trabajadores con horas registradas o activos
  let workerIds;
  if (!isPastWeek) {
    workerIds = currentWorkerIdSet;
  } else {
    workerIds = new Set([
      ...currentWorkers.map((w) => String(w.id)),
      ...Object.keys(weekRec.workers || {}).filter((id) => {
        const rec = weekRec.workers[id];
        return rec && (calculateTotalMinutesForWorker(rec) > 0 || currentWorkerIdSet.has(String(id)));
      })
    ]);
  }
  // Quien tenga horas pendientes sale siempre, aunque ya no esté en la plantilla
  Object.keys(pendingByWorker).forEach((id) => workerIds.add(String(id)));

  if (workerIds.size === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="13" class="empty-table-cell">
          No hay trabajadores dados de alta esta semana. Añade a tu personal en el formulario superior.
        </td>
      </tr>
    `;
    const hoursSummaryEl = document.getElementById('week-hours-summary-num');
    if (hoursSummaryEl) {
      hoursSummaryEl.textContent = '0h 00m';
    }
    selectedWorkerIds.clear();
    updateSelectionControls();
    return;
  }

  workerIds.forEach((id) => {
    const wData =
      weekRec.workers[id] || currentWorkers.find((w) => String(w.id) === String(id)) || pendingByWorker[id];
    if (!wData) return;

    const workerRecord = weekRec.workers[id] || {
      name: wData.name,
      role: wData.role,
      shifts: {}
    };

    const totalMins = calculateTotalMinutesForWorker(workerRecord);
    grandTotalMinutes += totalMins;
    const pend = pendingByWorker[id];
    const pendMins = (pend && pend.minutes) || 0;
    grandPendingMinutes += pendMins;
    const pendingCellHtml = pendMins
      ? `${formatDuration(pendMins)}<small class="pending-days">${pend.days} ${pend.days === 1 ? 'día' : 'días'}</small>`
      : '—';

    const tr = document.createElement('tr');
    let daysHtml = '';

    DAYS_OF_WEEK.forEach((day) => {
      const list = (workerRecord.shifts && workerRecord.shifts[day]) || [];
      if (list.length === 0) {
        daysHtml += `<td data-label="${day}">—</td>`;
      } else {
        const delBtn = (i, label) =>
          `<button type="button" class="shift-delete-btn" onclick="handleDeleteShift('${id}', '${day}', ${i})" title="Borrar este fichaje" aria-label="Borrar fichaje ${label} del ${day}">×</button>`;
        const slots = list
          .map((s, i) => {
            if (!s.out) {
              return `<span class="shift-slot open-shift">${s.in} - Activo${delBtn(i, s.in + ' - Activo')}</span>`;
            }
            const nextDay =
              parseMinutes(s.out) < parseMinutes(s.in)
                ? '<span class="shift-next-day" title="Salida al día siguiente" aria-label="día siguiente">+1</span>'
                : '';
            return `<span class="shift-slot">${s.in} - ${s.out}${nextDay}${delBtn(i, s.in + ' - ' + s.out)}</span>`;
          })
          .join('');
        daysHtml += `<td data-label="${day}">${slots}</td>`;
      }
    });

    const actionBtnHtml = `
      <button type="button" class="btn-danger-sm btn-clear-hours" onclick="handleClearWorkerWeekHours('${id}')" title="Borrar horas y cuadrante de este empleado en esta semana">
        ${FLAT_TRASH_SVG} Borrar Horas
      </button>
    `;

    const workerRef = currentWorkers.find((w) => String(w.id) === String(id));
    const displayPin = (workerRef && workerRef.pin) || wData.pin;
    const workerPinText = displayPin ? `<br><span class="worker-pin-tag" title="PIN de fichaje">PIN: ${displayPin}</span>` : '<br><span class="worker-pin-tag no-pin">Sin PIN</span>';

    tr.innerHTML = `
      <td>
        <div class="worker-select-row">
          <label class="worker-select no-print" title="Seleccionar para borrar sus horas">
            <input type="checkbox" class="worker-select-cb" value="${id}" ${selectedWorkerIds.has(String(id)) ? 'checked' : ''} onchange="toggleWorkerSelection('${id}', this.checked)" aria-label="Seleccionar a ${workerRecord.name || wData.name}">
          </label>
          <div class="worker-select-info">
            <strong>${workerRecord.name || wData.name}</strong><br>
            <small>${workerRecord.role || wData.role}</small>
            ${workerPinText}
          </div>
        </div>
      </td>
      ${daysHtml}
      <td class="total-hours-cell" data-label="Total semana">${formatDuration(totalMins)}</td>
      <td class="pending-hours-cell${pendMins ? ' has-pending' : ''}" data-label="Pendiente sem. anteriores">${pendingCellHtml}</td>
      <td class="pay-total-cell" data-label="A pagar">${formatDuration(totalMins + pendMins)}</td>
      <td class="print-only-col"></td>
      <td class="no-print cell-actions" data-label="Acción">
        ${actionBtnHtml}
      </td>
    `;

    tbody.appendChild(tr);
  });

  // Fila de totales (semana, pendiente y a pagar)
  const totalTr = document.createElement('tr');
  totalTr.className = 'weekly-total-row';
  totalTr.innerHTML = `
    <td colspan="8" class="weekly-total-label">TOTAL</td>
    <td class="total-hours-cell" data-label="Total semana">${formatDuration(grandTotalMinutes)}</td>
    <td class="pending-hours-cell" data-label="Pendiente sem. anteriores">${grandPendingMinutes ? formatDuration(grandPendingMinutes) : '—'}</td>
    <td class="pay-total-cell" data-label="A pagar">${formatDuration(grandTotalMinutes + grandPendingMinutes)}</td>
    <td class="print-only-col"></td>
    <td class="no-print"></td>
  `;
  tbody.appendChild(totalTr);

  const hoursSummaryEl = document.getElementById('week-hours-summary-num');
  if (hoursSummaryEl) {
    hoursSummaryEl.textContent = formatDuration(grandTotalMinutes);
  }

  // Quitar de la selección a quien ya no aparece en el cuadrante
  const shown = new Set([...workerIds].map(String));
  [...selectedWorkerIds].forEach((id) => {
    if (!shown.has(id)) selectedWorkerIds.delete(id);
  });
  updateSelectionControls();
}

// --- GESTIÓN DE TRABAJADORES (ALTA Y BAJA) ---

async function handleAddWorker(e) {
  e.preventDefault();
  const nameInput = document.getElementById('worker-name');
  const roleSelect = document.getElementById('worker-role');
  const pinInput = document.getElementById('worker-pin');

  const name = nameInput.value.trim();
  const role = roleSelect.value;
  const pin = pinInput ? pinInput.value.trim() : '';

  if (!name || !activeRestaurant) return;

  if (pin && !/^\d{4}$/.test(pin)) {
    showToast('El PIN debe tener exactamente 4 números (ej: 1234).');
    if (pinInput) pinInput.focus();
    return;
  }

  if (pin && currentWorkers.some((w) => w.pin && String(w.pin).trim() === pin)) {
    showToast('Ese PIN ya lo usa otro trabajador. Elige un PIN distinto.');
    if (pinInput) pinInput.focus();
    return;
  }

  const alreadyExists = currentWorkers.some(
    (w) => w.name.trim().toLowerCase() === name.toLowerCase() && w.role.toLowerCase() === role.toLowerCase()
  );
  if (alreadyExists) {
    showToast(`Ya existe un trabajador registrado como "${name}" (${role}).`);
    return;
  }

  const newWorker = {
    id: Date.now(),
    name,
    role,
    pin: pin || ''
  };

  try {
    const submitBtn = e.target.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Guardando...';

    await dbAddWorker(activeRestaurant.id, newWorker);
    if (!isUsingFirebase()) {
      currentWorkers.push(newWorker);
    }
    currentWorkers = deduplicateWorkers(currentWorkers);

    nameInput.value = '';
    if (pinInput) pinInput.value = '';
    renderTerminalWorkers();
    renderAdminWorkersList();
    await loadAndRenderSelectedWeek();
    showToast(`Trabajador "${name}" (${role}) guardado con su PIN.`);
  } catch (err) {
    console.error('Error añadiendo trabajador:', err);
    showToast('Error al añadir trabajador: ' + err.message);
  } finally {
    const submitBtn = e.target.querySelector('button[type="submit"]');
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = '+ Añadir';
    }
  }
}

async function handleDeleteWorker(workerId) {
  if (!activeRestaurant) return;
  const worker = currentWorkers.find((w) => String(w.id) === String(workerId));
  const wName = worker ? worker.name : 'este trabajador';

  if (
    !confirm(
      `¿Eliminar definitivamente a ${wName} de la plantilla del restaurante?\n\nEsta acción borrará al trabajador de forma permanente del sistema, del terminal de fichaje y de la lista de personal.`
    )
  )
    return;

  try {
    await dbDeleteWorker(activeRestaurant.id, workerId);

    // Limpiar inmediatamente de memoria local para que desaparezca al instante del cuadrante y terminal
    currentWorkers = currentWorkers.filter((w) => String(w.id) !== String(workerId));
    if (currentWeekRecord && currentWeekRecord.workers) {
      delete currentWeekRecord.workers[workerId];
      delete currentWeekRecord.workers[String(workerId)];
    }
    if (selectedWeekRecord && selectedWeekRecord.workers) {
      delete selectedWeekRecord.workers[workerId];
      delete selectedWeekRecord.workers[String(workerId)];
    }

    renderTerminalWorkers();
    renderWeeklyTable();
    renderAdminWorkersList();
    showToast(`Trabajador "${wName}" eliminado permanentemente de la plantilla.`);
  } catch (err) {
    console.error('Error eliminando trabajador:', err);
    showToast('Error al eliminar trabajador.');
  }
}

// --- EDITAR TRABAJADOR (NOMBRE Y PIN) ---

function openEditWorkerModal(workerId) {
  const worker = currentWorkers.find((w) => String(w.id) === String(workerId));
  if (!worker) return;
  const modal = document.getElementById('edit-worker-modal');
  document.getElementById('edit-worker-id').value = String(worker.id);
  document.getElementById('edit-worker-name').value = worker.name || '';
  document.getElementById('edit-worker-pin').value = worker.pin ? String(worker.pin) : '';
  document.getElementById('edit-worker-desc').textContent =
    `Cambia el nombre o el PIN de fichaje de ${worker.name || 'este trabajador'}. Las horas registradas no se tocan.`;
  const errorEl = document.getElementById('edit-worker-error');
  errorEl.textContent = '';
  errorEl.classList.add('hidden');

  cancelModalClose(modal);
  modal.classList.remove('hidden');
  lockBodyScroll();
  setTimeout(() => document.getElementById('edit-worker-name').focus(), 50);
}

function closeEditWorkerModal() {
  const modal = document.getElementById('edit-worker-modal');
  if (modal) hideModalAnimated(modal);
  unlockBodyScroll();
}

function showEditWorkerError(msg, field) {
  const errorEl = document.getElementById('edit-worker-error');
  errorEl.textContent = msg;
  errorEl.classList.remove('hidden');
  if (field) document.getElementById(field).focus();
}

async function handleSaveWorkerEdit(e) {
  e.preventDefault();
  if (!activeRestaurant) return;
  const workerId = document.getElementById('edit-worker-id').value;
  const worker = currentWorkers.find((w) => String(w.id) === String(workerId));
  if (!worker) return;

  const name = document.getElementById('edit-worker-name').value.trim().replace(/\s+/g, ' ');
  const pin = document.getElementById('edit-worker-pin').value.trim();
  const oldPin = worker.pin ? String(worker.pin).trim() : '';

  if (!name) return showEditWorkerError('El nombre no puede estar vacío.', 'edit-worker-name');
  // Sin PIN solo se permite si ya no tenía (lo elegirá en su primer fichaje)
  if (!(pin === '' && oldPin === '') && !/^\d{4}$/.test(pin)) {
    return showEditWorkerError('El PIN debe tener exactamente 4 números (ej: 1234).', 'edit-worker-pin');
  }
  const others = currentWorkers.filter((w) => String(w.id) !== String(workerId));
  if (pin && others.some((w) => w.pin && String(w.pin).trim() === pin)) {
    return showEditWorkerError('Ese PIN ya lo usa otro trabajador. Elige un PIN distinto.', 'edit-worker-pin');
  }
  const role = (worker.role || '').toLowerCase();
  if (others.some((w) => (w.name || '').trim().toLowerCase() === name.toLowerCase() && (w.role || '').toLowerCase() === role)) {
    return showEditWorkerError(`Ya existe otro trabajador llamado "${name}" (${worker.role}).`, 'edit-worker-name');
  }

  const changes = {};
  if (name !== worker.name) changes.name = name;
  if (pin !== oldPin) changes.pin = pin;
  if (Object.keys(changes).length === 0) {
    closeEditWorkerModal();
    return;
  }

  const submitBtn = document.getElementById('edit-worker-submit-btn');
  submitBtn.disabled = true;
  submitBtn.textContent = 'Guardando...';
  try {
    await dbUpdateWorker(activeRestaurant.id, workerId, changes);

    Object.assign(worker, changes);
    if (changes.name) {
      const wKey = String(workerId);
      [currentWeekRecord, selectedWeekRecord, typeof previousWeekRecord !== 'undefined' ? previousWeekRecord : null].forEach((rec) => {
        if (rec && rec.workers && rec.workers[wKey]) rec.workers[wKey].name = changes.name;
      });
    }

    renderTerminalWorkers();
    renderAdminWorkersList();
    renderWeeklyTable();
    closeEditWorkerModal();
    const what = changes.name && changes.pin !== undefined ? 'Nombre y PIN actualizados' : changes.name ? 'Nombre actualizado' : 'PIN actualizado';
    showToast(`${what}: ${name}.`);
  } catch (err) {
    console.error('Error editando trabajador:', err);
    showEditWorkerError('No se pudo guardar: ' + err.message);
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Guardar';
  }
}

// --- SUBPESTAÑAS DE CONTROL SEMANAL Y GESTIÓN DE PERSONAL ---

let currentAdminSubTab = 'cuadrante';

function switchAdminSubTab(tabName) {
  currentAdminSubTab = tabName;
  const cuadranteBtn = document.getElementById('subtab-cuadrante-btn');
  const personalBtn = document.getElementById('subtab-personal-btn');
  const cuadrantePane = document.getElementById('subtab-cuadrante-pane');
  const personalPane = document.getElementById('subtab-personal-pane');

  if (tabName === 'personal') {
    if (cuadranteBtn) cuadranteBtn.classList.remove('active');
    if (personalBtn) personalBtn.classList.add('active');
    if (cuadranteBtn) cuadranteBtn.setAttribute('aria-selected', 'false');
    if (personalBtn) personalBtn.setAttribute('aria-selected', 'true');
    if (cuadrantePane) cuadrantePane.classList.add('hidden');
    if (personalPane) personalPane.classList.remove('hidden');
    renderAdminWorkersList();
  } else {
    if (cuadranteBtn) cuadranteBtn.classList.add('active');
    if (personalBtn) personalBtn.classList.remove('active');
    if (cuadranteBtn) cuadranteBtn.setAttribute('aria-selected', 'true');
    if (personalBtn) personalBtn.setAttribute('aria-selected', 'false');
    if (cuadrantePane) cuadrantePane.classList.remove('hidden');
    if (personalPane) personalPane.classList.add('hidden');
    renderWeeklyTable();
  }
}

function renderAdminWorkersList() {
  const tbody = document.getElementById('admin-workers-table-body');
  const countBadge = document.getElementById('badge-total-workers');
  if (countBadge) {
    if (currentWorkers && currentWorkers.length > 0) {
      countBadge.textContent = currentWorkers.length;
      countBadge.style.display = 'inline-flex';
    } else {
      countBadge.style.display = 'none';
    }
  }
  if (!tbody) return;

  tbody.innerHTML = '';
  if (!currentWorkers || currentWorkers.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="5" class="empty-table-cell">
          No hay trabajadores registrados en la plantilla. Añade a tu primer empleado con el formulario superior.
        </td>
      </tr>
    `;
    return;
  }

  sortWorkersByStatus(currentWorkers.filter(Boolean)).forEach((worker) => {
    if (!worker) return;
    const workerName = worker.name ? String(worker.name) : 'Empleado';
    const workerRole = worker.role ? String(worker.role) : 'Terraza';
    const working = typeof isWorkerWorking === 'function' ? isWorkerWorking(worker.id) : false;
    const entryTime = typeof getActiveEntryTime === 'function' ? getActiveEntryTime(worker.id) : null;
    const tr = document.createElement('tr');

    const pinDisplay = worker.pin
      ? `<span class="worker-pin-tag">PIN: ${worker.pin}</span>`
      : `<span class="worker-pin-tag no-pin">Sin PIN</span>`;

    const statusDisplay = working
      ? `<span class="status-tag is-working">● En turno desde ${entryTime || ''}</span>`
      : `<span class="status-tag">Fuera de turno</span>`;

    const roleClass = workerRole === 'Encargado' ? 'role-encargado' : 'role-terraza';
    const initials = typeof getInitials === 'function' ? getInitials(workerName) : workerName.slice(0, 2).toUpperCase();

    tr.innerHTML = `
      <td>
        <div class="worker-cell">
          <div class="avatar">${initials}</div>
          <strong>${workerName}</strong>
        </div>
      </td>
      <td data-label="Puesto">
        <span class="role-badge ${roleClass}">${workerRole}</span>
      </td>
      <td data-label="PIN Fichaje">${pinDisplay}</td>
      <td data-label="Estado">${statusDisplay}</td>
      <td class="cell-actions">
        <button type="button" class="btn-edit-sm" onclick="openEditWorkerModal('${worker.id}')" title="Editar nombre y PIN" aria-label="Editar nombre y PIN de ${workerName}">
          <svg class="flat-svg-icon icon-sm" viewBox="0 0 24 24"><path d="M12 20h9"></path><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"></path></svg>
          Editar
        </button>
        <button type="button" class="btn-danger-sm" onclick="handleDeleteWorker('${worker.id}')" title="Eliminar trabajador permanentemente de la empresa">
          <svg class="flat-svg-icon icon-sm" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
          Eliminar Trabajador
        </button>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

// --- AJUSTES DEL RESTAURANTE / LOCAL ---

function openSettingsModal() {
  if (!activeRestaurant) return;
  const modal = document.getElementById('settings-modal');
  const nameInput = document.getElementById('settings-rest-name');
  const pinInput = document.getElementById('settings-admin-pin');
  const stationCheckbox = document.getElementById('settings-is-print-station');

  if (nameInput) nameInput.value = activeRestaurant.name || '';
  if (pinInput) pinInput.value = activeRestaurant.adminPin || '';
  if (stationCheckbox) stationCheckbox.checked = isPrintStation();

  cancelModalClose(modal);
  modal.classList.remove('hidden');
  lockBodyScroll();
}

function closeSettingsModal() {
  const modal = document.getElementById('settings-modal');
  if (modal) hideModalAnimated(modal);
  unlockBodyScroll();
}

async function handleSaveSettings(e) {
  e.preventDefault();
  if (!activeRestaurant) return;

  const nameInput = document.getElementById('settings-rest-name');
  const pinInput = document.getElementById('settings-admin-pin');
  const stationCheckbox = document.getElementById('settings-is-print-station');

  const newName = nameInput ? nameInput.value.trim() : '';
  const newPin = pinInput ? pinInput.value.trim() : '';

  if (!newName) {
    alert('El nombre del restaurante no puede estar vacío.');
    return;
  }

  activeRestaurant.name = newName;
  activeRestaurant.nameLower = newName.toLowerCase();

  if (newPin) {
    if (!/^\d{4}$/.test(newPin)) {
      alert('El PIN debe tener exactamente 4 números.');
      return;
    }
    activeRestaurant.adminPin = newPin;
  }

  if (stationCheckbox) {
    setPrintStationEnabled(stationCheckbox.checked);
  }

  if (isUsingFirebase()) {
    const db = getFirestoreDb();
    const updateObj = {
      name: newName,
      nameLower: newName.toLowerCase()
    };
    if (newPin) updateObj.adminPin = newPin;
    await db.collection('restaurants').doc(activeRestaurant.id).update(updateObj);
  } else {
    const all = getLocalRestaurants();
    if (all[activeRestaurant.id]) {
      all[activeRestaurant.id].name = newName;
      if (newPin) all[activeRestaurant.id].adminPin = newPin;
      saveLocalRestaurants(all);
    }
  }

  saveActiveSession(activeRestaurant, false);

  const headerNameEl = document.getElementById('header-restaurant-name');
  const printTitleEl = document.getElementById('print-restaurant-title');
  if (headerNameEl) headerNameEl.textContent = newName;
  if (printTitleEl) printTitleEl.textContent = newName;

  closeSettingsModal();
  showToast(`Ajustes guardados. Nombre cambiado a "${newName}".`);
}
