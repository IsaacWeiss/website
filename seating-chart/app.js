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

  const elements = {
    mainMode: document.querySelector('#main-mode'),
    labelMode: document.querySelector('#label-mode'),
    colorMode: document.querySelector('#color-mode'),
    urlMode: document.querySelector('#url-mode'),
    syncMode: document.querySelector('#sync-mode'),
    chartLibraryButton: document.querySelector('#chart-library-button'),
    libraryDialog: document.querySelector('#library-dialog'),
    libraryCloseButton: document.querySelector('#library-close-button'),
    chartLibrary: document.querySelector('#chart-library'),
    chartLibraryCount: document.querySelector('#chart-library-count'),
    newChartButton: document.querySelector('#new-chart-button'),
    duplicateChartButton: document.querySelector('#duplicate-chart-button'),
    deleteChartButton: document.querySelector('#delete-chart-button'),
    chartTitle: document.querySelector('#chart-title'),
    rowControls: document.querySelector('#row-controls'),
    addRowButton: document.querySelector('#add-row-button'),
    straightMinus: document.querySelector('#straight-minus'),
    straightPlus: document.querySelector('#straight-plus'),
    straightValue: document.querySelector('#straight-value'),
    showNumbers: document.querySelector('#show-numbers'),
    restartNumbers: document.querySelector('#restart-numbers'),
    rowLetters: document.querySelector('#row-letters'),
    showStands: document.querySelector('#show-stands'),
    standsHint: document.querySelector('#stands-hint'),
    flipChart: document.querySelector('#flip-chart'),
    seatSizeMinus: document.querySelector('#seat-size-minus'),
    seatSizePlus: document.querySelector('#seat-size-plus'),
    seatSizeValue: document.querySelector('#seat-size-value'),
    editColorsButton: document.querySelector('#edit-colors-button'),
    undoButton: document.querySelector('#undo-button'),
    redoButton: document.querySelector('#redo-button'),
    printButton: document.querySelector('#print-button'),
    exportButton: document.querySelector('#export-button'),
    exportBgrecoButton: document.querySelector('#export-bgreco-button'),
    copyShareLinkButton: document.querySelector('#copy-share-link-button'),
    syncButton: document.querySelector('#sync-button'),
    syncCancelButton: document.querySelector('#sync-cancel-button'),
    syncStatus: document.querySelector('#sync-status'),
    syncCodeInput: document.querySelector('#sync-code-input'),
    syncError: document.querySelector('#sync-error'),
    syncCreateButton: document.querySelector('#sync-create-button'),
    syncUseButton: document.querySelector('#sync-use-button'),
    syncNowButton: document.querySelector('#sync-now-button'),
    syncCopyButton: document.querySelector('#sync-copy-button'),
    syncOffButton: document.querySelector('#sync-off-button'),
    syncDeleteButton: document.querySelector('#sync-delete-button'),
    shareDialog: document.querySelector('#share-dialog'),
    shareDialogNote: document.querySelector('#share-dialog-note'),
    shareUrlInput: document.querySelector('#share-url-input'),
    shareCopyButton: document.querySelector('#share-copy-button'),
    shareCloseButton: document.querySelector('#share-close-button'),
    confirmDialog: document.querySelector('#confirm-dialog'),
    confirmDialogMessage: document.querySelector('#confirm-dialog-message'),
    confirmCancelButton: document.querySelector('#confirm-cancel-button'),
    confirmOkButton: document.querySelector('#confirm-ok-button'),
    fileDialog: document.querySelector('#file-dialog'),
    fileDialogTitle: document.querySelector('#file-dialog-title'),
    fileDialogText: document.querySelector('#file-dialog-text'),
    fileCancelButton: document.querySelector('#file-cancel-button'),
    fileActionButton: document.querySelector('#file-action-button'),
    importBgrecoUrlButton: document.querySelector('#import-bgreco-url-button'),
    importButton: document.querySelector('#import-button'),
    importFileInput: document.querySelector('#import-file-input'),
    resetButton: document.querySelector('#reset-button'),
    labelCancelButton: document.querySelector('#label-cancel-button'),
    labelModeTitle: document.querySelector('#label-mode-title'),
    labelTextarea: document.querySelector('#label-textarea'),
    labelSizeMinus: document.querySelector('#label-size-minus'),
    labelSizePlus: document.querySelector('#label-size-plus'),
    labelSizeValue: document.querySelector('#label-size-value'),
    labelDoneButton: document.querySelector('#label-done-button'),
    colorDoneButton: document.querySelector('#color-done-button'),
    colorPalette: document.querySelector('#color-palette'),
    customColor: document.querySelector('#custom-color'),
    customColorValue: document.querySelector('#custom-color-value'),
    paintOutline: document.querySelector('#paint-outline'),
    paintLabel: document.querySelector('#paint-label'),
    colorPreviewSwatch: document.querySelector('#color-preview-swatch'),
    resetColorsButton: document.querySelector('#reset-colors-button'),
    urlCancelButton: document.querySelector('#url-cancel-button'),
    bgrecoUrlInput: document.querySelector('#bgreco-url-input'),
    urlImportError: document.querySelector('#url-import-error'),
    urlImportButton: document.querySelector('#url-import-button'),
    modeBanner: document.querySelector('#mode-banner'),
    printedTitle: document.querySelector('#printed-title'),
    chartSvg: document.querySelector('#chart-svg'),
    rowLinesLayer: document.querySelector('#row-lines-layer'),
    standsLayer: document.querySelector('#stands-layer'),
    chairsLayer: document.querySelector('#chairs-layer'),
    podiumLayer: document.querySelector('#podium-layer'),
    chartNotes: document.querySelector('#chart-notes'),
    notesCard: document.querySelector('#notes-card'),
    printedNotes: document.querySelector('#printed-notes'),
    toast: document.querySelector('#toast')
  };

  let state = loadState();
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
      if (typeof elements.confirmDialog.showModal === 'function') elements.confirmDialog.showModal();
      else elements.confirmDialog.setAttribute('open', '');
      elements.confirmCancelButton.focus();
    });
  }
  function settleConfirm(value) {
    if (!confirmResolver) return;
    const resolve = confirmResolver;
    confirmResolver = null;
    if (typeof elements.confirmDialog.close === 'function' && elements.confirmDialog.open) {
      elements.confirmDialog.close();
    } else {
      elements.confirmDialog.removeAttribute('open');
    }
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
  elements.confirmDialog.addEventListener('click', (event) => {
    if (event.target === elements.confirmDialog) settleConfirm(false);
  });

  // Load/save interstitials explain the file round-trip before the
  // download or file picker happens.
  let fileDialogAction = null;
  function showFileDialog({ title, text, actionLabel, action }) {
    elements.fileDialogTitle.textContent = title;
    elements.fileDialogText.textContent = text;
    elements.fileActionButton.textContent = actionLabel;
    fileDialogAction = action;
    if (typeof elements.fileDialog.showModal === 'function') elements.fileDialog.showModal();
    else elements.fileDialog.setAttribute('open', '');
    elements.fileActionButton.focus();
  }
  function closeFileDialog() {
    fileDialogAction = null;
    if (typeof elements.fileDialog.close === 'function' && elements.fileDialog.open) {
      elements.fileDialog.close();
    } else {
      elements.fileDialog.removeAttribute('open');
    }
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
  elements.fileDialog.addEventListener('click', (event) => {
    if (event.target === elements.fileDialog) closeFileDialog();
  });
  let textEditSnapshot = null;

  function makeId(prefix = 'id') {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return `${prefix}-${window.crypto.randomUUID()}`;
    }
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function blankRows() {
    return Array.from({ length: 4 }, () => ({ count: 0, labels: [], labelSize: 15 }));
  }

  function defaultRows() {
    return [8, 12, 16, 20, 12].map((count) => ({ count, labels: [], labelSize: 15 }));
  }

  function createChart(name) {
    const chart = {
      id: makeId('chart'),
      name,
      title: name,
      notes: '',
      rows: defaultRows(),
      straightRows: 1,
      showNumbers: true,
      restartNumbers: false,
      rowLetters: false,
      showStands: false,
      sharedStands: {},
      flip: false,
      seatSize: 100,
      podiumEnabled: false,
      podiumStand: true,
      slots: {},
      updatedAt: new Date().toISOString()
    };

    return chart;
  }

  function defaultState() {
    const chart = createChart('New Band/Orchestra Chart');
    return { version: 2, activeChartId: chart.id, charts: [chart] };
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
          outlineColor: validColor(slot.outlineColor, Core.DEFAULT_SLOT.outlineColor),
          labelColor: validColor(slot.labelColor, Core.DEFAULT_SLOT.labelColor),
          fillColor: validColor(slot.fillColor, Core.DEFAULT_SLOT.fillColor),
          stand: slot.stand !== false
        };
      });
    }

    const name = String(candidate.name || candidate.title || 'Untitled chart').slice(0, 500);
    return {
      id: String(candidate.id || makeId('chart')),
      name,
      title: String(candidate.title || name).slice(0, 500),
      notes: String(candidate.notes || '').slice(0, 20000),
      rows,
      straightRows: Core.clampInteger(candidate.straightRows, 0, rows.length, 0),
      showNumbers: candidate.showNumbers !== false,
      restartNumbers: Boolean(candidate.restartNumbers),
      rowLetters: Boolean(candidate.rowLetters),
      showStands: Boolean(candidate.showStands),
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
      slots,
      updatedAt: candidate.updatedAt || new Date().toISOString()
    };
  }

  function normalizeState(candidate) {
    if (!candidate || !Array.isArray(candidate.charts)) return null;
    const charts = candidate.charts.slice(0, 100).map(normalizeChart).filter(Boolean);
    if (!charts.length) return null;
    const seenIds = new Set();
    charts.forEach((chart) => {
      if (seenIds.has(chart.id)) chart.id = makeId('chart');
      seenIds.add(chart.id);
    });
    const activeChartId = charts.some((chart) => chart.id === candidate.activeChartId)
      ? candidate.activeChartId
      : charts[0].id;
    return { version: 2, activeChartId, charts };
  }

  function loadState() {
    let saved = null;
    try {
      saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const normalized = normalizeState(JSON.parse(saved));
        if (normalized) return normalized;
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

  function saveState() {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      scheduleSyncPush();
      return true;
    } catch (error) {
      console.warn('Could not save seating charts.', error);
      showToast('This chart could not be saved automatically. Export a backup to keep a copy.');
      return false;
    }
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
    activeChart().updatedAt = new Date().toISOString();
    const saved = saveState();
    render();
    if (message && saved) showToast(message);
  }

  function replaceState(nextState, message) {
    pushHistory(undoStack, clone(state), nextState.activeChartId);
    redoStack = [];
    state = nextState;
    mode = 'main';
    editingRowIndex = null;
    labelPreviewSize = null;
    const saved = saveState();
    render();
    if (message && saved) showToast(message);
  }

  function undo() {
    if (mode === 'labels') {
      showToast('Finish or cancel label editing before undoing.');
      return;
    }
    const entry = undoStack[undoStack.length - 1];
    if (!entry) return;
    if (entry.chartId !== state.activeChartId) {
      showToast('Nothing to undo for this chart.');
      return;
    }
    undoStack.pop();
    pushHistory(redoStack, clone(state), entry.state.activeChartId);
    const previousMode = mode;
    state = entry.state;
    mode = previousMode === 'colors' && state.activeChartId === entry.chartId ? 'colors' : 'main';
    editingRowIndex = null;
    labelPreviewSize = null;
    const saved = saveState();
    render();
    if (saved) showToast('Undone.');
  }

  function redo() {
    if (mode === 'labels') {
      showToast('Finish or cancel label editing before redoing.');
      return;
    }
    const entry = redoStack[redoStack.length - 1];
    if (!entry) return;
    if (entry.chartId !== state.activeChartId) {
      showToast('Nothing to redo for this chart.');
      return;
    }
    redoStack.pop();
    pushHistory(undoStack, clone(state), entry.state.activeChartId);
    const previousMode = mode;
    state = entry.state;
    mode = previousMode === 'colors' && state.activeChartId === entry.chartId ? 'colors' : 'main';
    editingRowIndex = null;
    labelPreviewSize = null;
    const saved = saveState();
    render();
    if (saved) showToast('Redone.');
  }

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
    const chart = activeChart();
    elements.mainMode.hidden = mode !== 'main';
    elements.labelMode.hidden = mode !== 'labels';
    elements.colorMode.hidden = mode !== 'colors';
    elements.urlMode.hidden = mode !== 'url';
    elements.syncMode.hidden = mode !== 'sync';
    renderMainControls(chart);
    renderHeader(chart);
    renderChart(chart);
    elements.undoButton.disabled = !undoStack.length
      || undoStack[undoStack.length - 1].chartId !== chart.id;
    elements.redoButton.disabled = !redoStack.length
      || redoStack[redoStack.length - 1].chartId !== chart.id;
    document.title = `${chart.title || chart.name} · Band/Orchestra Seating Chart`;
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
      row.title = item.name;

      const icon = document.createElement('span');
      icon.className = 'chart-file-icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = '𝄞';

      const text = document.createElement('span');
      text.className = 'chart-file-text';
      const name = document.createElement('span');
      name.className = 'chart-file-name';
      name.textContent = item.name;
      const meta = document.createElement('span');
      meta.className = 'chart-file-meta';
      const visible = Core.visibleChairCount(item);
      meta.textContent =
        `${item.rows.length} rows · ${visible} chairs · ${formatUpdatedAt(item.updatedAt)}`;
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
    } else if (mode === 'colors') {
      strong.textContent = 'Paint mode. ';
      elements.modeBanner.append(strong, document.createTextNode('Left-click paints outline/label; right-click sets fill.'));
    } else if (mode === 'url') {
      strong.textContent = 'Import bgreco URL. ';
      elements.modeBanner.append(strong, document.createTextNode('Paste a chart URL in the sidebar to add it to the library.'));
    } else if (mode === 'sync') {
      strong.textContent = 'Sync across devices. ';
      elements.modeBanner.append(strong, document.createTextNode('Your library is encrypted with your sync code before it leaves this device.'));
    }
    elements.modeBanner.hidden = mode === 'main';
  }

  function svgElement(name, attributes = {}, textContent) {
    const element = document.createElementNS(SVG_NS, name);
    Object.entries(attributes).forEach(([key, value]) => element.setAttribute(key, String(value)));
    if (textContent !== undefined) element.textContent = textContent;
    return element;
  }

  function computeViewBox(chart, layout, assignments) {
    const seats = layout.rows.flatMap((row) => row.seats);
    const xs = seats.map((seat) => seat.x);
    const ys = seats.map((seat) => seat.y);
    if (chart.showStands) {
      xs.push(...seats.map((seat) => seat.standX));
      ys.push(...seats.map((seat) => seat.standY));
    }

    let paddingX = 78;
    let paddingY = 48;
    if (assignments) {
      assignments.forEach((assignment, key) => {
        const displayText = assignment.label || assignment.number || '';
        if (!displayText || assignment.hidden) return;
        const rowIndex = Number(key.split(':')[0]);
        const row = chart.rows[rowIndex];
        if (!row) return;
        const fontSize = row.labelSize * chart.seatSize / 100 * 4 / 3;
        const lines = displayText.split('%');
        const widestLine = Math.max(...lines.map((line) => line.length));
        paddingX = Math.max(paddingX, Math.min(190, widestLine * fontSize * 0.34 + 28));
        paddingY = Math.max(paddingY, Math.min(120, lines.length * fontSize * 0.75 + 28));
      });
    }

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

  function createStandTarget({ x, y, enabled, shared = false, label, onToggle }) {
    const group = svgElement('g', {
      class: `stand-target${shared ? ' shared' : ''}${enabled ? '' : ' off'}`,
      transform: `translate(${x} ${y})`,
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
          stroke: slot.outlineColor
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
            fill: slot.labelColor,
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
          if (mode === 'colors') paintChairFill(seat.rowIndex, seat.columnIndex);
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

  function paintChair(rowIndex, columnIndex) {
    if (!elements.paintOutline.checked && !elements.paintLabel.checked) {
      showToast('Choose “Change chair outline,” “Change label,” or both before painting.');
      return;
    }
    commit((chart) => {
      const slot = ensureSlot(chart, rowIndex, columnIndex);
      if (elements.paintOutline.checked) slot.outlineColor = selectedColor;
      if (elements.paintLabel.checked) slot.labelColor = selectedColor;
    });
  }

  function paintChairFill(rowIndex, columnIndex) {
    commit((chart) => {
      ensureSlot(chart, rowIndex, columnIndex).fillColor = selectedColor;
    }, 'Chair fill updated.');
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
      const nextSlots = {};
      Object.entries(mutableChart.slots).forEach(([key, slot]) => {
        const [slotRow, slotColumn] = key.split(':').map(Number);
        if (slotRow < rowIndex) nextSlots[key] = slot;
        else if (slotRow > rowIndex) nextSlots[Core.slotKey(slotRow - 1, slotColumn)] = slot;
      });
      mutableChart.slots = nextSlots;
      const nextSharedStands = {};
      Object.entries(mutableChart.sharedStands || {}).forEach(([key, enabled]) => {
        const [standRow, standColumn] = key.split(':').map(Number);
        if (standRow < rowIndex) nextSharedStands[key] = enabled;
        else if (standRow > rowIndex) nextSharedStands[Core.slotKey(standRow - 1, standColumn)] = enabled;
      });
      mutableChart.sharedStands = nextSharedStands;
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

  function setSelectedColor(color) {
    selectedColor = validColor(color, '#000000').toLowerCase();
    elements.customColor.value = selectedColor;
    elements.customColorValue.textContent = selectedColor;
    elements.colorPreviewSwatch.style.background = selectedColor;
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
    }));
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

  function formatUpdatedAt(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const today = new Date();
    const sameDay = date.toDateString() === today.toDateString();
    const yesterday = new Date(today);
    yesterday.setDate(today.getDate() - 1);
    if (sameDay) return 'today';
    if (date.toDateString() === yesterday.toDateString()) return 'yesterday';
    return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function selectChart(chartId) {
    if (!state.charts.some((item) => item.id === chartId)) return;
    state.activeChartId = chartId;
    mode = 'main';
    editingRowIndex = null;
    labelPreviewSize = null;
    saveState();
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
    if (typeof elements.libraryDialog.close === 'function') elements.libraryDialog.close();
    else elements.libraryDialog.removeAttribute('open');
  }

  elements.chartLibraryButton.addEventListener('click', () => {
    render();
    if (typeof elements.libraryDialog.showModal === 'function') {
      elements.libraryDialog.showModal();
    } else {
      elements.libraryDialog.setAttribute('open', '');
    }
    const selected = elements.chartLibrary.querySelector('.chart-file.selected');
    if (selected) selected.focus();
  });
  elements.libraryCloseButton.addEventListener('click', () => closeLibraryDialog());
  elements.libraryDialog.addEventListener('click', (event) => {
    if (event.target === elements.libraryDialog) closeLibraryDialog();
  });

  elements.newChartButton.addEventListener('click', () => {
    let suffix = state.charts.length + 1;
    while (state.charts.some((item) => item.name === `New Band/Orchestra Chart ${suffix}`)) suffix += 1;
    const chart = createChart(`New Band/Orchestra Chart ${suffix}`);
    replaceState({ ...state, activeChartId: chart.id, charts: [...state.charts, chart] }, 'New chart created.');
    if (elements.libraryDialog.open) closeLibraryDialog();
    elements.chartTitle.focus();
    elements.chartTitle.select();
  });

  elements.duplicateChartButton.addEventListener('click', () => {
    const chart = clone(activeChart());
    chart.id = makeId('chart');
    chart.name = `${chart.name} copy`;
    chart.title = `${chart.title || chart.name} copy`;
    chart.updatedAt = new Date().toISOString();
    replaceState({ ...state, activeChartId: chart.id, charts: [...state.charts, chart] }, 'Chart duplicated.');
  });

  elements.deleteChartButton.addEventListener('click', async () => {
    const chart = activeChart();
    if (!(await confirmAction(`Delete “${chart.name}”? This can be undone during this session.`, { confirmLabel: 'Delete', danger: true }))) return;
    const deletedIndex = state.charts.findIndex((item) => item.id === chart.id);
    const charts = state.charts.filter((item) => item.id !== chart.id);
    // Deleting the last chart leaves a fresh default chart in its place.
    if (!charts.length) charts.push(createChart('New Band/Orchestra Chart'));
    const nextChart = charts[Math.min(deletedIndex, charts.length - 1)];
    replaceState({ ...state, activeChartId: nextChart.id, charts }, 'Chart deleted.');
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
    chart.name = elements.chartTitle.value.trim() || 'Untitled chart';
    chart.updatedAt = new Date().toISOString();
    saveState();
    renderHeader(chart);
    const selectedRow = elements.chartLibrary.querySelector('.chart-file.selected .chart-file-name');
    if (selectedRow) selectedRow.textContent = chart.name;
    document.title = `${chart.name} · Band/Orchestra Seating Chart`;
  });

  elements.chartNotes.addEventListener('focus', beginTextEdit);
  elements.chartNotes.addEventListener('change', finishTextEdit);
  elements.chartNotes.addEventListener('input', () => {
    const chart = activeChart();
    chart.notes = elements.chartNotes.value;
    chart.updatedAt = new Date().toISOString();
    elements.printedNotes.textContent = chart.notes;
    elements.notesCard.classList.toggle('notes-empty', chart.notes.trim() === '');
    saveState();
  });

  elements.addRowButton.addEventListener('click', () => {
    if (!applyRowCounts({ quiet: true })) return;
    if (activeChart().rows.length >= 12) return;
    commit((chart) => {
      chart.rows.push({ count: 0, labels: [], labelSize: 15 });
    }, `Row ${activeChart().rows.length + 1} added at the back.`);
  });


  elements.straightMinus.addEventListener('click', () => {
    commit((chart) => { chart.straightRows = Math.max(0, chart.straightRows - 1); });
  });
  elements.straightPlus.addEventListener('click', () => {
    commit((chart) => { chart.straightRows = Math.min(chart.rows.length, chart.straightRows + 1); });
  });

  elements.showNumbers.addEventListener('change', () => {
    commit((chart) => { chart.showNumbers = elements.showNumbers.checked; });
  });
  elements.restartNumbers.addEventListener('change', () => {
    commit((chart) => { chart.restartNumbers = elements.restartNumbers.checked; });
  });
  elements.rowLetters.addEventListener('change', () => {
    commit((chart) => { chart.rowLetters = elements.rowLetters.checked; });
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
  elements.seatSizeMinus.addEventListener('click', () => {
    commit((chart) => { chart.seatSize = Math.max(50, chart.seatSize - 10); });
  });
  elements.seatSizePlus.addEventListener('click', () => {
    commit((chart) => { chart.seatSize = Math.min(200, chart.seatSize + 10); });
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
  elements.customColor.addEventListener('input', () => setSelectedColor(elements.customColor.value));
  elements.resetColorsButton.addEventListener('click', async () => {
    if (!(await confirmAction('Reset every chair outline, label, and fill color? Hidden chairs and stands will stay as they are.', { confirmLabel: 'Reset colors', danger: true }))) return;
    commit((chart) => {
      Object.values(chart.slots).forEach((slot) => {
        slot.outlineColor = Core.DEFAULT_SLOT.outlineColor;
        slot.labelColor = Core.DEFAULT_SLOT.labelColor;
        slot.fillColor = Core.DEFAULT_SLOT.fillColor;
      });
    }, 'Chair colors reset.');
  });

  elements.labelCancelButton.addEventListener('click', () => closeLabelEditor(false));
  elements.labelDoneButton.addEventListener('click', () => closeLabelEditor(true));
  elements.labelSizeMinus.addEventListener('click', () => {
    labelPreviewSize = Math.max(8, (labelPreviewSize || 15) - 1);
    elements.labelSizeValue.textContent = String(Number(labelPreviewSize.toFixed(2)));
    renderChart(activeChart());
  });
  elements.labelSizePlus.addEventListener('click', () => {
    labelPreviewSize = Math.min(32, (labelPreviewSize || 15) + 1);
    elements.labelSizeValue.textContent = String(Number(labelPreviewSize.toFixed(2)));
    renderChart(activeChart());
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

  elements.exportButton.addEventListener('click', () => {
    showFileDialog({
      title: 'Save backup',
      text: 'Click Save to save the chart data file to your computer. '
        + 'When you return to this page later, you can open the file by clicking '
        + 'the Import backup button at the top of the page. '
        + 'Treat the file as private if it contains student names.',
      actionLabel: 'Save',
      action: () => {
        download(
          `${slugify(activeChart().title)}-seating-chart-backup.json`,
          JSON.stringify(state, null, 2),
          'application/json;charset=utf-8'
        );
        showToast('Backup exported. Treat it as private if it contains student names.');
      }
    });
  });


  async function addImportedBgrecoChart(bgrecoChart) {
    if (!(await confirmAction(`Import “${bgrecoChart.title}” as a new chart in the library?`, { confirmLabel: 'Import' }))) return false;
    const chart = normalizeChart({ ...bgrecoChart, id: makeId('chart') });
    if (state.charts.some((candidate) => candidate.name === chart.name)) {
      let suffix = 2;
      while (state.charts.some((candidate) => candidate.name === `${chart.name} (${suffix})`)) suffix += 1;
      chart.name = `${chart.name} (${suffix})`;
    }
    replaceState(
      { ...state, activeChartId: chart.id, charts: [...state.charts, chart] },
      'bgreco chart imported.'
    );
    return true;
  }

  elements.exportBgrecoButton.addEventListener('click', () => {
    const chart = activeChart();
    const warnings = [];
    const hasSeparateColors = chart.rows.some((row, rowIndex) => (
      Array.from({ length: row.count }, (_, columnIndex) => Core.getSlot(chart, rowIndex, columnIndex))
        .some((slot) => slot.outlineColor.toLowerCase() !== slot.labelColor.toLowerCase())
    ));
    if (hasSeparateColors) warnings.push('separate outline/label colors will be combined');
    const hasCustomStands = Object.keys(chart.sharedStands || {}).length > 0
      || Object.values(chart.slots).some((slot) => slot.stand === false);
    if (!chart.showStands && hasCustomStands) {
      warnings.push('stand choices are omitted while music stands are hidden');
    }
    showFileDialog({
      title: 'Save bgreco TXT',
      text: 'Click Save to save the chart data file to your computer. '
        + 'When you return to this page later, you can open the file by clicking '
        + 'the Import backup button at the top of the page, or load it on bgreco.net.'
        + (warnings.length ? ` Note: ${warnings.join('; ')}.` : ''),
      actionLabel: 'Save',
      action: () => {
        download(
          `${slugify(chart.title)}-bgreco.txt`,
          Core.chartToBgrecoText(chart),
          'text/plain;charset=utf-8'
        );
        showToast('bgreco TXT exported.');
      }
    });
  });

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

  // Share links carry the app's own chart format, not bgreco's, so
  // separate outline/label colors, hidden-stand choices, name vs title,
  // and seat scale survive the trip.
  function sharePayload(chart) {
    const { id, updatedAt, ...rest } = chart;
    return JSON.stringify({ app: 'bgreco-style-seating-chart', version: 2, chart: rest });
  }
  function chartFromShareText(text) {
    const parsed = JSON.parse(text);
    if (!parsed || parsed.app !== 'bgreco-style-seating-chart' || !parsed.chart) return null;
    return normalizeChart({ ...parsed.chart, id: makeId('chart') });
  }

  async function encodeShareChart(chart) {
    const bytes = new TextEncoder().encode(sharePayload(chart));
    if (typeof CompressionStream === 'function') {
      const stream = new Blob([bytes]).stream()
        .pipeThrough(new CompressionStream('gzip'));
      const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
      return `g${bytesToBase64Url(compressed)}`;
    }
    return `u${bytesToBase64Url(bytes)}`;
  }

  async function decodeShareChart(value) {
    const bytes = base64UrlToBytes(value.slice(1));
    if (value.startsWith('g')) {
      if (typeof DecompressionStream !== 'function') {
        throw new Error('This browser cannot decompress share links.');
      }
      const stream = new Blob([bytes]).stream()
        .pipeThrough(new DecompressionStream('gzip'));
      return new Response(stream).text();
    }
    if (value.startsWith('u')) return new TextDecoder().decode(bytes);
    throw new Error('Unknown share-link format.');
  }

  async function createShortShareLink(chart) {
    const secret = crypto.getRandomValues(new Uint8Array(16));
    const key = await crypto.subtle.importKey('raw', secret, 'AES-GCM', false, ['encrypt']);
    const plain = new TextEncoder().encode(sharePayload(chart));
    let payload = plain;
    let compressed = false;
    if (typeof CompressionStream === 'function') {
      payload = new Uint8Array(await new Response(
        new Blob([plain]).stream().pipeThrough(new CompressionStream('gzip'))
      ).arrayBuffer());
      compressed = true;
    }
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, payload));
    const response = await fetch('/.netlify/functions/seating-share', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        version: 1,
        compressed,
        iv: bytesToBase64Url(iv),
        data: bytesToBase64Url(cipher)
      })
    });
    if (!response.ok) throw new Error(`Share server returned ${response.status}`);
    const { id } = await response.json();
    if (!/^[A-Za-z0-9]{10}$/.test(id || '')) throw new Error('Share server returned a bad ID.');
    return `${window.location.href.split('#')[0]}#s=${id}.${bytesToBase64Url(secret)}`;
  }

  elements.copyShareLinkButton.addEventListener('click', async () => {
    try {
      let url;
      let short = true;
      try {
        url = await createShortShareLink(activeChart());
      } catch (shortError) {
        // Static hosting / desktop app: fall back to carrying the whole
        // chart in the fragment. Longer, but needs no server.
        console.warn('Short share link unavailable:', shortError);
        short = false;
        const encoded = await encodeShareChart(activeChart());
        url = `${window.location.href.split('#')[0]}#chart=${encoded}`;
      }
      window.history.replaceState(null, '', url);
      let copied = false;
      if (navigator.clipboard && window.isSecureContext) {
        try {
          await navigator.clipboard.writeText(url);
          copied = true;
        } catch { copied = false; }
      }
      elements.shareUrlInput.value = url;
      elements.shareDialogNote.textContent = (copied ? 'Copied to your clipboard. ' : '')
        + (short
          ? 'The chart is encrypted on the server; the key is in this link. Anyone with the link can open the chart.'
          : 'The whole chart travels inside this link; no server copy was made. Anyone with the link can open the chart.');
      if (typeof elements.shareDialog.showModal === 'function') elements.shareDialog.showModal();
      else elements.shareDialog.setAttribute('open', '');
      elements.shareUrlInput.focus();
      elements.shareUrlInput.select();
    } catch (error) {
      console.error(error);
      showToast('Could not create a share link in this browser.');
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
        let plain = new Uint8Array(await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv: base64UrlToBytes(payload.iv) },
          key,
          base64UrlToBytes(payload.data)
        ));
        if (payload.compressed) {
          plain = new Uint8Array(await new Response(
            new Blob([plain]).stream().pipeThrough(new DecompressionStream('gzip'))
          ).arrayBuffer());
        }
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
    if (typeof elements.shareDialog.close === 'function' && elements.shareDialog.open) {
      elements.shareDialog.close();
    } else {
      elements.shareDialog.removeAttribute('open');
    }
  }
  elements.shareCloseButton.addEventListener('click', closeShareDialog);
  elements.shareDialog.addEventListener('click', (event) => {
    if (event.target === elements.shareDialog) closeShareDialog();
  });
  elements.shareCopyButton.addEventListener('click', async () => {
    elements.shareUrlInput.focus();
    elements.shareUrlInput.select();
    try {
      await navigator.clipboard.writeText(elements.shareUrlInput.value);
      showToast('Share link copied.');
    } catch {
      showToast('Link selected. Copy it with Ctrl+C or ⌘C.');
    }
  });


  elements.importButton.addEventListener('click', () => {
    showFileDialog({
      title: 'Load saved chart',
      text: 'Select a saved chart from your computer: a backup file saved from '
        + 'this page, or a bgreco TXT chart. A backup replaces the charts '
        + 'currently in the app; a bgreco chart is added to your library.',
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
      if (bgrecoChart) {
        await addImportedBgrecoChart(bgrecoChart);
        return;
      }

      const restored = normalizeState(JSON.parse(text));
      if (!restored) {
        showToast('That file is not a valid JSON backup or bgreco TXT chart.');
        return;
      }
      if (!(await confirmAction('Import this backup and replace the charts currently in the app?', { confirmLabel: 'Import backup', danger: true }))) return;
      replaceState(restored, 'Backup imported.');
    } catch (error) {
      console.error(error);
      showToast('That file could not be read as a JSON backup or bgreco TXT chart.');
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
      elements.urlImportButton.textContent = 'Import chart';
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
    const bytes = new TextEncoder().encode(JSON.stringify(state));
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return bytesToBase64Url(digest);
  }

  async function encryptStateForSync(key) {
    const plain = new TextEncoder().encode(JSON.stringify(state));
    let payload = plain;
    let compressed = false;
    if (typeof CompressionStream === 'function') {
      payload = new Uint8Array(await new Response(
        new Blob([plain]).stream().pipeThrough(new CompressionStream('gzip'))
      ).arrayBuffer());
      compressed = true;
    }
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, payload));
    return {
      version: 1,
      compressed,
      updatedAt: new Date().toISOString(),
      iv: bytesToBase64Url(iv),
      data: bytesToBase64Url(cipher)
    };
  }

  async function decryptSyncedState(key, payload) {
    const iv = base64UrlToBytes(payload.iv);
    const cipher = base64UrlToBytes(payload.data);
    let plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, cipher));
    if (payload.compressed) {
      plain = new Uint8Array(await new Response(
        new Blob([plain]).stream().pipeThrough(new DecompressionStream('gzip'))
      ).arrayBuffer());
    }
    return normalizeState(JSON.parse(new TextDecoder().decode(plain)));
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
        if (manual) showToast(pushed ? 'Already in sync.' : 'Sync will retry automatically.');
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
        saveState();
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
    if (!(await confirmAction(`Reset “${chart.name}”? Labels, hidden chairs, colors, stands, and layout options will be cleared. The title, notes, and row counts will stay.`, { confirmLabel: 'Reset chart', danger: true }))) return;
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

  window.addEventListener('beforeunload', saveState);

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
  saveState();
  render();
  importChartFromShareLink();
  if (loadSyncConfig()) pullSync().catch(() => {});
})();
