(() => {
  'use strict';

  const Core = window.SeatingChartCore;
  const STORAGE_KEY = 'orchestra-seating-chart:v2';
  const SVG_NS = 'http://www.w3.org/2000/svg';
  // bgreco's chair palette, in its original order.
  const PALETTE = [
    '#000000', '#666666', '#ff0000', '#990000', '#ff9900', '#bf9000',
    '#00dd00', '#38761d', '#0088ff', '#0000ff', '#dd00dd', '#9900ff'
  ];

  const elements = Object.fromEntries(Object.entries({
    mainMode: '#main-mode', labelMode: '#label-mode', colorMode: '#color-mode',
    chartLibraryButton: '#chart-library-button', saveButton: '#save-button', discardButton: '#discard-button',
    saveStatus: '#save-status', libraryDialog: '#library-dialog', libraryCloseButton: '#library-close-button',
    chartLibrary: '#chart-library', chartLibraryCount: '#chart-library-count', newChartButton: '#new-chart-button',
    duplicateChartButton: '#duplicate-chart-button', deleteChartButton: '#delete-chart-button', chartTitle: '#chart-title',
    rowControls: '#row-controls', addRowButton: '#add-row-button', straightMinus: '#straight-minus',
    straightPlus: '#straight-plus', straightValue: '#straight-value', showNumbers: '#show-numbers',
    restartNumbers: '#restart-numbers', rowLetters: '#row-letters', showStands: '#show-stands',
    standsHint: '#stands-hint', flipChart: '#flip-chart', seatSizeMinus: '#seat-size-minus',
    seatSizePlus: '#seat-size-plus', seatSizeValue: '#seat-size-value', editColorsButton: '#edit-colors-button',
    undoButton: '#undo-button', redoButton: '#redo-button', printButton: '#print-button',
    exportButton: '#export-button', copyShareLinkButton: '#copy-share-link-button', syncButton: '#sync-button',
    syncCancelButton: '#sync-cancel-button', urlDialog: '#url-dialog', syncDialog: '#sync-dialog',
    syncStatus: '#sync-status', syncCodeInput: '#sync-code-input', syncError: '#sync-error',
    syncCreateButton: '#sync-create-button', syncUseButton: '#sync-use-button', syncNowButton: '#sync-now-button',
    syncCopyButton: '#sync-copy-button', syncOffButton: '#sync-off-button', syncDeleteButton: '#sync-delete-button',
    shareDialog: '#share-dialog', shareInput: '#share-input', shareCopy: '#share-copy',
    shareNote: '#share-note', shareGenerate: '#share-generate', shareRow: '#share-row',
    shareCloseButton: '#share-close-button', confirmDialog: '#confirm-dialog', confirmDialogMessage: '#confirm-dialog-message',
    confirmCancelButton: '#confirm-cancel-button', confirmOkButton: '#confirm-ok-button', fileDialog: '#file-dialog',
    fileDialogTitle: '#file-dialog-title', fileDialogText: '#file-dialog-text', fileCancelButton: '#file-cancel-button',
    fileActionButton: '#file-action-button', importBgrecoUrlButton: '#import-bgreco-url-button', importButton: '#import-button',
    importFileInput: '#import-file-input', resetButton: '#reset-button', labelCancelButton: '#label-cancel-button',
    labelModeTitle: '#label-mode-title', labelTextarea: '#label-textarea', labelSizeMinus: '#label-size-minus',
    labelSizePlus: '#label-size-plus', labelSizeValue: '#label-size-value', labelDoneButton: '#label-done-button',
    colorDoneButton: '#color-done-button', colorPalette: '#color-palette', customColorValue: '#custom-color-value',
    paintOutline: '#paint-outline', paintLabel: '#paint-label', resetColorsButton: '#reset-colors-button',
    urlCancelButton: '#url-cancel-button', bgrecoUrlInput: '#bgreco-url-input', urlImportError: '#url-import-error',
    urlImportButton: '#url-import-button', modeBanner: '#mode-banner', printedTitle: '#printed-title',
    chartSvg: '#chart-svg', rowLinesLayer: '#row-lines-layer', standsLayer: '#stands-layer',
    chairsLayer: '#chairs-layer', podiumLayer: '#podium-layer', chartNotes: '#chart-notes',
    notesCard: '#notes-card', printedNotes: '#printed-notes', toast: '#toast',
  }).map(([name, selector]) => [name, document.querySelector(selector)]));

  function openDialog(dialog) {
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
  }
  function closeDialog(dialog) {
    if (typeof dialog.close === 'function' && dialog.open) dialog.close();
    else dialog.removeAttribute('open');
  }
  function closeOnBackdrop(dialog, close) {
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) close();
    });
  }

  let state = loadState();
  let savedCharts = new Map(state.charts.map((chart) => [chart.id, JSON.stringify(chart)]));
  let mode = 'main';
  let printMode = false;
  let editingRowIndex = null;
  let labelPreviewSize = null;
  let selectedColor = '#000000';
  let undoStack = [];
  let redoStack = [];
  let toastTimer = null;

  // In-page confirmation dialog. (window.confirm is auto-dismissed by
  // some browsers and embedded webviews.)
  let confirmResolver = null;
  const confirmQueue = [];
  function confirmAction(message, options = {}) {
    if (confirmResolver) {
      // Queue instead of silently resolving as Cancel: a queued sync
      // conflict must never read as "Keep this device".
      return new Promise((resolve) => confirmQueue.push({ message, options, resolve }));
    }
    elements.confirmDialogMessage.textContent = message;
    elements.confirmOkButton.textContent = options.confirmLabel || 'OK';
    elements.confirmCancelButton.textContent = options.cancelLabel || 'Cancel';
    elements.confirmOkButton.classList.toggle('danger-quiet', Boolean(options.danger));
    return new Promise((resolve) => {
      confirmResolver = resolve;
      openDialog(elements.confirmDialog);
      elements.confirmCancelButton.focus();
    });
  }
  function settleConfirm(value) {
    if (!confirmResolver) return;
    const resolve = confirmResolver;
    confirmResolver = null;
    closeDialog(elements.confirmDialog);
    resolve(value);
    const next = confirmQueue.shift();
    if (next) confirmAction(next.message, next.options).then(next.resolve);
  }
  elements.confirmOkButton.addEventListener('click', () => settleConfirm(true));
  elements.confirmCancelButton.addEventListener('click', () => settleConfirm(false));
  elements.confirmDialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    settleConfirm(false);
  });
  closeOnBackdrop(elements.confirmDialog, () => settleConfirm(false));

  // Load/save interstitials explain the file round-trip before the
  // download or file picker happens.
  let fileDialogAction = null;
  function showFileDialog({ title, text, actionLabel, action }) {
    elements.fileDialogTitle.textContent = title;
    elements.fileDialogText.replaceChildren(...(Array.isArray(text) ? text : [text]));
    elements.fileActionButton.textContent = actionLabel;
    fileDialogAction = action;
    openDialog(elements.fileDialog);
    elements.fileActionButton.focus();
  }
  function closeFileDialog() {
    fileDialogAction = null;
    closeDialog(elements.fileDialog);
  }
  elements.fileCancelButton.addEventListener('click', closeFileDialog);
  elements.fileActionButton.addEventListener('click', () => {
    const action = fileDialogAction;
    closeFileDialog();
    if (action) action();
  });
  elements.fileDialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    closeFileDialog();
  });
  closeOnBackdrop(elements.fileDialog, closeFileDialog);
  let textEditSnapshot = null;

  function makeId(prefix = 'id') {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return `${prefix}-${window.crypto.randomUUID()}`;
    }
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function rowsFromCounts(counts) {
    return counts.map((count) => ({ count, labels: [], labelSize: 15 }));
  }
  function blankRows() { return rowsFromCounts([0, 0, 0, 0]); }
  function defaultRows() { return rowsFromCounts([8, 12, 16, 20, 12]); }

  function createChart(title) {
    const chart = {
      id: makeId('chart'),
      title,
      notes: '',
      rows: defaultRows(),
      straightRows: 1,
      showNumbers: true,
      restartNumbers: false,
      rowLetters: false,
      showStands: false,
      colorChairs: true,
      colorLabels: true,
      sharedStands: {},
      flip: false,
      seatSize: 100,
      podiumEnabled: false,
      podiumStand: true,
      slots: {}
    };

    return chart;
  }

  function defaultState() {
    const chart = createChart('New Band/Orchestra Chart');
    return { activeChartId: chart.id, charts: [chart] };
  }

  function validColor(value, fallback) {
    return /^#[0-9a-f]{6}$/i.test(String(value || '')) ? String(value) : fallback;
  }

  function normalizeChart(candidate) {
    if (!candidate || typeof candidate !== 'object') return null;
    const rows = Array.isArray(candidate.rows) && candidate.rows.length
      ? candidate.rows.slice(0, 16).map((row) => ({
          count: Core.clampInteger(row && row.count, 0, 40, 0),
          labels: Array.isArray(row && row.labels) ? row.labels.slice(0, 200).map((label) => String(label).slice(0, 500)) : [],
          labelSize: Number(Core.clamp(Number(row && row.labelSize) || 15, 8, 32, 15).toFixed(2))
        }))
      : blankRows();

    const slots = {};
    if (candidate.slots && typeof candidate.slots === 'object') {
      Object.entries(candidate.slots).forEach(([key, slot]) => {
        const [slotRow, slotColumn] = key.split(':').map(Number);
        if (!/^\d+:\d+$/.test(key) || slotRow >= 16 || slotColumn >= 40 || !slot || typeof slot !== 'object') return;
        slots[key] = {
          hidden: Boolean(slot.hidden),
          color: validColor(slot.color, Core.DEFAULT_SLOT.color),
          fillColor: validColor(slot.fillColor, Core.DEFAULT_SLOT.fillColor),
          stand: slot.stand !== false
        };
      });
    }

    return {
      id: String(candidate.id || makeId('chart')),
      title: String(candidate.title || '').slice(0, 500),
      notes: String(candidate.notes || '').slice(0, 20000),
      rows,
      straightRows: Core.clampInteger(candidate.straightRows, 0, rows.length, 0),
      showNumbers: candidate.showNumbers !== false,
      restartNumbers: Boolean(candidate.restartNumbers),
      rowLetters: Boolean(candidate.rowLetters),
      showStands: Boolean(candidate.showStands),
      colorChairs: candidate.colorChairs !== false,
      colorLabels: candidate.colorLabels !== false,
      sharedStands: candidate.sharedStands && typeof candidate.sharedStands === 'object'
        ? Object.fromEntries(Object.entries(candidate.sharedStands)
            .filter(([key, value]) => {
              const [standRow, standColumn] = key.split(':').map(Number);
              return /^\d+:\d+$/.test(key) && standRow < 16 && standColumn < 39 && value === true;
            }))
        : {},
      flip: Boolean(candidate.flip),
      seatSize: Core.clampInteger(candidate.seatSize, 50, 200, 100),
      podiumEnabled: candidate.podiumEnabled !== false,
      podiumStand: candidate.podiumStand !== false,
      slots
    };
  }

  // The library is stored as reference-format charts plus which one
  // is open. There is no app-specific chart format.
  function stateFromLibraryData(data) {
    if (!data || !Array.isArray(data.charts) || !data.charts.length) return null;
    const charts = data.charts.slice(0, 100)
      .map((chartData) => Core.parseBgrecoText(JSON.stringify(chartData)))
      .filter(Boolean)
      .map((chart) => normalizeChart({ ...chart, id: makeId('chart') }));
    if (!charts.length) return null;
    const activeIndex = Math.min(Math.max(0, data.activeIndex || 0), charts.length - 1);
    return { activeChartId: charts[activeIndex].id, charts };
  }

  function libraryDataFromCharts(charts, activeChartId) {
    const activeIndex = Math.max(0, charts.findIndex((chart) => chart.id === activeChartId));
    return { activeIndex, charts: charts.map((chart) => Core.chartToBgrecoData(chart)) };
  }

  function loadState() {
    let saved = null;
    try {
      saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        const fromLibrary = stateFromLibraryData(parsed);
        if (fromLibrary) return fromLibrary;
        throw new Error('Saved seating-chart data has an invalid shape.');
      }
    } catch (error) {
      console.warn('Could not load saved seating charts.', error);
      if (saved) {
        try {
          const backupKey = `${STORAGE_KEY}:corrupt-backup`;
          if (!window.localStorage.getItem(backupKey)) {
            window.localStorage.setItem(backupKey, saved);
          }
        } catch (backupError) {
          console.warn('Could not preserve corrupt seating-chart data.', backupError);
        }
      }
    }
    return defaultState();
  }

  // Saving is explicit and per chart: edits live in memory until
  // Save is pressed, and Save/Revert act on the open chart only.
  // Other charts keep their own unsaved state in the background.
  function chartDirty(chart) {
    return savedCharts.get(chart.id) !== JSON.stringify(chart);
  }

  function isDirty() {
    return chartDirty(activeChart());
  }

  function anyDirty() {
    return state.charts.some(chartDirty);
  }

  function updateSaveUi() {
    const dirty = isDirty();
    const otherDirty = state.charts.some((chart) => chart.id !== state.activeChartId && chartDirty(chart));
    elements.saveButton.disabled = !dirty;
    elements.discardButton.disabled = !dirty;
    elements.saveStatus.textContent = dirty
      ? 'Unsaved changes in this chart!'
      : otherDirty
        ? 'Unsaved changes in another chart!'
        : '';
    elements.saveStatus.classList.toggle('unsaved', dirty || otherDirty);
  }

  function writeStoredLibrary() {
    // Stored library = last saved version of each chart, with the
    // open chart taken from memory when it was just saved. Unsaved
    // new charts are not stored yet.
    const charts = state.charts
      .filter((chart) => savedCharts.has(chart.id))
      .map((chart) => JSON.parse(savedCharts.get(chart.id)));
    if (!charts.length) {
      // No saved charts remain (e.g. the last one was deleted):
      // clear storage so the deleted chart does not return on reload.
      window.localStorage.removeItem(STORAGE_KEY);
      return true;
    }
    window.localStorage.setItem(STORAGE_KEY,
      JSON.stringify(libraryDataFromCharts(charts, state.activeChartId)));
    return true;
  }

  function persistState() {
    try {
      savedCharts.set(state.activeChartId, JSON.stringify(activeChart()));
      writeStoredLibrary();
      updateSaveUi();
      if (!anyDirty()) scheduleSyncPush();
      return true;
    } catch (error) {
      console.warn('Could not save seating charts.', error);
      showToast('This chart could not be saved. Save it to a file to keep a copy.');
      return false;
    }
  }

  // Whole-library writes for data that arrives already committed:
  // a sync pull.
  function persistAllState() {
    savedCharts = new Map(state.charts.map((chart) => [chart.id, JSON.stringify(chart)]));
    try {
      writeStoredLibrary();
    } catch (error) {
      console.warn('Could not save seating charts.', error);
    }
    updateSaveUi();
  }

  async function saveChanges() {
    if (!isDirty()) return;
    const destination = loadSyncConfig() ? ' in this browser and to the sync server' : ' in this browser';
    if (!(await confirmAction(`Save changes to “${activeChart().title || 'Untitled chart'}”${destination}?`,
      { confirmLabel: 'Save changes' }))) return;
    if (persistState()) showToast('Changes saved.');
  }
  elements.saveButton.addEventListener('click', saveChanges);
  elements.discardButton.addEventListener('click', async () => {
    if (!isDirty()) return;
    const chart = activeChart();
    const saved = savedCharts.get(chart.id);
    const message = saved
      ? `Revert unsaved changes to “${chart.title}” and go back to the last saved version?`
      : `Revert “${chart.title}”? It has never been saved, so this removes it.`;
    if (!(await confirmAction(message, { confirmLabel: 'Revert changes', danger: true }))) return;
    if (saved) {
      state.charts = state.charts.map((item) => item.id === chart.id ? JSON.parse(saved) : item);
    } else {
      state.charts = state.charts.filter((item) => item.id !== chart.id);
      if (!state.charts.length) state.charts.push(createChart('New Band/Orchestra Chart'));
      state.activeChartId = state.charts[0].id;
    }
    undoStack = [];
    redoStack = [];
    resetMode();
    render();
    showToast('Changes reverted.');
  });

  function resetMode() {
    mode = 'main';
    editingRowIndex = null;
    labelPreviewSize = null;
  }

  function activeChart() {
    return state.charts.find((chart) => chart.id === state.activeChartId) || state.charts[0];
  }

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function pushHistory(stack, snapshot, resultingChartId) {
    stack.push({ state: snapshot, chartId: resultingChartId });
    if (stack.length > 80) stack.shift();
  }

  function commit(mutator, message) {
    pushHistory(undoStack, clone(state), state.activeChartId);
    redoStack = [];
    mutator(activeChart());
    updateSaveUi();
    render();
    if (message) showToast(message);
  }

  function replaceState(nextState, message) {
    pushHistory(undoStack, clone(state), nextState.activeChartId);
    redoStack = [];
    state = nextState;
    resetMode();
    updateSaveUi();
    render();
    if (message) showToast(message);
  }

  function travelHistory(fromStack, toStack, doneMessage) {
    if (mode === 'labels') {
      showToast('Finish or cancel label editing before undoing.');
      return;
    }
    const entry = fromStack[fromStack.length - 1];
    if (!entry) return;
    if (entry.chartId !== state.activeChartId) {
      showToast(`Nothing to ${doneMessage === 'Undone.' ? 'undo' : 'redo'} for this chart.`);
      return;
    }
    fromStack.pop();
    pushHistory(toStack, clone(state), entry.state.activeChartId);
    const previousMode = mode;
    state = entry.state;
    mode = previousMode === 'colors' && state.activeChartId === entry.chartId ? 'colors' : 'main';
    editingRowIndex = null;
    labelPreviewSize = null;
    updateSaveUi();
    render();
    showToast(doneMessage);
  }
  function undo() { travelHistory(undoStack, redoStack, 'Undone.'); }
  function redo() { travelHistory(redoStack, undoStack, 'Redone.'); }

  function showToast(message) {
    elements.toast.textContent = message;
    elements.toast.classList.add('visible');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => elements.toast.classList.remove('visible'), 3600);
  }

  function ensureSlot(chart, rowIndex, columnIndex) {
    const key = Core.slotKey(rowIndex, columnIndex);
    if (!chart.slots[key]) chart.slots[key] = { ...Core.DEFAULT_SLOT };
    return chart.slots[key];
  }

  function render() {
    updateSaveUi();
    elements.paintOutline.checked = activeChart().colorChairs;
    elements.paintLabel.checked = activeChart().colorLabels;
    const chart = activeChart();
    elements.mainMode.hidden = mode === 'labels' || mode === 'colors';
    elements.labelMode.hidden = mode !== 'labels';
    elements.colorMode.hidden = mode !== 'colors';
    for (const [dialogMode, dialog] of [['url', elements.urlDialog], ['sync', elements.syncDialog]]) {
      if (mode === dialogMode && !dialog.open) dialog.showModal();
      if (mode !== dialogMode && dialog.open) dialog.close();
    }
    renderMainControls(chart);
    renderHeader(chart);
    renderChart(chart);
    elements.undoButton.disabled = !undoStack.length
      || undoStack[undoStack.length - 1].chartId !== chart.id;
    elements.redoButton.disabled = !redoStack.length
      || redoStack[redoStack.length - 1].chartId !== chart.id;
    document.title = `${chart.title || 'Untitled chart'} · Band/Orchestra Seating Chart`;
  }

  function renderMainControls(chart) {
    elements.chartLibraryCount.textContent =
      `${state.charts.length} chart${state.charts.length === 1 ? '' : 's'}`;
    elements.chartLibrary.replaceChildren(...state.charts.map((item) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = `chart-file${item.id === chart.id ? ' selected' : ''}`;
      row.dataset.chartId = item.id;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(item.id === chart.id));
      row.title = item.title || 'Untitled chart';

      const icon = document.createElement('span');
      icon.className = 'chart-file-icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = '𝄞';

      const text = document.createElement('span');
      text.className = 'chart-file-text';
      const name = document.createElement('span');
      name.className = 'chart-file-name';
      name.textContent = `${item.title || 'Untitled chart'}${chartDirty(item) ? ' •' : ''}`;
      const meta = document.createElement('span');
      meta.className = 'chart-file-meta';
      const visible = Core.visibleChairCount(item);
      meta.textContent =
        `${item.rows.length} rows · ${visible} chairs`;
      text.append(name, meta);
      row.append(icon, text);
      row.addEventListener('click', () => selectChart(item.id));
      row.addEventListener('dblclick', () => {
        selectChart(item.id);
        closeLibraryDialog();
      });
      return row;
    }));

    if (document.activeElement !== elements.chartTitle) elements.chartTitle.value = chart.title;
    if (document.activeElement !== elements.chartNotes) elements.chartNotes.value = chart.notes;
    elements.printedNotes.textContent = chart.notes;
    elements.notesCard.classList.toggle('notes-empty', chart.notes.trim() === '');

    const focusedRowInput = document.activeElement &&
      document.activeElement.classList &&
      document.activeElement.classList.contains('row-count-input')
      ? document.activeElement.dataset.rowIndex
      : null;
    const focusedValue = focusedRowInput !== null ? document.activeElement.value : null;

    elements.rowControls.replaceChildren(...chart.rows.map((row, rowIndex) => {
      const wrapper = document.createElement('div');
      wrapper.className = 'row-control';

      const label = document.createElement('label');
      label.htmlFor = `row-count-${rowIndex}`;
      label.textContent = `Row ${rowIndex + 1}:`;

      const input = document.createElement('input');
      input.id = `row-count-${rowIndex}`;
      input.className = 'row-count-input';
      input.dataset.rowIndex = String(rowIndex);
      input.type = 'number';
      input.min = '0';
      input.max = '40';
      input.step = '1';
      input.value = focusedRowInput === String(rowIndex) ? focusedValue : row.count;
      input.setAttribute('aria-label', `Chairs in row ${rowIndex + 1}`);
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          applyRowCounts();
        }
      });
      input.addEventListener('change', () => applyRowCounts());

      const editButton = document.createElement('button');
      editButton.type = 'button';
      editButton.className = 'edit-labels-button';
      editButton.textContent = 'Edit labels';
      editButton.addEventListener('click', () => {
        if (applyRowCounts({ quiet: true })) openLabelEditor(rowIndex);
      });

      const removeButton = document.createElement('button');
      removeButton.type = 'button';
      removeButton.className = 'remove-row-button';
      removeButton.textContent = '×';
      removeButton.title = `Remove row ${rowIndex + 1}`;
      removeButton.setAttribute('aria-label', `Remove row ${rowIndex + 1}`);
      removeButton.disabled = chart.rows.length === 1;
      removeButton.addEventListener('click', () => removeRow(rowIndex));

      wrapper.append(label, input, editButton, removeButton);
      return wrapper;
    }));

    elements.addRowButton.disabled = chart.rows.length >= 12;
    elements.straightValue.textContent = String(chart.straightRows);
    elements.straightMinus.disabled = chart.straightRows <= 0;
    elements.straightPlus.disabled = chart.straightRows >= chart.rows.length;
    elements.showNumbers.checked = chart.showNumbers;
    elements.restartNumbers.checked = chart.restartNumbers;
    elements.restartNumbers.disabled = !chart.showNumbers;
    elements.rowLetters.checked = chart.rowLetters;
    elements.rowLetters.disabled = !chart.showNumbers || !chart.restartNumbers;
    elements.showStands.checked = chart.showStands;
    elements.standsHint.hidden = !chart.showStands;
    elements.flipChart.checked = chart.flip;
    elements.seatSizeValue.textContent = `${chart.seatSize}%`;
    elements.seatSizeMinus.disabled = chart.seatSize <= 50;
    elements.seatSizePlus.disabled = chart.seatSize >= 200;
  }

  function renderHeader(chart) {
    elements.printedTitle.textContent = chart.title || '';

    elements.modeBanner.replaceChildren();
    const strong = document.createElement('strong');
    if (mode === 'labels') {
      strong.textContent = `Editing labels for row ${editingRowIndex + 1}. `;
      elements.modeBanner.append(strong, document.createTextNode('Done applies the list to visible chairs in order.'));
    }
    elements.modeBanner.hidden = mode === 'main' || mode === 'colors';
  }

  function svgElement(name, attributes = {}, textContent) {
    const element = document.createElementNS(SVG_NS, name);
    Object.entries(attributes).forEach(([key, value]) => element.setAttribute(key, String(value)));
    if (textContent !== undefined) element.textContent = textContent;
    return element;
  }

  function labelPadding(chart, assignments) {
    let paddingX = 78;
    let paddingY = 48;
    assignments.forEach((assignment, key) => {
      const displayText = assignment.label || assignment.number || '';
      if (!displayText || assignment.hidden) return;
      const row = chart.rows[Number(key.split(':')[0])];
      if (!row) return;
      const fontSize = row.labelSize * chart.seatSize / 100 * 4 / 3;
      const lines = displayText.split('%');
      const widestLine = Math.max(...lines.map((line) => line.length));
      paddingX = Math.max(paddingX, Math.min(190, widestLine * fontSize * 0.34 + 28));
      paddingY = Math.max(paddingY, Math.min(120, lines.length * fontSize * 0.75 + 28));
    });
    return { paddingX, paddingY };
  }

  function computeViewBox(chart, layout, assignments) {
    const seats = layout.rows.flatMap((row) => row.seats);
    const xs = seats.map((seat) => seat.x);
    const ys = seats.map((seat) => seat.y);
    if (chart.showStands) {
      xs.push(...seats.map((seat) => seat.standX));
      ys.push(...seats.map((seat) => seat.standY));
    }

    const { paddingX, paddingY } = assignments ? labelPadding(chart, assignments) : { paddingX: 78, paddingY: 48 };

    let minX = Math.min(...xs, layout.podium.x - 60) - paddingX;
    let maxX = Math.max(...xs, layout.podium.x + 60) + paddingX;
    let minY = Math.min(...ys, layout.podium.y - 40) - paddingY;
    let maxY = Math.max(...ys, layout.podium.y + 40) + paddingY;
    if (!seats.length) {
      minX = 150;
      maxX = 1050;
      minY = 150;
      maxY = 720;
    }

    const width = Math.min(Core.VIEWBOX.width, Math.max(900, maxX - minX + 40));
    const height = Math.min(Core.VIEWBOX.height, Math.max(420, maxY - minY + 40));
    const centerX = (minX + maxX) / 2;
    const centerY = (minY + maxY) / 2;
    const x = Math.min(Core.VIEWBOX.width - width, Math.max(0, centerX - width / 2));
    const y = Math.min(Core.VIEWBOX.height - height, Math.max(0, centerY - height / 2));
    return { x, y, width, height };
  }

  function computePrintViewBox(chart, layout, assignments) {
    const anyChairs = layout.rows.some((row) => row.seats.length > 0);
    if (!anyChairs) return { x: 0, y: 0, width: 1200, height: 760 };
    const points = [];
    layout.rows.forEach(({ seats }) => {
      seats.forEach((seat) => {
        if (!Core.getSlot(chart, seat.rowIndex, seat.columnIndex).hidden) {
          points.push({ x: seat.x, y: seat.y });
        }
      });
    });
    if (chart.showStands) {
      Core.standTargets(chart, layout)
        .filter((target) => target.enabled)
        .forEach((target) => points.push({ x: target.x, y: target.y }));
      if (chart.podiumStand) {
        points.push({ x: layout.podium.x, y: layout.podium.y + (chart.flip ? 54 : -54) });
      }
    }
    if (chart.podiumEnabled) {
      points.push(
        { x: layout.podium.x - 60, y: layout.podium.y - 40 },
        { x: layout.podium.x + 60, y: layout.podium.y + 40 }
      );
    }
    if (!points.length) return computeViewBox(chart, layout, assignments);

    const { paddingX, paddingY } = labelPadding(chart, assignments);

    const minX = Math.min(...points.map((point) => point.x)) - paddingX;
    const maxX = Math.max(...points.map((point) => point.x)) + paddingX;
    const minY = Math.min(...points.map((point) => point.y)) - paddingY;
    const maxY = Math.max(...points.map((point) => point.y)) + paddingY;
    const width = Math.max(640, maxX - minX + 40);
    const height = Math.max(320, maxY - minY + 40);
    return {
      x: (minX + maxX) / 2 - width / 2,
      y: (minY + maxY) / 2 - height / 2,
      width,
      height
    };
  }

  function renderChart(chart) {
    const layout = Core.geometry(chart.rows, chart.straightRows, chart.flip);
    const assignments = Core.assignLabelsAndNumbers(chart);
    const viewBox = printMode
      ? computePrintViewBox(chart, layout, assignments)
      : computeViewBox(chart, layout, assignments);
    elements.chartSvg.setAttribute(
      'viewBox',
      `${viewBox.x.toFixed(1)} ${viewBox.y.toFixed(1)} ${viewBox.width.toFixed(1)} ${viewBox.height.toFixed(1)}`
    );
    renderRowLines(chart, layout);
    renderStands(chart, layout, viewBox);
    renderChairs(chart, layout, assignments);
    renderPodium(chart, layout);
  }

  function renderRowLines(chart, layout) {
    const paths = [];
    layout.rows.forEach(({ seats, straight, radius }) => {
      let run = [];
      const flush = () => {
        if (!run.length) return;
        const first = run[0];
        const last = run[run.length - 1];
        let d;
        if (!straight && radius) {
          // Continuous circular arc through the chairs (not straight
          // segments between them), extended a little past each end.
          const center = layout.podium;
          const extendAngle = 34 / radius;
          const pointAt = (theta) => {
            const x = center.x + (chart.flip ? -1 : 1) * radius * Math.sin(theta);
            const y = center.y + (chart.flip ? 1 : -1) * radius * Math.cos(theta);
            return { x, y };
          };
          const start = pointAt(first.theta - extendAngle);
          const end = pointAt(last.theta + extendAngle);
          // Start-to-end runs the same rotational direction flipped or
          // not (flip rotates the whole chart), so sweep never changes.
          const sweep = 1;
          const largeArc = (last.theta - first.theta) + 2 * extendAngle > Math.PI ? 1 : 0;
          d = `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} `
            + `A ${radius.toFixed(1)} ${radius.toFixed(1)} 0 ${largeArc} ${sweep} ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
        } else {
          const extend = (seat, sign) => {
            const angle = (seat.rotation || 0) * Math.PI / 180;
            const direction = chart.flip ? -1 : 1;
            return {
              x: seat.x + sign * direction * 34 * Math.cos(angle),
              y: seat.y + sign * direction * 34 * Math.sin(angle)
            };
          };
          const points = [extend(first, -1), ...run, extend(last, 1)];
          d = points.map((point, index) => `${index === 0 ? 'M' : 'L'} ${point.x.toFixed(1)} ${point.y.toFixed(1)}`).join(' ');
        }
        paths.push(svgElement('path', { d, class: 'row-line', stroke: '#000000' }));
        run = [];
      };
      seats.forEach((seat) => {
        if (Core.getSlot(chart, seat.rowIndex, seat.columnIndex).hidden) flush();
        else run.push(seat);
      });
      flush();
    });
    elements.rowLinesLayer.replaceChildren(...paths);
  }

  function renderStands(chart, layout, viewBox) {
    if (!chart.showStands) {
      elements.standsLayer.replaceChildren();
      return;
    }

    const targets = Core.standTargets(chart, layout);
    const stands = targets.map((target) => createStandTarget({
      x: target.x,
      y: target.y,
      rotation: target.rotation,
      enabled: target.enabled,
      shared: target.shared,
      label: target.label,
      onToggle: () => toggleStandTarget(target)
    }));

    // The podium stand is independent of whether the podium itself shows.
    stands.push(createStandTarget({
      x: layout.podium.x,
      y: layout.podium.y + (chart.flip ? 54 : -54),
      enabled: chart.podiumStand,
      label: 'Podium music stand',
      onToggle: togglePodiumStand
    }));

    const hasEnabledStand = targets.some((target) => target.enabled)
      || chart.podiumStand;
    const legend = svgElement('text', {
      class: `stand-legend${hasEnabledStand ? '' : ' no-enabled-stands'}`,
      x: viewBox.x + 24,
      y: chart.flip ? viewBox.y + viewBox.height - 24 : viewBox.y + 30,
      fill: '#475569',
      'font-size': 15,
      'font-family': 'Georgia, serif',
      'font-weight': 700
    }, '× = music stand');
    stands.push(legend);
    elements.standsLayer.replaceChildren(...stands);
  }

  function createStandTarget({ x, y, rotation = 0, enabled, shared = false, label, onToggle }) {
    const group = svgElement('g', {
      class: `stand-target${shared ? ' shared' : ''}${enabled ? '' : ' off'}`,
      transform: `translate(${x} ${y}) rotate(${rotation})`,
      tabindex: 0,
      role: 'button',
      'aria-label': `${label}. ${enabled ? 'Shown' : 'Hidden'}. Activate to toggle.`
    });
    group.append(
      svgElement('rect', { x: -11.5, y: -11.5, width: 23, height: 23, rx: 0 }),
      svgElement('text', { x: 0, y: 6.5, 'text-anchor': 'middle' }, '×')
    );
    group.addEventListener('click', (event) => {
      event.stopPropagation();
      if (mode !== 'labels') onToggle();
    });
    group.addEventListener('keydown', (event) => {
      if ((event.key === 'Enter' || event.key === ' ') && mode !== 'labels') {
        event.preventDefault();
        onToggle();
      }
    });
    return group;
  }

  function renderChairs(chart, layout, assignments) {
    const chairSize = 44 * chart.seatSize / 100;
    const chairs = [];

    layout.rows.forEach(({ seats }) => {
      seats.forEach((seat) => {
        const slot = Core.getSlot(chart, seat.rowIndex, seat.columnIndex);
        const assignment = assignments.get(seat.key) || { label: '', number: '' };
        const displayText = assignment.label || assignment.number || '';
        const group = svgElement('g', {
          class: `chair${slot.hidden ? ' hidden-chair' : ''}`,
          transform: `translate(${seat.x} ${seat.y}) rotate(${seat.rotation})`,
          tabindex: 0,
          role: 'button',
          'aria-label': chairAriaLabel(seat, slot, assignment)
        });

        group.append(svgElement('rect', {
          x: -chairSize / 2,
          y: -chairSize / 2,
          width: chairSize,
          height: chairSize,
          rx: 0,
          fill: slot.fillColor,
          stroke: chart.colorChairs ? slot.color : '#000000'
        }));

        if (!slot.hidden && displayText) {
          const row = chart.rows[seat.rowIndex];
          const baseFontSize = mode === 'labels' && editingRowIndex === seat.rowIndex && labelPreviewSize
            ? labelPreviewSize
            : row.labelSize;
          const fontSize = baseFontSize * chart.seatSize / 100 * 4 / 3;
          const text = svgElement('text', {
            x: 0,
            y: 0,
            fill: chart.colorLabels ? slot.color : '#000000',
            stroke: '#ffffff',
            'stroke-width': Math.max(2.5, fontSize * 0.3),
            'stroke-linejoin': 'round',
            'paint-order': 'stroke',
            transform: `rotate(${-seat.rotation})`,
            'font-size': fontSize,
            'text-anchor': 'middle',
            'dominant-baseline': 'central'
          });
          const lines = displayText.split('%');
          lines.forEach((line, index) => {
            const tspan = svgElement('tspan', {
              x: 0,
              dy: index === 0 ? `${-(lines.length - 1) * 0.55}em` : '1.1em'
            }, line);
            text.append(tspan);
          });
          group.append(text);
        }

        group.addEventListener('click', () => handleChairClick(seat.rowIndex, seat.columnIndex));
        group.addEventListener('contextmenu', (event) => {
          event.preventDefault();
          if (mode === 'colors') paintChair(seat.rowIndex, seat.columnIndex, 'fillColor');
        });
        group.addEventListener('keydown', (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            handleChairClick(seat.rowIndex, seat.columnIndex);
          }
        });

        chairs.push(group);
      });
    });

    elements.chairsLayer.replaceChildren(...chairs);
  }

  function chairAriaLabel(seat, slot, assignment) {
    const base = `Row ${seat.rowIndex + 1}, chair ${seat.columnIndex + 1}`;
    if (slot.hidden) return `${base}, hidden. Activate to show it.`;
    const identity = assignment.label || (assignment.number ? `number ${assignment.number}` : 'blank');
    if (mode === 'colors') return `${base}, ${identity}. Activate to paint it.`;
    if (mode === 'labels') return `${base}, ${identity}. Finish editing labels to modify chairs.`;
    return `${base}, ${identity}. Activate to hide it.`;
  }

  function renderPodium(chart, layout) {
    // Keep the podium footprint consistent whether it is shown or hidden:
    // a 3:2 rectangle, wider than it is deep.
    const width = 120;
    const height = 80;
    const group = svgElement('g', {
      class: `podium${chart.podiumEnabled ? '' : ' disabled'}`,
      transform: `translate(${layout.podium.x} ${layout.podium.y})`,
      tabindex: 0,
      role: 'button',
      'aria-label': chart.podiumEnabled ? 'Podium shown. Activate to hide it.' : 'Podium hidden. Activate to show it.'
    });
    group.append(svgElement('rect', { x: -width / 2, y: -height / 2, width, height, rx: 0 }));
    if (chart.podiumEnabled) {
      group.append(svgElement('text', {
        x: 0, y: 1, 'text-anchor': 'middle', 'dominant-baseline': 'central'
      }, 'Podium'));
    } else {
      const text = svgElement('text', { x: 0, y: 0, 'text-anchor': 'middle' });
      ['Click to', 'enable', 'podium'].forEach((line, index) => {
        text.append(svgElement('tspan', { x: 0, dy: index === 0 ? -14 : 17 }, line));
      });
      group.append(text);
    }
    const toggle = () => {
      if (mode === 'labels') return;
      commit((mutableChart) => {
        mutableChart.podiumEnabled = !mutableChart.podiumEnabled;
      }, chart.podiumEnabled ? 'Podium hidden.' : 'Podium shown.');
    };
    group.addEventListener('click', toggle);
    group.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        toggle();
      }
    });
    elements.podiumLayer.replaceChildren(group);
  }

  function handleChairClick(rowIndex, columnIndex) {
    if (mode === 'labels') {
      showToast('Finish or cancel label editing before modifying chairs.');
      return;
    }
    if (mode === 'colors') {
      paintChair(rowIndex, columnIndex);
      return;
    }

    const chart = activeChart();
    const slot = Core.getSlot(chart, rowIndex, columnIndex);
    commit((mutableChart) => {
      const mutableSlot = ensureSlot(mutableChart, rowIndex, columnIndex);
      mutableSlot.hidden = !mutableSlot.hidden;
    }, slot.hidden
      ? 'Chair shown. Labels and numbers have shifted across visible chairs.'
      : 'Chair hidden. Labels and numbers have shifted across visible chairs.');
  }

  function paintChair(rowIndex, columnIndex, field = 'color') {
    commit((chart) => {
      ensureSlot(chart, rowIndex, columnIndex)[field] = selectedColor;
    });
  }

  function toggleStandTarget(target) {
    const nextEnabled = !target.enabled;
    commit((chart) => {
      if (target.kind === 'shared') {
        if (!chart.sharedStands || typeof chart.sharedStands !== 'object') chart.sharedStands = {};
        if (nextEnabled) chart.sharedStands[target.key] = true;
        else delete chart.sharedStands[target.key];
      } else {
        const { rowIndex, columnIndex } = target.seats[0];
        ensureSlot(chart, rowIndex, columnIndex).stand = nextEnabled;
      }
    }, target.shared
      ? (nextEnabled ? 'Shared stand-partner stand shown.' : 'Shared stand-partner stand hidden.')
      : (nextEnabled ? 'Individual music stand shown.' : 'Individual music stand hidden.'));
  }

  function togglePodiumStand() {
    const enabled = activeChart().podiumStand;
    commit((chart) => {
      chart.podiumStand = !chart.podiumStand;
    }, enabled ? 'Podium stand hidden.' : 'Podium stand shown.');
  }

  function readRowCounts() {
    const inputs = [...elements.rowControls.querySelectorAll('.row-count-input')];
    const counts = inputs.map((input) => Number(input.value));
    if (counts.some((count) => !Number.isInteger(count) || count < 0 || count > 40)) return null;
    return counts;
  }

  function applyRowCounts(options = {}) {
    const counts = readRowCounts();
    if (!counts) {
      showToast('Chair counts must be whole numbers from 0 to 40.');
      render();
      return false;
    }
    const chart = activeChart();
    const changed = counts.some((count, index) => count !== chart.rows[index].count);
    if (!changed) {
      if (!options.quiet) showToast('Chart generated. Row counts were already up to date.');
      return true;
    }
    commit((mutableChart) => {
      counts.forEach((count, index) => {
        mutableChart.rows[index].count = count;
      });
      mutableChart.straightRows = Math.min(mutableChart.straightRows, mutableChart.rows.length);
    }, options.quiet ? undefined : 'Chart generated with the new row counts.');
    return true;
  }

  async function removeRow(rowIndex) {
    const chart = activeChart();
    if (chart.rows.length === 1) return;
    const row = chart.rows[rowIndex];
    if (row.labels.length && !(await confirmAction(`Remove row ${rowIndex + 1} and its ${row.labels.length} labels?`, { confirmLabel: 'Remove row', danger: true }))) return;
    commit((mutableChart) => {
      mutableChart.rows.splice(rowIndex, 1);
      mutableChart.straightRows = Math.min(mutableChart.straightRows, mutableChart.rows.length);
      const reindex = (entries) => Object.fromEntries(Object.entries(entries || {})
        .flatMap(([key, value]) => {
          const [entryRow, entryColumn] = key.split(':').map(Number);
          if (entryRow === rowIndex) return [];
          return [[entryRow < rowIndex ? key : Core.slotKey(entryRow - 1, entryColumn), value]];
        }));
      mutableChart.slots = reindex(mutableChart.slots);
      mutableChart.sharedStands = reindex(mutableChart.sharedStands);
    }, `Row ${rowIndex + 1} removed.`);
  }

  function openLabelEditor(rowIndex) {
    const chart = activeChart();
    mode = 'labels';
    editingRowIndex = rowIndex;
    labelPreviewSize = chart.rows[rowIndex].labelSize;
    elements.labelModeTitle.textContent = `Labels for row ${rowIndex + 1}`;
    elements.labelTextarea.value = Core.labelsToText(chart.rows[rowIndex].labels);
    elements.labelSizeValue.textContent = String(Number(labelPreviewSize.toFixed(2)));
    render();
    elements.labelTextarea.focus();
    elements.labelTextarea.setSelectionRange(elements.labelTextarea.value.length, elements.labelTextarea.value.length);
  }

  function closeLabelEditor(apply) {
    if (editingRowIndex === null) {
      mode = 'main';
      render();
      return;
    }

    const rowIndex = editingRowIndex;
    if (apply) {
      const labels = Core.parseLabels(elements.labelTextarea.value);
      const labelSize = labelPreviewSize || activeChart().rows[rowIndex].labelSize;
      mode = 'main';
      editingRowIndex = null;
      labelPreviewSize = null;
      commit((chart) => {
        chart.rows[rowIndex].labels = labels;
        chart.rows[rowIndex].labelSize = labelSize;
      }, labels.length
        ? `Row ${rowIndex + 1} labels applied to visible chairs in order.`
        : `Row ${rowIndex + 1} labels cleared; seat numbers can show again.`);
    } else {
      mode = 'main';
      editingRowIndex = null;
      labelPreviewSize = null;
      render();
      showToast('Label changes discarded.');
    }
  }

  let customColorInput = null;
  function setSelectedColor(color) {
    selectedColor = validColor(color, '#000000').toLowerCase();
    if (customColorInput) customColorInput.value = selectedColor;
    elements.customColorValue.textContent = selectedColor;
    elements.colorPalette.querySelectorAll('.color-swatch').forEach((button) => {
      button.classList.toggle('selected', button.dataset.color === selectedColor);
      button.setAttribute('aria-pressed', String(button.dataset.color === selectedColor));
    });
  }

  function populatePalette() {
    elements.colorPalette.replaceChildren(...PALETTE.map((color) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'color-swatch';
      button.dataset.color = color;
      button.style.background = color;
      button.title = color;
      button.setAttribute('aria-label', `Select color ${color}`);
      button.addEventListener('click', () => setSelectedColor(color));
      return button;
    }), (() => {
      customColorInput = document.createElement('input');
      customColorInput.type = 'color';
      customColorInput.className = 'color-swatch custom-color-swatch';
      customColorInput.title = 'Custom color';
      customColorInput.setAttribute('aria-label', 'Custom color');
      customColorInput.addEventListener('input', () => setSelectedColor(customColorInput.value));
      return customColorInput;
    })());
    setSelectedColor(selectedColor);
  }

  function slugify(text) {
    return String(text || 'orchestra-seating-chart')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'orchestra-seating-chart';
  }

  function download(filename, content, type) {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function selectChart(chartId) {
    if (!state.charts.some((item) => item.id === chartId)) return;
    state.activeChartId = chartId;
    resetMode();
    updateSaveUi();
    render();
  }

  elements.chartLibrary.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const rows = [...elements.chartLibrary.querySelectorAll('.chart-file')];
    const current = rows.indexOf(document.activeElement);
    if (current === -1) return;
    event.preventDefault();
    const next = rows[Math.min(rows.length - 1, Math.max(0,
      current + (event.key === 'ArrowDown' ? 1 : -1)))];
    if (next) {
      selectChart(next.dataset.chartId);
      const selected = elements.chartLibrary.querySelector('.chart-file.selected');
      if (selected) selected.focus();
    }
  });

  function closeLibraryDialog() {
    closeDialog(elements.libraryDialog);
  }

  elements.chartLibraryButton.addEventListener('click', () => {
    render();
    openDialog(elements.libraryDialog);
    const selected = elements.chartLibrary.querySelector('.chart-file.selected');
    if (selected) selected.focus();
  });
  elements.libraryCloseButton.addEventListener('click', () => closeLibraryDialog());
  closeOnBackdrop(elements.libraryDialog, closeLibraryDialog);

  elements.newChartButton.addEventListener('click', () => {
    let suffix = state.charts.length + 1;
    while (state.charts.some((item) => item.title === `New Band/Orchestra Chart ${suffix}`)) suffix += 1;
    const chart = createChart(`New Band/Orchestra Chart ${suffix}`);
    replaceState({ ...state, activeChartId: chart.id, charts: [...state.charts, chart] }, 'New chart created.');
    if (elements.libraryDialog.open) closeLibraryDialog();
    elements.chartTitle.focus();
    elements.chartTitle.select();
  });

  elements.duplicateChartButton.addEventListener('click', () => {
    const chart = clone(activeChart());
    chart.id = makeId('chart');
    chart.title = `${chart.title || 'Untitled chart'} copy`;
    replaceState({ ...state, activeChartId: chart.id, charts: [...state.charts, chart] }, 'Chart duplicated.');
  });

  elements.deleteChartButton.addEventListener('click', async () => {
    const chart = activeChart();
    if (!(await confirmAction(`Delete “${chart.title}”? This can be undone during this session.`, { confirmLabel: 'Delete', danger: true }))) return;
    const deletedIndex = state.charts.findIndex((item) => item.id === chart.id);
    const charts = state.charts.filter((item) => item.id !== chart.id);
    // Deleting the last chart leaves a fresh default chart in its place.
    if (!charts.length) charts.push(createChart('New Band/Orchestra Chart'));
    const nextChart = charts[Math.min(deletedIndex, charts.length - 1)];
    replaceState({ ...state, activeChartId: nextChart.id, charts }, 'Chart deleted.');
    if (savedCharts.delete(chart.id)) {
      try { writeStoredLibrary(); } catch (error) { console.warn('Could not save deletion.', error); }
      if (!anyDirty()) scheduleSyncPush();
      updateSaveUi();
    }
  });

  function beginTextEdit() {
    textEditSnapshot = { state: clone(state), chartId: state.activeChartId };
  }

  function finishTextEdit() {
    if (!textEditSnapshot) return;
    const snapshot = textEditSnapshot;
    textEditSnapshot = null;
    if (snapshot.chartId !== state.activeChartId) return;
    if (JSON.stringify(snapshot.state) === JSON.stringify(state)) return;
    pushHistory(undoStack, snapshot.state, snapshot.chartId);
    redoStack = [];
    elements.undoButton.disabled = false;
    elements.redoButton.disabled = true;
  }

  elements.chartTitle.addEventListener('focus', beginTextEdit);
  elements.chartTitle.addEventListener('change', finishTextEdit);
  elements.chartTitle.addEventListener('input', () => {
    const chart = activeChart();
    chart.title = elements.chartTitle.value;
    updateSaveUi();
    renderHeader(chart);
    const selectedRow = elements.chartLibrary.querySelector('.chart-file.selected .chart-file-name');
    if (selectedRow) selectedRow.textContent = chart.title || 'Untitled chart';
    document.title = `${chart.title || 'Untitled chart'} · Band/Orchestra Seating Chart`;
  });

  elements.chartNotes.addEventListener('focus', beginTextEdit);
  elements.chartNotes.addEventListener('change', finishTextEdit);
  elements.chartNotes.addEventListener('input', () => {
    const chart = activeChart();
    chart.notes = elements.chartNotes.value;
    elements.printedNotes.textContent = chart.notes;
    elements.notesCard.classList.toggle('notes-empty', chart.notes.trim() === '');
    updateSaveUi();
  });

  elements.addRowButton.addEventListener('click', () => {
    if (!applyRowCounts({ quiet: true })) return;
    if (activeChart().rows.length >= 12) return;
    commit((chart) => {
      chart.rows.push({ count: 0, labels: [], labelSize: 15 });
    }, `Row ${activeChart().rows.length + 1} added at the back.`);
  });


  const steppers = [
    [elements.straightMinus, (chart) => { chart.straightRows = Math.max(0, chart.straightRows - 1); }],
    [elements.straightPlus, (chart) => { chart.straightRows = Math.min(chart.rows.length, chart.straightRows + 1); }],
    [elements.seatSizeMinus, (chart) => { chart.seatSize = Math.max(50, chart.seatSize - 10); }],
    [elements.seatSizePlus, (chart) => { chart.seatSize = Math.min(200, chart.seatSize + 10); }]
  ];
  steppers.forEach(([button, step]) => {
    button.addEventListener('click', () => commit(step));
  });

  const checkboxes = [
    [elements.showNumbers, 'showNumbers'],
    [elements.restartNumbers, 'restartNumbers'],
    [elements.rowLetters, 'rowLetters'],
    [elements.paintOutline, 'colorChairs'],
    [elements.paintLabel, 'colorLabels']
  ];
  checkboxes.forEach(([input, field]) => {
    input.addEventListener('change', () => {
      commit((chart) => { chart[field] = input.checked; });
    });
  });
  elements.showStands.addEventListener('change', () => {
    commit((chart) => { chart.showStands = elements.showStands.checked; },
      elements.showStands.checked
        ? 'Stand targets shown in front of chairs and between adjacent chairs.'
        : 'Music stands hidden.');
  });
  elements.flipChart.addEventListener('change', () => {
    commit((chart) => { chart.flip = elements.flipChart.checked; },
      elements.flipChart.checked ? 'Chart flipped to the opposite perspective.' : 'Chart returned to conductor perspective.');
  });

  elements.editColorsButton.addEventListener('click', () => {
    if (!applyRowCounts({ quiet: true })) return;
    mode = 'colors';
    render();
  });
  elements.colorDoneButton.addEventListener('click', () => {
    mode = 'main';
    render();
  });
  elements.resetColorsButton.addEventListener('click', async () => {
    if (!(await confirmAction('Reset every chair outline, label, and fill color? Hidden chairs and stands will stay as they are.', { confirmLabel: 'Reset colors', danger: true }))) return;
    commit((chart) => {
      Object.values(chart.slots).forEach((slot) => {
        slot.color = Core.DEFAULT_SLOT.color;
        slot.fillColor = Core.DEFAULT_SLOT.fillColor;
      });
    }, 'Chair colors reset.');
  });

  elements.labelCancelButton.addEventListener('click', () => closeLabelEditor(false));
  elements.labelDoneButton.addEventListener('click', () => closeLabelEditor(true));
  [[elements.labelSizeMinus, -1], [elements.labelSizePlus, 1]].forEach(([button, delta]) => {
    button.addEventListener('click', () => {
      labelPreviewSize = Math.min(32, Math.max(8, (labelPreviewSize || 15) + delta));
      elements.labelSizeValue.textContent = String(Number(labelPreviewSize.toFixed(2)));
      renderChart(activeChart());
    });
  });

  elements.undoButton.addEventListener('click', undo);
  elements.redoButton.addEventListener('click', redo);
  window.addEventListener('beforeprint', () => {
    printMode = true;
    renderChart(activeChart());
  });
  window.addEventListener('afterprint', () => {
    printMode = false;
    renderChart(activeChart());
  });

  elements.printButton.addEventListener('click', () => {
    if (mode === 'labels') {
      showToast('Finish or cancel label editing before printing.');
      return;
    }
    window.print();
  });


  function exportDialogText() {
    const quoted = (label) => `“${label}”`;
    const link = document.createElement('a');
    link.href = 'https://www.bgreco.net/band/';
    link.textContent = 'bgreco.net/band';
    link.target = '_blank';
    link.rel = 'noopener';
    return [
      'Click ', quoted('Save'),
      ' to save the chart data file to your computer. When you return to this page later, '
      + 'you can open the file by clicking the ', quoted('Load data file…'),
      ' button at the top of the page, or load it on ', link,
      '. Treat the file as private if it contains student names.'
    ];
  }

  elements.exportButton.addEventListener('click', () => {
    const chart = activeChart();
    showFileDialog({
      title: 'Save data file',
      text: exportDialogText(),
      actionLabel: 'Save',
      action: () => {
        download(
          `${slugify(chart.title)}.txt`,
          Core.chartToBgrecoText(chart),
          'text/plain;charset=utf-8'
        );
        showToast('Chart saved to a file.');
      }
    });
  });


  async function addImportedBgrecoChart(bgrecoChart) {
    if (!(await confirmAction(`Load “${bgrecoChart.title}” as a new chart in the library?`, { confirmLabel: 'Load' }))) return false;
    const chart = normalizeChart({ ...bgrecoChart, id: makeId('chart') });
    replaceState(
      { ...state, activeChartId: chart.id, charts: [...state.charts, chart] },
      'bgreco chart imported.'
    );
    return true;
  }

  function bytesToBase64Url(bytes) {
    let binary = '';
    bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function base64UrlToBytes(value) {
    const padded = value.replace(/-/g, '+').replace(/_/g, '/')
      + '='.repeat((4 - value.length % 4) % 4);
    const binary = atob(padded);
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  }

  async function gzipBytes(bytes) {
    if (typeof CompressionStream !== 'function') return { payload: bytes, compressed: false };
    const payload = new Uint8Array(await new Response(
      new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))
    ).arrayBuffer());
    return { payload, compressed: true };
  }
  async function gunzipBytes(bytes) {
    return new Uint8Array(await new Response(
      new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
    ).arrayBuffer());
  }
  async function encryptPayload(key, plain) {
    const { payload, compressed } = await gzipBytes(plain);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, payload));
    return { version: 1, compressed, iv: bytesToBase64Url(iv), data: bytesToBase64Url(cipher) };
  }
  async function decryptPayload(key, payload) {
    let plain = new Uint8Array(await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: base64UrlToBytes(payload.iv) },
      key,
      base64UrlToBytes(payload.data)
    ));
    if (payload.compressed) plain = await gunzipBytes(plain);
    return plain;
  }

  // Share links carry the reference chart format, same as saved files.
  function sharePayload(chart) {
    return JSON.stringify(Core.chartToBgrecoData(chart));
  }
  function chartFromShareText(text) {
    const parsed = Core.parseBgrecoText(text);
    return parsed ? normalizeChart({ ...parsed, id: makeId('chart') }) : null;
  }

  async function encodeShareChart(chart) {
    const bytes = new TextEncoder().encode(sharePayload(chart));
    const { payload, compressed } = await gzipBytes(bytes);
    return `${compressed ? 'g' : 'u'}${bytesToBase64Url(payload)}`;
  }

  async function decodeShareChart(value) {
    const bytes = base64UrlToBytes(value.slice(1));
    if (value.startsWith('g')) {
      if (typeof DecompressionStream !== 'function') {
        throw new Error('This browser cannot decompress share links.');
      }
      return new TextDecoder().decode(await gunzipBytes(bytes));
    }
    if (value.startsWith('u')) return new TextDecoder().decode(bytes);
    throw new Error('Unknown share-link format.');
  }

  async function createShortShareLink(chart) {
    const secret = crypto.getRandomValues(new Uint8Array(16));
    const key = await crypto.subtle.importKey('raw', secret, 'AES-GCM', false, ['encrypt']);
    const payload = await encryptPayload(key, new TextEncoder().encode(sharePayload(chart)));
    const response = await fetch('/.netlify/functions/seating-share', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!response.ok) throw new Error(`Share server returned ${response.status}`);
    const { id } = await response.json();
    if (!/^[A-Za-z0-9]{10}$/.test(id || '')) throw new Error('Share server returned a bad ID.');
    return `${window.location.href.split('#')[0]}#s=${id}.${bytesToBase64Url(secret)}`;
  }

  const shareLinks = { long: '', short: '' };
  function shareKind() {
    return document.querySelector('input[name="share-kind"]:checked').value;
  }
  function showShareLink() {
    const link = shareLinks[shareKind()];
    elements.shareInput.value = link;
    elements.shareRow.hidden = !link;
    elements.shareGenerate.hidden = Boolean(link);
  }
  elements.copyShareLinkButton.addEventListener('click', () => {
    // Nothing is generated (and no server copy made) until the user
    // picks a link type and clicks Generate.
    shareLinks.long = '';
    shareLinks.short = '';
    elements.shareGenerate.disabled = false;
    elements.shareNote.textContent = '';
    showShareLink();
    openDialog(elements.shareDialog);
  });
  for (const radio of document.querySelectorAll('input[name="share-kind"]')) {
    radio.addEventListener('change', () => {
      elements.shareNote.textContent = '';
      showShareLink();
    });
  }
  elements.shareGenerate.addEventListener('click', async () => {
    const kind = shareKind();
    elements.shareGenerate.disabled = true;
    if (kind === 'short') elements.shareNote.textContent = 'Creating short link…';
    try {
      shareLinks[kind] = kind === 'short'
        ? await createShortShareLink(activeChart())
        : `${window.location.href.split('#')[0]}#chart=${await encodeShareChart(activeChart())}`;
      elements.shareNote.textContent = '';
      showShareLink();
      elements.shareInput.focus();
      elements.shareInput.select();
    } catch (error) {
      elements.shareGenerate.disabled = false;
      if (kind === 'short') {
        console.warn('Short share link unavailable:', error);
        elements.shareNote.textContent = 'Short link unavailable here (needs the hosted web version). The long link works anywhere.';
      } else {
        console.error(error);
        showToast('Could not create a share link in this browser.');
      }
    }
  });

  async function importChartFromShareLink() {
    const shortMatch = window.location.hash.match(/^#s=([A-Za-z0-9]{10})\.([A-Za-z0-9_-]{22})$/);
    if (shortMatch) {
      try {
        const response = await fetch(`/.netlify/functions/seating-share?id=${shortMatch[1]}`, { cache: 'no-store' });
        if (!response.ok) throw new Error(`Share server returned ${response.status}`);
        const payload = await response.json();
        const secret = base64UrlToBytes(shortMatch[2]);
        const key = await crypto.subtle.importKey('raw', secret, 'AES-GCM', false, ['decrypt']);
        const plain = await decryptPayload(key, payload);
        const sharedChart = chartFromShareText(new TextDecoder().decode(plain));
        if (!sharedChart) throw new Error('Share link did not contain a chart.');
        const imported = await addImportedBgrecoChart(sharedChart);
        if (imported) window.history.replaceState(null, '', window.location.href.split('#')[0]);
      } catch (error) {
        console.error(error);
        showToast('That share link could not be read.');
      }
      return;
    }
    const match = window.location.hash.match(/^#chart=([A-Za-z0-9_-]+)$/);
    if (!match) return;
    try {
      const text = await decodeShareChart(match[1]);
      const sharedChart = chartFromShareText(text);
      if (!sharedChart) throw new Error('Share link did not contain a chart.');
      const imported = await addImportedBgrecoChart(sharedChart);
      if (imported) window.history.replaceState(null, '', window.location.href.split('#')[0]);
    } catch (error) {
      console.error(error);
      showToast('That share link could not be read.');
    }
  }

  function closeShareDialog() {
    closeDialog(elements.shareDialog);
  }
  elements.shareCloseButton.addEventListener('click', closeShareDialog);
  closeOnBackdrop(elements.shareDialog, closeShareDialog);
  elements.shareCopy.addEventListener('click', async () => {
    elements.shareInput.focus();
    elements.shareInput.select();
    try {
      await navigator.clipboard.writeText(elements.shareInput.value);
      showToast('Link copied.');
    } catch {
      showToast('Copy failed; the link is selected for manual copying.');
    }
  });


  elements.importButton.addEventListener('click', () => {
    showFileDialog({
      title: 'Load data file',
      text: 'Select a saved chart from your computer. It will be added to your library.',
      actionLabel: 'Choose file…',
      action: () => elements.importFileInput.click()
    });
  });
  elements.importFileInput.addEventListener('change', async () => {
    const file = elements.importFileInput.files[0];
    elements.importFileInput.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const bgrecoChart = Core.parseBgrecoText(text);
      if (!bgrecoChart) {
        showToast('That file is not a saved seating chart.');
        return;
      }
      await addImportedBgrecoChart(bgrecoChart);
    } catch (error) {
      console.error(error);
      showToast('That file could not be read as a saved seating chart.');
    }
  });


  function closeUrlImporter() {
    mode = 'main';
    elements.urlImportError.hidden = true;
    elements.urlImportError.textContent = '';
    render();
  }

  function showUrlImportError(message) {
    elements.urlImportError.textContent = message;
    elements.urlImportError.hidden = false;
  }

  // Electron does not implement the native prompt dialog, so URL entry
  // uses an in-app sidebar panel instead.
  elements.importBgrecoUrlButton.addEventListener('click', () => {
    mode = 'url';
    elements.urlImportError.hidden = true;
    elements.urlImportError.textContent = '';
    render();
    elements.bgrecoUrlInput.focus();
    elements.bgrecoUrlInput.select();
  });

  elements.urlCancelButton.addEventListener('click', closeUrlImporter);
  for (const dialog of [elements.urlDialog, elements.syncDialog]) {
    dialog.addEventListener('close', () => { if (mode === 'url' || mode === 'sync') { mode = 'main'; render(); } });
    dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
  }
  elements.bgrecoUrlInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      elements.urlImportButton.click();
    }
  });

  elements.urlImportButton.addEventListener('click', async () => {
    const parsed = Core.parseBgrecoChartUrl(elements.bgrecoUrlInput.value);
    if (!parsed) {
      showUrlImportError('That is not a bgreco chart URL with a 32-character chart ID.');
      elements.bgrecoUrlInput.focus();
      return;
    }
    elements.urlImportButton.disabled = true;
    elements.urlImportButton.textContent = 'Fetching…';
    try {
      let html;
      if (window.desktopApp && typeof window.desktopApp.fetchBgrecoChart === 'function') {
        html = await window.desktopApp.fetchBgrecoChart(parsed.url);
      } else {
        try {
          const response = await fetch(parsed.url);
          if (!response.ok) throw new Error(`bgreco.net returned ${response.status}`);
          html = await response.text();
        } catch (directError) {
          // Optional Netlify deployment: a same-origin function can fetch
          // bgreco.net server-side, avoiding browser CORS restrictions.
          const proxy = await fetch(`/.netlify/functions/bgreco-chart?url=${encodeURIComponent(parsed.url)}`);
          if (!proxy.ok) throw directError;
          html = await proxy.text();
        }
      }
      const code = Core.extractBgrecoUrlCode(html);
      const bgrecoChart = code ? Core.parseBgrecoText(code) : null;
      if (!bgrecoChart) {
        showUrlImportError('bgreco.net did not return chart data for that URL.');
        return;
      }
      mode = 'main';
      if (await addImportedBgrecoChart(bgrecoChart)) {
        elements.bgrecoUrlInput.value = '';
      } else {
        render();
      }
    } catch (error) {
      console.error(error);
      showUrlImportError('Could not fetch that bgreco chart. Check the URL and your connection, or import the TXT file instead.');
    } finally {
      elements.urlImportButton.disabled = false;
      elements.urlImportButton.textContent = 'Load chart';
    }
  });

  // ---- Cross-device sync (optional, hosted web version) ----
  // The whole library is gzip-compressed and AES-GCM-encrypted in the
  // browser with a random 256-bit sync code. The server (a Netlify
  // function + Blobs) stores only ciphertext under an ID derived by
  // hashing the code, so it never sees the code or the charts.
  const SYNC_STORAGE_KEY = 'orchestra-seating-chart:sync';
  const SYNC_ENDPOINT = '/.netlify/functions/seating-sync';
  let syncPushTimer = null;
  let syncBusy = false;
  let suppressSyncPush = false;
  let lastSyncPullAt = 0;

  function loadSyncConfig() {
    try {
      const parsed = JSON.parse(window.localStorage.getItem(SYNC_STORAGE_KEY) || 'null');
      return parsed && typeof parsed.code === 'string' ? parsed : null;
    } catch { return null; }
  }

  function saveSyncConfig(config) {
    if (config) window.localStorage.setItem(SYNC_STORAGE_KEY, JSON.stringify(config));
    else window.localStorage.removeItem(SYNC_STORAGE_KEY);
    renderSyncStatus();
  }

  function formatSyncCode(code) {
    return code.replace(/(.{4})/g, '$1 ').trim();
  }

  function parseSyncCode(value) {
    const cleaned = String(value || '').replace(/[^A-Za-z0-9_-]/g, '');
    if (cleaned.length !== 43) return null;
    try {
      return base64UrlToBytes(cleaned).length === 32 ? cleaned : null;
    } catch { return null; }
  }

  async function syncIdAndKey(code) {
    const secret = base64UrlToBytes(code);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', secret));
    const id = [...digest.slice(0, 16)]
      .map((byte) => byte.toString(16).padStart(2, '0')).join('');
    const key = await crypto.subtle.importKey('raw', secret, 'AES-GCM', false, ['encrypt', 'decrypt']);
    return { id, key };
  }

  async function stateHash() {
    const bytes = new TextEncoder().encode(JSON.stringify(libraryDataFromCharts(state.charts, state.activeChartId)));
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return bytesToBase64Url(digest);
  }

  async function encryptStateForSync(key) {
    const plain = new TextEncoder().encode(JSON.stringify(libraryDataFromCharts(state.charts, state.activeChartId)));
    return { ...await encryptPayload(key, plain), updatedAt: new Date().toISOString() };
  }

  async function decryptSyncedState(key, payload) {
    const plain = await decryptPayload(key, payload);
    return stateFromLibraryData(JSON.parse(new TextDecoder().decode(plain)));
  }

  function showSyncError(message) {
    elements.syncError.textContent = message || '';
    elements.syncError.hidden = !message;
  }

  function renderSyncStatus() {
    const config = loadSyncConfig();
    elements.syncStatus.textContent = config
      ? `Sync is on for this device.${config.lastSyncedAt ? ` Last synced ${new Date(config.lastSyncedAt).toLocaleString()}.` : ''}`
      : 'Sync is off on this device.';
    elements.syncNowButton.disabled = !config;
    elements.syncCopyButton.disabled = !config;
    elements.syncOffButton.disabled = !config;
    elements.syncDeleteButton.disabled = !config;
    if (config && document.activeElement !== elements.syncCodeInput) {
      elements.syncCodeInput.value = formatSyncCode(config.code);
    }
  }

  function scheduleSyncPush() {
    if (suppressSyncPush || !loadSyncConfig()) return;
    window.clearTimeout(syncPushTimer);
    syncPushTimer = window.setTimeout(() => { pushSync().catch(() => {}); }, 2000);
  }

  async function pushSync({ force = false } = {}) {
    const config = loadSyncConfig();
    if (!config || syncBusy) return false;
    if (anyDirty()) return false;
    const hash = await stateHash();
    if (!force && hash === config.lastSyncedHash) return true;
    syncBusy = true;
    try {
      const { id, key } = await syncIdAndKey(config.code);
      const payload = await encryptStateForSync(key);
      const response = await fetch(`${SYNC_ENDPOINT}?id=${id}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ baseUpdatedAt: config.baseUpdatedAt || null, force, payload })
      });
      if (response.status === 409) {
        syncBusy = false;
        await pullSync({ conflict: true });
        return false;
      }
      if (!response.ok) throw new Error(`Sync server returned ${response.status}`);
      saveSyncConfig({
        ...config,
        baseUpdatedAt: payload.updatedAt,
        lastSyncedHash: hash,
        lastSyncedAt: new Date().toISOString()
      });
      return true;
    } finally {
      syncBusy = false;
    }
  }

  async function pullSync({ conflict = false, manual = false } = {}) {
    const config = loadSyncConfig();
    if (!config || syncBusy) return false;
    syncBusy = true;
    try {
      const { id, key } = await syncIdAndKey(config.code);
      const response = await fetch(`${SYNC_ENDPOINT}?id=${id}`, { cache: 'no-store' });
      if (response.status === 404) {
        syncBusy = false;
        return pushSync({ force: true });
      }
      if (!response.ok) throw new Error(`Sync server returned ${response.status}`);
      const payload = await response.json();
      if (payload.deleted) {
        // Cloud copy was deleted on another device: stop syncing here
        // instead of resurrecting it with a force-push.
        saveSyncConfig(null);
        elements.syncCodeInput.value = '';
        showToast('The cloud copy was deleted on another device. Sync is off here; your local charts are unchanged.');
        renderSyncStatus();
        return false;
      }
      if (payload.updatedAt === config.baseUpdatedAt && !conflict) {
        syncBusy = false;
        const pushed = await pushSync();
        if (manual) showToast(pushed ? 'Already in sync.' : anyDirty() ? 'Save your changes first, then sync.' : 'Sync will retry automatically.');
        return pushed;
      }
      const remoteState = await decryptSyncedState(key, payload);
      if (!remoteState) throw new Error('Cloud copy could not be read.');
      const localHash = await stateHash();
      const localDirty = localHash !== config.lastSyncedHash;
      if (localDirty && !(await confirmAction(
        'This device and the cloud copy have both changed. Use the cloud copy and replace this device’s library? Or keep this device’s library and overwrite the cloud copy.',
        { confirmLabel: 'Use cloud copy', cancelLabel: 'Keep this device' }
      ))) {
        syncBusy = false;
        return pushSync({ force: true });
      }
      suppressSyncPush = true;
      try {
        state = remoteState;
        undoStack = [];
        redoStack = [];
        editingRowIndex = null;
        labelPreviewSize = null;
        mode = mode === 'sync' ? 'sync' : 'main';
        persistAllState();
        render();
      } finally {
        suppressSyncPush = false;
      }
      saveSyncConfig({
        ...config,
        baseUpdatedAt: payload.updatedAt,
        lastSyncedHash: await stateHash(),
        lastSyncedAt: new Date().toISOString()
      });
      showToast('Library synced from the cloud copy.');
      return true;
    } finally {
      syncBusy = false;
      lastSyncPullAt = Date.now();
    }
  }

  elements.syncButton.addEventListener('click', () => {
    mode = 'sync';
    showSyncError('');
    render();
    renderSyncStatus();
  });
  elements.syncCancelButton.addEventListener('click', () => { mode = 'main'; render(); });
  elements.syncCreateButton.addEventListener('click', async () => {
    if (loadSyncConfig() && !(await confirmAction('Create a new sync code? This device will stop syncing with the old code.', { confirmLabel: 'Create new code' }))) return;
    const code = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
    saveSyncConfig({ code, baseUpdatedAt: null, lastSyncedHash: null, lastSyncedAt: null });
    elements.syncCodeInput.value = formatSyncCode(code);
    showSyncError('');
    try {
      if (await pushSync({ force: true })) {
        showToast('Sync is on. Save this code somewhere safe and enter it on your other devices.');
      }
    } catch (error) {
      console.error(error);
      showSyncError('Could not reach the sync server. Is the Netlify sync function deployed? Your code is saved on this device and sync will retry.');
    }
    renderSyncStatus();
  });
  elements.syncUseButton.addEventListener('click', async () => {
    const code = parseSyncCode(elements.syncCodeInput.value);
    if (!code) {
      showSyncError('That does not look like a sync code. Check for missing characters.');
      return;
    }
    saveSyncConfig({ code, baseUpdatedAt: null, lastSyncedHash: null, lastSyncedAt: null });
    showSyncError('');
    try {
      await pullSync({ manual: true });
    } catch (error) {
      console.error(error);
      showSyncError('Could not sync with that code. Check the code and your connection.');
    }
    renderSyncStatus();
  });
  elements.syncNowButton.addEventListener('click', async () => {
    showSyncError('');
    try {
      await pullSync({ manual: true });
    } catch (error) {
      console.error(error);
      showSyncError('Sync failed. Check your connection; your charts are still saved on this device.');
    }
    renderSyncStatus();
  });
  elements.syncCopyButton.addEventListener('click', async () => {
    const config = loadSyncConfig();
    if (!config) return;
    try {
      await navigator.clipboard.writeText(formatSyncCode(config.code));
      showToast('Sync code copied. Keep it private.');
    } catch {
      elements.syncCodeInput.select();
      showToast('Sync code selected. Copy it from the box.');
    }
  });
  elements.syncOffButton.addEventListener('click', async () => {
    if (!(await confirmAction('Turn off sync on this device? The cloud copy stays until you delete it.', { confirmLabel: 'Turn off' }))) return;
    saveSyncConfig(null);
    elements.syncCodeInput.value = '';
    showToast('Sync turned off on this device.');
  });
  elements.syncDeleteButton.addEventListener('click', async () => {
    const config = loadSyncConfig();
    if (!config) return;
    if (!(await confirmAction('Delete the encrypted cloud copy? Devices with this code will stop syncing. Local libraries are not deleted.', { confirmLabel: 'Delete cloud copy', danger: true }))) return;
    try {
      const { id } = await syncIdAndKey(config.code);
      const response = await fetch(`${SYNC_ENDPOINT}?id=${id}`, { method: 'DELETE' });
      if (!response.ok && response.status !== 404) throw new Error(`Sync server returned ${response.status}`);
      saveSyncConfig(null);
      elements.syncCodeInput.value = '';
      showToast('Cloud copy deleted and sync turned off on this device.');
    } catch (error) {
      console.error(error);
      showSyncError('Could not delete the cloud copy. Check your connection.');
    }
  });
  window.addEventListener('focus', () => {
    if (loadSyncConfig() && Date.now() - lastSyncPullAt > 30000) pullSync().catch(() => {});
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && loadSyncConfig() && Date.now() - lastSyncPullAt > 30000) {
      pullSync().catch(() => {});
    }
  });


  elements.resetButton.addEventListener('click', async () => {
    const chart = activeChart();
    if (!(await confirmAction(`Reset “${chart.title}”? Labels, hidden chairs, colors, stands, and layout options will be cleared. The title, notes, and row counts will stay.`, { confirmLabel: 'Reset chart', danger: true }))) return;
    commit((mutableChart) => {
      mutableChart.rows.forEach((row) => {
        row.labels = [];
        row.labelSize = 15;
      });
      mutableChart.slots = {};
      mutableChart.straightRows = 0;
      mutableChart.showNumbers = true;
      mutableChart.restartNumbers = false;
      mutableChart.rowLetters = false;
      mutableChart.showStands = false;
      mutableChart.sharedStands = {};
      mutableChart.flip = false;
      mutableChart.seatSize = 100;
      mutableChart.podiumEnabled = true;
      mutableChart.podiumStand = true;
    }, 'Chart reset. Undo can restore the previous version during this session.');
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (mode === 'labels') closeLabelEditor(false);
      else if (mode === 'colors') {
        mode = 'main';
        render();
      } else if (mode === 'url') {
        closeUrlImporter();
      } else if (mode === 'sync') {
        mode = 'main';
        render();
      }
      return;
    }

    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      saveChanges();
      return;
    }
    const target = event.target;
    const isTyping = target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement;
    if (isTyping) return;

    const modifier = event.metaKey || event.ctrlKey;
    if (!modifier) return;
    const key = event.key.toLowerCase();
    if (key === 'z' && event.shiftKey) {
      event.preventDefault();
      redo();
    } else if (key === 'z') {
      event.preventDefault();
      undo();
    } else if (key === 'p') {
      event.preventDefault();
      if (mode === 'labels') showToast('Finish or cancel label editing before printing.');
      else window.print();
    }
  });

  window.addEventListener('beforeunload', (event) => {
    if (!anyDirty()) return;
    event.preventDefault();
    event.returnValue = '';
  });

  if (window.desktopApp) {
    const isTyping = () => {
      const target = document.activeElement;
      return target instanceof HTMLInputElement
        || target instanceof HTMLTextAreaElement
        || target instanceof HTMLSelectElement;
    };
    if (typeof window.desktopApp.onUndo === 'function') {
      window.desktopApp.onUndo(() => {
        if (isTyping()) document.execCommand('undo');
        else undo();
      });
    }
    if (typeof window.desktopApp.onRedo === 'function') {
      window.desktopApp.onRedo(() => {
        if (isTyping()) document.execCommand('redo');
        else redo();
      });
    }
    if (typeof window.desktopApp.onPrint === 'function') {
      window.desktopApp.onPrint(() => {
        if (mode === 'labels') showToast('Finish or cancel label editing before printing.');
        else window.print();
      });
    }
  }

  populatePalette();
  updateSaveUi();
  render();
  importChartFromShareLink();
  if (loadSyncConfig()) pullSync().catch(() => {});
})();
