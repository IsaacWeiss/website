(() => {
  'use strict';

  const Core = window.SeatingChartCore;
  // The pre-library-link local library key is left untouched and
  // unread: existing local libraries are not migrated.
  const GUEST_SESSION_KEY = 'orchestra-seating-chart:guest-session';
  const GUEST_MIRROR_KEY = 'orchestra-seating-chart:guest-mirror';
  const LIBRARY_CACHE_KEY = 'orchestra-seating-chart:library-cache';
  const LIBRARIES_CACHE_KEY = 'orchestra-seating-chart:libraries-cache';
  const COLLAB_SESSION_KEY = 'orchestra-seating-chart:collab-session';
  const STORE_ENDPOINT = '/.netlify/functions/seating-store';
  const SVG_NS = 'http://www.w3.org/2000/svg';
  // bgreco's chair palette, in its original order.
  const PALETTE = [
    '#000000', '#666666', '#ff0000', '#990000', '#ff9900', '#bf9000',
    '#00dd00', '#38761d', '#0088ff', '#0000ff', '#dd00dd', '#9900ff'
  ];

  // Every element id is kebab-case and its key here is the
  // camelCase of the id (save-button -> elements.saveButton).
  const elements = Object.fromEntries(
    [...document.querySelectorAll('[id]')].map((element) => [
      element.id.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()),
      element
    ])
  );

  function openDialog(dialog) {
    if (dialog.open) return; // double-click / repeated shortcut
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
  // × button and backdrop both close; close defaults to just closing.
  function wireDialogClose(dialog, button, close = () => closeDialog(dialog)) {
    button.addEventListener('click', close);
    closeOnBackdrop(dialog, close);
  }
  async function copyLink(input, successMessage) {
    input.focus();
    input.select();
    try {
      await navigator.clipboard.writeText(input.value);
      showToast(successMessage);
    } catch {
      showToast('Copy failed; the link is selected for manual copying.');
    }
  }
  function errorShower(element) {
    return (message) => {
      element.textContent = message || '';
      element.hidden = !message;
    };
  }

  function savedMap(charts) {
    return new Map(charts.map((chart) => [chart.id, JSON.stringify(chart)]));
  }
  function clearHistory() {
    undoStack = [];
    redoStack = [];
  }

  let state = defaultState();
  let savedCharts = savedMap(state.charts);
  // Storage mode: 'guest' (session-only charts), 'library' (opened
  // via a library link), or 'collab' (one shared chart).
  let appMode = 'guest';
  let library = null; // active: { code, name, keep, baseUpdatedAt, entries: Map, dead, offline }
  // Every library known on this device, by code. The active one
  // lives in state/savedCharts above; the rest are cache records
  // { code, keep, baseUpdatedAt, payload, saved, dead } holding
  // their charts as they stand, unsaved edits and baselines
  // included, so switching never loses work.
  let libraries = new Map();
  let browsedLibraryCode = null; // library shown in the switcher
  let browsedChartId = null;
  let manageLibraryCode = null; // library Edit library… acts on
  let collabSession = null; // { id, key, baseUpdatedAt }
  let storageReady = false;
  let pendingSaveAfterOpen = false;
  let saveInFlight = false;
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
      // Queue instead of silently resolving as Cancel: a queued
      // conflict prompt must never read as a choice the user made.
      return new Promise((resolve) => confirmQueue.push({ message, options, resolve }));
    }
    elements.confirmDialogMessage.textContent = message;
    elements.confirmOkButton.textContent = options.confirmLabel || 'OK';
    elements.confirmCancelButton.textContent = options.cancelLabel || 'Cancel';
    elements.confirmAltButton.hidden = !options.altLabel;
    elements.confirmAltButton.textContent = options.altLabel || '';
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
  elements.confirmAltButton.addEventListener('click', () => settleConfirm('alt'));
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

    const validSlotKey = (key, maxColumn) => {
      if (!/^\d+:\d+$/.test(key)) return false;
      const [keyRow, keyColumn] = key.split(':').map(Number);
      return keyRow < 16 && keyColumn < maxColumn;
    };
    const slots = {};
    if (candidate.slots && typeof candidate.slots === 'object') {
      Object.entries(candidate.slots).forEach(([key, slot]) => {
        if (!validSlotKey(key, 40) || !slot || typeof slot !== 'object') return;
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
            .filter(([key, value]) => validSlotKey(key, 39) && value === true))
        : {},
      flip: Boolean(candidate.flip),
      seatSize: Core.clampInteger(candidate.seatSize, 50, 200, 100),
      podiumEnabled: candidate.podiumEnabled !== false,
      podiumStand: candidate.podiumStand !== false,
      slots
    };
  }

  // Charts are stored and shared in the reference format only; the
  // library payload wraps them with stable IDs and sharing metadata.
  function chartFromParsed(parsed, id) {
    return parsed ? normalizeChart({ ...parsed, id: id || makeId('chart') }) : null;
  }
  function chartFromData(data, id) {
    return chartFromParsed(Core.parseBgrecoText(JSON.stringify(data)), id);
  }

  // The removed sample chart, identified by its full fingerprint:
  // title, notes, layout, and every fictional label must match
  // exactly, so a user chart that merely shares the title (or was
  // edited from the sample) is never purged. Copies saved before
  // the sample was removed are dropped when a library or guest
  // session loads; the purge reaches the server on the next save.
  const SAMPLE_LABELS = [
    ['Avery M.', 'Jordan P.', 'Maya R.', 'Noah S.', 'Priya K.', 'Sam T.', 'Elena V.', 'Ben H.', 'Clara D.', 'Diego F.', 'Grace L.'],
    ['Henry W.', 'Isla N.', 'Jonah B.', 'Kira A.', 'Leo C.', 'Mina J.', 'Owen Q.', 'Ruth E.', 'Silas G.', 'Tara I.', 'Uma O.'],
    ['Victor Y.', 'Wren Z.', 'Xavier U.', 'Yasmin A.', 'Zoe B.', 'Aaron C.', 'Bella D.', 'Caleb E.', 'Dana F.', 'Eli G.'],
    ['Faith H.', 'Gabe I.', 'Hannah J.', 'Ivan K.', 'Julia L.', 'Kai M.', 'Luna N.', 'Micah O.', 'Nora P.']
  ];
  function isSampleChart(chart) {
    return chart.title === '5th Grade Orchestra'
      && chart.notes === 'Sample chart with fictional names. Click chairs to hide or show them; use Edit labels to replace each row’s list.'
      && chart.straightRows === 1
      && chart.rows.length === SAMPLE_LABELS.length
      && chart.rows.every((row, index) => row.count === 12
        && JSON.stringify(row.labels) === JSON.stringify(SAMPLE_LABELS[index]));
  }

  function isPristineDefault(chart) {
    const fresh = createChart('New Band/Orchestra Chart');
    return JSON.stringify({ ...chart, id: fresh.id }) === JSON.stringify(fresh);
  }

  // Saving is explicit and per chart: edits live in memory until
  // Save is pressed, and Save/Revert act on the open chart only.
  // Other charts keep their own unsaved state in the background.
  function chartDirty(chart) {
    const saved = savedCharts.get(chart.id);
    if (!saved) return true;
    // Compare canonically: a chart restored from the device cache
    // has been through the reference format, so its JSON differs
    // from the saved baseline even when nothing was edited.
    try {
      return canonicalChart(chart) !== canonicalChart(JSON.parse(saved));
    } catch {
      return true;
    }
  }

  function isDirty() {
    return chartDirty(activeChart());
  }

  function anyDirty() {
    return state.charts.some(chartDirty);
  }

  // Dirty check for a chart in a non-active library record: its
  // payload data against its saved baseline, canonically.
  function recordChartDirty(record, item) {
    const saved = record.saved && record.saved[item.id];
    if (!saved) return true;
    const chart = chartFromData(item.data, item.id);
    if (!chart) return true;
    try {
      return canonicalChart(chart) !== canonicalChart(JSON.parse(saved));
    } catch { return true; }
  }
  function recordDirty(record) {
    if (library && record.code === library.code && appMode === 'library') return anyDirty();
    return (record.payload.charts || []).some((item) => recordChartDirty(record, item));
  }
  function anyLibraryDirty() {
    syncActiveRecord();
    return [...libraries.values()].some(recordDirty);
  }

  function updateSaveUi() {
    const dirty = isDirty();
    const otherDirty = state.charts.some((chart) => chart.id !== state.activeChartId && chartDirty(chart));
    elements.saveButton.disabled = !dirty;
    elements.discardButton.disabled = !dirty;
    // Guest slot stays invisible until the first edit, then the
    // red line alone appears. Library/collaborator status covers
    // this chart only; unsaved work anywhere marks the library
    // name button with a red dot.
    const guest = appMode === 'guest';
    elements.saveStatus.textContent = !guest && dirty ? 'Unsaved changes' : '';
    elements.saveStatus.classList.toggle('unsaved', !guest && dirty);
    elements.libraryUnsavedNote.hidden = !(appMode === 'library' && anyLibraryDirty());
    elements.guestCardNote.textContent = guest && dirty
      ? 'Export or sync to keep your unsaved changes.' : '';
    elements.guestCardNote.classList.toggle('unsaved', guest && dirty);
    if (storageReady && appMode === 'guest') persistGuestSession();
    if (storageReady && appMode === 'collab') persistCollabSession();
    if (storageReady && appMode === 'library') writeLibraryCache();
  }

  async function saveChanges() {
    if (saveInFlight || !isDirty()) return;
    saveInFlight = true;
    try {
      await saveChangesOnce();
    } finally {
      saveInFlight = false;
    }
  }

  async function saveChangesOnce() {
    if (appMode === 'guest') {
      openDialog(elements.guestSaveDialog);
      return;
    }
    if (appMode === 'collab') {
      if (!(await confirmAction('Save changes? Everyone with the collaboration link will see them.',
        { confirmLabel: 'Save' }))) return;
      await saveCollabChart();
      return;
    }
    if (library.dead) {
      showToast('This library link no longer works. Open your new library to save.');
      openLoadLibraryDialog();
      return;
    }
    const title = activeChart().title || 'Untitled chart';
    if (!(await confirmAction(`Save changes to “${title}” in your library?`,
      { confirmLabel: 'Save' }))) return;
    await saveLibraryChart();
  }
  elements.saveButton.addEventListener('click', saveChanges);
  elements.discardButton.addEventListener('click', async () => {
    if (!isDirty()) return;
    const chart = activeChart();
    const saved = savedCharts.get(chart.id);
    const message = saved
      ? `Revert unsaved changes to “${chart.title}” and go back to the last saved version?`
      : `Revert “${chart.title}”? It has never been saved, so this removes it.`;
    if (!(await confirmAction(message, { confirmLabel: 'Revert' }))) return;
    if (saved) {
      state.charts = state.charts.map((item) => item.id === chart.id ? JSON.parse(saved) : item);
    } else {
      state.charts = state.charts.filter((item) => item.id !== chart.id);
      if (!state.charts.length) {
        // The fresh default replacing the last chart starts clean:
        // without a baseline it would read as unsaved forever,
        // and reverting it would just mint another dirty default.
        const fresh = createChart('New Band/Orchestra Chart');
        state.charts.push(fresh);
        savedCharts.set(fresh.id, JSON.stringify(fresh));
      }
      state.activeChartId = state.charts[0].id;
    }
    clearHistory();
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

  // Canonical form for change detection: a slot holding only
  // defaults (created by painting a chair its current color, say)
  // is not a change, and neither is a false shared-stand entry.
  function canonicalChart(chart) {
    const copy = clone(chart);
    Object.entries(copy.slots || {}).forEach(([key, slot]) => {
      if (JSON.stringify(slot) === JSON.stringify(Core.DEFAULT_SLOT)) {
        delete copy.slots[key];
      }
    });
    Object.entries(copy.sharedStands || {}).forEach(([key, enabled]) => {
      if (!enabled) delete copy.sharedStands[key];
    });
    // Reference-format round-trips normalize empty label lists
    // and row label sizes; those are not edits.
    (copy.rows || []).forEach((row) => {
      if (!row.labels || !row.labels.length) row.labels = [];
      if (!row.labels.length) row.labelSize = 15;
    });
    return JSON.stringify(copy);
  }

  function canonicalState(value) {
    const copy = clone(value);
    copy.charts = copy.charts.map((chart) => JSON.parse(canonicalChart(chart)));
    return JSON.stringify(copy);
  }

  // Returns false when the mutator changed nothing: no undo entry
  // is pushed and redo survives. The success message is then
  // replaced by noOpMessage, if one was given.
  function commit(mutator, message, noOpMessage) {
    const before = clone(state);
    mutator(activeChart());
    if (canonicalState(before) === canonicalState(state)) {
      state = before;
      updateSaveUi();
      render();
      if (noOpMessage) showToast(noOpMessage);
      return false;
    }
    pushHistory(undoStack, before, state.activeChartId);
    redoStack = [];
    render();
    if (message) showToast(message);
    return true;
  }

  function replaceState(nextState, message) {
    pushHistory(undoStack, clone(state), nextState.activeChartId);
    redoStack = [];
    state = nextState;
    resetMode();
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

  // Rendering rebuilds the chair/stand/podium elements, which
  // would drop keyboard focus to <body> after every toggle.
  // Each focusable chart element carries a stable data-focus-id;
  // render() hands focus back to the same element afterwards.
  function focusedChartElementId() {
    const active = document.activeElement;
    return active && active.dataset ? active.dataset.focusId || null : null;
  }
  function restoreChartFocus(focusId) {
    if (!focusId) return;
    const next = elements.chartSvg.querySelector(
      `[data-focus-id="${focusId}"]`);
    if (next) next.focus({ preventScroll: true });
  }

  function updateDocumentTitle(chart) {
    document.title = appMode === 'library' && library
      ? `${chart.title || 'Untitled chart'} · ${library.name}`
      : `${chart.title || 'Untitled chart'} · Band/Orchestra Seating Chart`;
  }

  function render() {
    const focusId = focusedChartElementId();
    updateSaveUi();
    elements.paintOutline.checked = activeChart().colorChairs;
    elements.paintLabel.checked = activeChart().colorLabels;
    const chart = activeChart();
    elements.mainMode.hidden = mode === 'labels' || mode === 'colors';
    elements.labelMode.hidden = mode !== 'labels';
    elements.colorMode.hidden = mode !== 'colors';
    if (mode === 'url' && !elements.urlDialog.open) elements.urlDialog.showModal();
    if (mode !== 'url' && elements.urlDialog.open) elements.urlDialog.close();
    renderMainControls(chart);
    renderHeader(chart);
    renderChart(chart);
    elements.undoButton.disabled = !undoStack.length
      || undoStack[undoStack.length - 1].chartId !== chart.id;
    elements.redoButton.disabled = !redoStack.length
      || redoStack[redoStack.length - 1].chartId !== chart.id;
    updateDocumentTitle(chart);
    renderAppChrome();
    restoreChartFocus(focusId);
  }

  // Top-strip cards and the state banner follow the storage mode.
  // Guests hold one chart; the sync card is where everything that
  // touches the server lives.
  function renderAppChrome() {
    const dead = appMode === 'library' && library && library.dead;
    elements.chartLibraryButton.hidden = appMode !== 'library';
    elements.makeCopyButton.hidden = appMode !== 'collab';
    // Collaborators fork with Make your own copy… instead of
    // sharing a snapshot of someone else's chart.
    elements.shareSnapshotButton.hidden = appMode === 'collab';
    elements.importCard.hidden = appMode === 'collab';
    elements.controlsSlot.classList.toggle('guest-slot', appMode === 'guest');
    elements.topStrip.classList.toggle('collab-strip', appMode === 'collab');
    // Guests preserve work via Export or Sync directly; a Save
    // button would only open a menu of those same options.
    // Ctrl/Cmd+S still opens that dialog as a keyboard courtesy.
    // Revert is hidden too: a guest chart was never saved, so
    // reverting just discards it — Reset chart… is the single
    // start-over, and Undo covers the rest.
    elements.saveButton.hidden = appMode === 'guest';
    elements.discardButton.hidden = appMode === 'guest';
    elements.syncCard.hidden = appMode === 'collab';
    elements.loadLibraryButton.hidden = appMode !== 'guest';
    elements.saveLibraryButton.hidden = appMode !== 'guest';
    if (appMode === 'library' && library) {
      elements.libraryNameLabel.textContent = library.name;
      // The red dot means unsaved work in any library, not
      // necessarily this one; say so.
      const libraryLabel = `${library.name} ▾${anyLibraryDirty() ? ', unsaved changes in a library' : ''}`;
      elements.chartLibraryButton.setAttribute('aria-label', libraryLabel);
      elements.chartLibraryButton.title = anyLibraryDirty()
        ? 'Unsaved changes in a library' : '';
    }
    elements.getCollabLinkButton.disabled = appMode !== 'library' || dead;
    const shared = appMode === 'library' && !dead
      && library.entries.get(state.activeChartId)?.collab;
    elements.getCollabLinkLabel.textContent = shared
      ? 'Shared collaboration link…' : 'Share collaboration link…';
    elements.getCollabLinkButton.classList.toggle('shared-active', Boolean(shared));
    if (shared) {
      elements.getCollabLinkButton.setAttribute('aria-label',
        'Shared collaboration link… Everyone with the link can edit.');
    } else {
      elements.getCollabLinkButton.removeAttribute('aria-label');
    }

    const banner = elements.appBanner;
    banner.replaceChildren();
    const addButton = (label, action) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.addEventListener('click', action);
      banner.append(button);
    };
    if (appMode === 'collab' && collabSession && collabSession.ownerChartId) {
      banner.append(document.createTextNode(
        'This is your chart, opened through its collaboration link. Saved changes are visible to everyone with the link. '));
      addButton('Open in my library…', () => openOwnLibrary());
      banner.hidden = false;
    } else if (appMode === 'collab') {
      banner.textContent = 'You’re editing someone else’s chart through a collaboration link. It lives in the owner’s library, not yours. Your saved changes are visible to everyone with the link.';
      banner.hidden = false;
    } else if (dead) {
      banner.append(document.createTextNode(
        'This library link no longer works — it may have been replaced. '));
      addButton('Open library…', () => openLoadLibraryDialog());
      banner.append(document.createTextNode(' with your new link; your charts here will merge into it.'));
      banner.hidden = false;
    } else if (appMode === 'library' && library && library.changedElsewhere) {
      banner.append(document.createTextNode(
        'There’s a newer online version of your library. '));
      addButton('Use online version…', () => reloadLibraryFromServer());
      banner.append(document.createTextNode(' or '));
      // Save only saves the open chart (and is disabled when
      // it is clean), so overwriting needs its own action.
      addButton('Overwrite online version…', () => overwriteOnlineVersion());
      banner.append(document.createTextNode('.'));
      banner.hidden = false;
    } else if (appMode === 'library' && library && library.offline) {
      banner.textContent = 'Couldn’t reach the server — showing the copy from this browser. Saves will retry.';
      banner.hidden = false;
    } else {
      banner.hidden = true;
    }
  }


  // ---- Library switcher (two panels) ----
  // Browsing is not switching: the left list chooses which
  // library's charts the right panel shows; opening a chart
  // (double-click / Enter, or a click in the active library)
  // is what switches. Unsaved work is preserved per library
  // in its cache record either way.
  function browsedRecord() {
    syncActiveRecord();
    return libraries.get(browsedLibraryCode)
      || (library && libraries.get(library.code)) || null;
  }
  function browsedCharts(record) {
    if (!record) return [];
    if (appMode === 'library' && library && record.code === library.code) {
      return state.charts.map((chart) => ({
        chart,
        collab: library.entries.get(chart.id)?.collab || null,
        dirty: chartDirty(chart)
      }));
    }
    return (record.payload.charts || []).map((item) => ({
      chart: chartFromData(item.data, item.id),
      collab: item.collab || null,
      dirty: recordChartDirty(record, item)
    })).filter((entry) => entry.chart);
  }
  function renderLibraryPanel() {
    if (appMode !== 'library' || !library) return;
    syncActiveRecord();
    if (!libraries.has(browsedLibraryCode)) browsedLibraryCode = library.code;
    const record = browsedRecord();
    const charts = browsedCharts(record);
    if (!charts.some((entry) => entry.chart.id === browsedChartId)) {
      browsedChartId = record.code === library.code
        ? state.activeChartId
        : (record.payload.activeChartId && charts.some((e) => e.chart.id === record.payload.activeChartId)
          ? record.payload.activeChartId : (charts[0] && charts[0].chart.id));
    }
    elements.libraryList.replaceChildren(...[...libraries.values()].map((item) => {
      const row = document.createElement('div');
      const isActive = item.code === library.code;
      row.className = `chart-file library-file${item.code === browsedLibraryCode ? ' selected' : ''}`;
      row.dataset.libraryCode = item.code;
      row.tabIndex = 0;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(item.code === browsedLibraryCode));
      if (isActive) row.setAttribute('aria-current', 'true');
      const text = document.createElement('span');
      text.className = 'chart-file-text';
      const name = document.createElement('span');
      name.className = 'chart-file-name';
      name.textContent = item.payload.name || 'My charts';
      if (recordDirty(item)) {
        const dot = document.createElement('span');
        dot.className = 'unsaved';
        dot.textContent = ' •';
        name.append(dot);
      }
      const meta = document.createElement('span');
      meta.className = 'chart-file-meta library-file-meta';
      const count = (item.payload.charts || []).length;
      const metaPrefix = document.createElement('span');
      metaPrefix.textContent =
        `${count} chart${count === 1 ? '' : 's'}${isActive ? ' · current' : ''} ·`;
      meta.append(metaPrefix);
      const remember = document.createElement('input');
      remember.type = 'checkbox';
      remember.className = 'library-remember-checkbox';
      remember.checked = Boolean(item.keep);
      remember.setAttribute('aria-label',
        `remember in browser: ${item.payload.name || 'My charts'}`);
      remember.addEventListener('click', (event) => event.stopPropagation());
      remember.addEventListener('change', () => {
        item.keep = remember.checked;
        if (library && item.code === library.code) library.keep = remember.checked;
        writeLibraryCache();
        renderLibraryPanel();
        const box = elements.libraryList
          .querySelector(`[data-library-code="${item.code}"] .library-remember-checkbox`);
        if (box) box.focus();
        showToast(remember.checked
          ? `“${item.payload.name || 'My charts'}” will be remembered in this browser.`
          : `“${item.payload.name || 'My charts'}” will not be remembered in this browser.`);
      });
      const metaState = document.createElement('span');
      metaState.textContent = 'remember in browser'
        + (item.dead ? ' · link no longer works' : '');
      meta.append(remember, metaState);
      text.append(name, meta);
      const actions = document.createElement('span');
      actions.className = 'library-row-actions';
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.textContent = '✎ Edit…';
      edit.setAttribute('aria-label', `Edit library ${item.payload.name || 'My charts'}`);
      edit.addEventListener('click', (event) => {
        event.stopPropagation();
        openManageLibraryDialog(item.code);
      });
      actions.append(edit);
      row.append(text, actions);
      row.setAttribute('aria-label',
        `${item.payload.name || 'My charts'}${isActive ? ', current library' : ''}${recordDirty(item) ? ', unsaved changes' : ''}${item.keep ? ', remember in browser' : ', do not remember in browser'}`);
      row.addEventListener('click', () => {
        browsedLibraryCode = item.code;
        browsedChartId = null;
        renderLibraryPanel();
        const selected = elements.libraryList.querySelector('.library-file.selected');
        if (selected) selected.focus();
      });
      return row;
    }));
    elements.browsedLibraryName.textContent = record.payload.name || 'My charts';
    elements.chartLibraryCount.textContent =
      `${charts.length} chart${charts.length === 1 ? '' : 's'}`;
    elements.browsedLibraryNote.hidden = record.code === library.code;
    elements.chartLibrary.replaceChildren(...charts.map(({ chart, collab, dirty }) => {
      const row = document.createElement('button');
      row.type = 'button';
      // Nothing is shown selected in a browsed non-current
      // library; browsedChartId still names the Duplicate/
      // Delete target and the row Enter would open.
      const showSelected = record.code === library.code
        && chart.id === browsedChartId;
      row.className = `chart-file${showSelected ? ' selected' : ''}`;
      row.dataset.chartId = chart.id;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(showSelected));
      row.title = chart.title || 'Untitled chart';
      const icon = document.createElement('span');
      icon.className = 'chart-file-icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = '𝄞';
      const text = document.createElement('span');
      text.className = 'chart-file-text';
      const name = document.createElement('span');
      name.className = 'chart-file-name';
      name.textContent = `${chart.title || 'Untitled chart'}${dirty ? ' •' : ''}`;
      const meta = document.createElement('span');
      meta.className = 'chart-file-meta';
      meta.textContent = `${chart.rows.length} rows · ${Core.visibleChairCount(chart)} chairs`;
      text.append(name, meta);
      row.append(icon, text);
      if (collab) {
        const box = document.createElement('span');
        box.className = 'shared-live-box';
        const people = elements.getCollabLinkButton
          .querySelector('.people-icon').cloneNode(true);
        box.append(people, document.createTextNode('shared live'));
        row.append(box);
      }
      row.setAttribute('aria-label',
        `${chart.title || 'Untitled chart'}${dirty ? ', unsaved' : ''}${collab ? ', shared live' : ''}`);
      row.addEventListener('click', () => {
        browsedChartId = chart.id;
        if (record.code === library.code) selectChart(chart.id);
        else renderLibraryPanel();
        const target = elements.chartLibrary
          .querySelector(`[data-chart-id="${chart.id}"]`);
        if (target) target.focus();
      });
      row.addEventListener('dblclick', () => openBrowsedChart(chart.id));
      return row;
    }));
  }
  function openBrowsedChart(chartId) {
    const record = browsedRecord();
    if (!record) return;
    if (record.code === library.code) {
      selectChart(chartId);
    } else {
      switchLibrary(record.code, chartId);
    }
    closeLibraryDialog();
  }
  // Anchor the switcher under the library-name button, right
  // edges aligned, clamped to the viewport; flip above the
  // button when there is not room below.
  function positionLibraryDialog() {
    const dialog = elements.libraryDialog;
    if (!dialog.open) return;
    const button = elements.chartLibraryButton.getBoundingClientRect();
    const width = Math.min(780, window.innerWidth - 16);
    dialog.style.width = `${width}px`;
    dialog.style.maxHeight = `${window.innerHeight - 16}px`;
    const height = dialog.offsetHeight;
    let left = Math.min(button.right - width, window.innerWidth - width - 8);
    left = Math.max(8, left);
    let top = button.bottom + 4;
    if (top + height > window.innerHeight - 8 && button.top - height - 4 >= 8) {
      top = button.top - height - 4;
    }
    top = Math.max(8, Math.min(top, window.innerHeight - height - 8));
    dialog.style.left = `${left}px`;
    dialog.style.top = `${top}px`;
  }
  window.addEventListener('resize', positionLibraryDialog);

  function renderMainControls(chart) {
    renderLibraryPanel();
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

  function boundsViewBox(points, paddingX, paddingY, minWidth, minHeight) {
    const minX = Math.min(...points.map((point) => point.x)) - paddingX;
    const maxX = Math.max(...points.map((point) => point.x)) + paddingX;
    const minY = Math.min(...points.map((point) => point.y)) - paddingY;
    const maxY = Math.max(...points.map((point) => point.y)) + paddingY;
    const width = Math.max(minWidth, maxX - minX + 40);
    const height = Math.max(minHeight, maxY - minY + 40);
    return { minX, maxX, minY, maxY, width, height };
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

    const points = xs.map((x, index) => ({ x, y: ys[index] }));
    points.push(
      { x: layout.podium.x - 60, y: layout.podium.y - 40 },
      { x: layout.podium.x + 60, y: layout.podium.y + 40 }
    );
    let { minX, maxX, minY, maxY } = boundsViewBox(points, paddingX, paddingY, 0, 0);
    if (!seats.length) {
      minX = 150;
      maxX = 1050;
      minY = 150;
      maxY = 720;
    }

    // Neither dimension is capped at the nominal viewBox size:
    // with many rows (or very dense arc rows) the chart extends
    // past it, and capping would clip the back rows and arc ends
    // instead of shrinking the whole chart to fit. Print already
    // works this way. Chair geometry is unchanged, so a very
    // wide straight row still overlaps at its fixed endpoints.
    const width = Math.max(900, maxX - minX + 40);
    const height = Math.max(420, maxY - minY + 40);
    const centerX = (minX + maxX) / 2;
    const centerY = (minY + maxY) / 2;
    const x = width <= Core.VIEWBOX.width
      ? Math.min(Core.VIEWBOX.width - width, Math.max(0, centerX - width / 2))
      : centerX - width / 2;
    const y = height <= Core.VIEWBOX.height
      ? Math.min(Core.VIEWBOX.height - height, Math.max(0, centerY - height / 2))
      : centerY - height / 2;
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
    const { minX, maxX, minY, maxY, width, height } =
      boundsViewBox(points, paddingX, paddingY, 640, 320);
    return {
      x: (minX + maxX) / 2 - width / 2,
      y: (minY + maxY) / 2 - height / 2,
      width,
      height
    };
  }

  function renderChart(chart) {
    const focusId = focusedChartElementId();
    const layout = Core.geometry(chart.rows, chart.straightRows, chart.flip);
    const assignments = Core.assignLabelsAndNumbers(chart);
    const viewBox = printMode
      ? computePrintViewBox(chart, layout, assignments)
      : computeViewBox(chart, layout, assignments);
    elements.chartSvg.setAttribute(
      'viewBox',
      `${viewBox.x.toFixed(1)} ${viewBox.y.toFixed(1)} ${viewBox.width.toFixed(1)} ${viewBox.height.toFixed(1)}`
    );
    // The negative margins that tuck the chart under its title
    // assume the usual empty padding at the top; an oversized
    // viewBox scales that padding down until the back row would
    // overlap the title, so oversized charts sit below it.
    elements.chartSvg.classList.toggle('oversized-chart',
      viewBox.width > Core.VIEWBOX.width || viewBox.height > Core.VIEWBOX.height);
    renderRowLines(chart, layout);
    renderStands(chart, layout, viewBox);
    renderChairs(chart, layout, assignments);
    renderPodium(chart, layout);
    restoreChartFocus(focusId);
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
      focusId: `stand:${target.kind}:${target.key}`,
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
      focusId: 'stand:podium',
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

  function createStandTarget({ focusId, x, y, rotation = 0, enabled, shared = false, label, onToggle }) {
    const group = svgElement('g', {
      class: `stand-target${shared ? ' shared' : ''}${enabled ? '' : ' off'}`,
      'data-focus-id': focusId,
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
          'data-focus-id': `chair:${seat.key}`,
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
      'data-focus-id': 'podium',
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
    if (row.labels.length && !(await confirmAction(`Remove row ${rowIndex + 1} and its ${row.labels.length} labels?`, { confirmLabel: 'Remove row' }))) return;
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
    render();
    if (appMode === 'library' && library.entries.get(chartId)?.collab) {
      refreshSharedChart(chartId).catch(() => {});
    }
  }

  // Arrow keys move within each panel; Enter opens the chart
  // (switching libraries if needed). Tab reaches the row
  // actions, which reveal on focus as they do on hover.
  function panelArrowKeys(list, rowsSelector, onMove) {
    list.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      const rows = [...list.querySelectorAll(rowsSelector)];
      const current = rows.indexOf(document.activeElement);
      if (current === -1) return;
      event.preventDefault();
      const next = rows[Math.min(rows.length - 1, Math.max(0,
        current + (event.key === 'ArrowDown' ? 1 : -1)))];
      if (next) onMove(next);
    });
  }
  panelArrowKeys(elements.libraryList, '.library-file', (row) => {
    browsedLibraryCode = row.dataset.libraryCode;
    browsedChartId = null;
    renderLibraryPanel();
    const selected = elements.libraryList.querySelector('.library-file.selected');
    if (selected) selected.focus();
  });
  panelArrowKeys(elements.chartLibrary, '.chart-file', (row) => {
    browsedChartId = row.dataset.chartId;
    const record = browsedRecord();
    if (record && record.code === library.code) selectChart(row.dataset.chartId);
    else renderLibraryPanel();
    const target = elements.chartLibrary
      .querySelector(`[data-chart-id="${row.dataset.chartId}"]`);
    if (target) target.focus();
  });
  elements.chartLibrary.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    const row = document.activeElement;
    if (row && row.dataset && row.dataset.chartId) {
      event.preventDefault();
      openBrowsedChart(row.dataset.chartId);
    }
  });
  elements.libraryList.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    const row = document.activeElement;
    if (row && row.dataset && row.dataset.libraryCode) {
      event.preventDefault();
      const record = libraries.get(row.dataset.libraryCode);
      if (record) openBrowsedChart(record.payload.activeChartId
        || (record.payload.charts[0] && record.payload.charts[0].id));
    }
  });

  function closeLibraryDialog() {
    closeDialog(elements.libraryDialog);
  }

  elements.chartLibraryButton.addEventListener('click', () => {
    browsedLibraryCode = library ? library.code : null;
    browsedChartId = state.activeChartId;
    render();
    openDialog(elements.libraryDialog);
    positionLibraryDialog();
    const selected = elements.chartLibrary.querySelector('.chart-file.selected');
    if (selected) selected.focus();
  });
  wireDialogClose(elements.libraryDialog, elements.libraryCloseButton, closeLibraryDialog);
  elements.openAnotherLibraryButton.addEventListener('click', () => {
    closeLibraryDialog();
    openLoadLibraryDialog();
  });
  elements.createAnotherLibraryButton.addEventListener('click', () => {
    closeLibraryDialog();
    openSaveLibraryDialog();
  });

  // New/Duplicate/Delete act on the browsed library. In a
  // non-active library they edit its record (unsaved, like any
  // new chart) without switching; New opens the chart it made.
  function addChartToBrowsed(chart, message) {
    const record = browsedRecord();
    if (!record) return;
    if (record.code === library.code) {
      replaceState({ ...state, activeChartId: chart.id, charts: [...state.charts, chart] }, message);
    } else {
      record.payload.charts.push({
        id: chart.id, data: Core.chartToBgrecoData(chart),
        collab: null, collabUpdatedAt: null
      });
      writeLibraryCache();
      render();
      if (message) showToast(message);
    }
    browsedChartId = chart.id;
    renderLibraryPanel();
  }
  elements.newChartButton.addEventListener('click', () => {
    const record = browsedRecord();
    if (!record) return;
    const titles = browsedCharts(record).map((entry) => entry.chart.title);
    let suffix = titles.length + 1;
    while (titles.includes(`New Band/Orchestra Chart ${suffix}`)) suffix += 1;
    const chart = createChart(`New Band/Orchestra Chart ${suffix}`);
    addChartToBrowsed(chart, 'New chart created.');
    openBrowsedChart(chart.id);
    elements.chartTitle.focus();
    elements.chartTitle.select();
  });

  elements.duplicateChartButton.addEventListener('click', () => {
    const record = browsedRecord();
    const source = browsedCharts(record).find((entry) => entry.chart.id === browsedChartId);
    if (!source) return;
    const chart = clone(source.chart);
    chart.id = makeId('chart');
    chart.title = `${chart.title || 'Untitled chart'} copy`;
    addChartToBrowsed(chart, 'Chart duplicated.');
  });

  // PUT a non-active record's saved charts (deleting one chart
  // from a browsed library persists immediately, as in the
  // active library). Returns false if the user declines to
  // overwrite a newer online version.
  async function putRecordLibrary(record, excludeChartId) {
    const charts = [];
    for (const item of record.payload.charts || []) {
      if (item.id === excludeChartId) continue;
      const saved = record.saved && record.saved[item.id];
      if (!saved) continue;
      charts.push({
        id: item.id,
        data: Core.chartToBgrecoData(JSON.parse(saved)),
        collab: item.collab || null,
        collabUpdatedAt: item.collabUpdatedAt || null
      });
    }
    const payloadObject = {
      name: record.payload.name,
      activeChartId: charts.some((c) => c.id === record.payload.activeChartId)
        ? record.payload.activeChartId : (charts[0] && charts[0].id) || null,
      charts
    };
    const put = async (force) => {
      const { id, payload } = await encryptLibraryPayload(record.code, payloadObject);
      await storeRequest('library', id, 'PUT', {
        payload, baseUpdatedAt: record.baseUpdatedAt, force
      });
      return payload;
    };
    let payload;
    try {
      payload = await put(false);
    } catch (error) {
      if (error.status === 404 || error.status === 410) {
        record.dead = true;
        writeLibraryCache();
        return false;
      }
      if (error.status !== 409) throw error;
      if (!(await confirmAction(
        'There’s a newer online version of that library. Save anyway and overwrite it?',
        { confirmLabel: 'Save anyway' }
      ))) return false;
      const latest = await fetchLibrary(record.code);
      adoptServerMetadata(payloadObject, latest.payload, null);
      record.payload.name = payloadObject.name;
      for (const item of payloadObject.charts) {
        const recordItem = (record.payload.charts || []).find((c) => c.id === item.id);
        if (recordItem) {
          recordItem.collab = item.collab;
          recordItem.collabUpdatedAt = item.collabUpdatedAt;
        }
      }
      payload = await put(true);
    }
    record.baseUpdatedAt = payload.updatedAt;
    return true;
  }

  // The collaboration link a chart has on the server now, which
  // a stale tab may not know about (created or replaced
  // elsewhere). Falls back to the locally known link.
  async function latestCollabFor(code, chartId, fallback) {
    try {
      const latest = await fetchLibrary(code);
      const item = (latest.payload.charts || []).find((c) => c.id === chartId);
      return (item && item.collab) || fallback || null;
    } catch {
      return fallback || null;
    }
  }

  elements.deleteChartButton.addEventListener('click', async () => {
    const record = browsedRecord();
    if (!record) return;
    const source = browsedCharts(record).find((entry) => entry.chart.id === browsedChartId);
    if (!source) return;
    const chart = source.chart;
    const isActiveLibrary = record.code === library.code;
    const collab = record.dead ? source.collab
      : await latestCollabFor(record.code, chart.id, source.collab);
    const sharedNote = collab
      ? ' This breaks its collaboration link for everyone.' : '';
    const undoNote = isActiveLibrary ? ' This can be undone during this session.' : '';
    if (!(await confirmAction(`Delete “${chart.title}”?${sharedNote}${undoNote}`,
      { confirmLabel: 'Delete' }))) return;

    if (record.code !== library.code) {
      const wasSaved = Boolean(record.saved && record.saved[chart.id]);
      if (wasSaved || collab) {
        if (record.dead) {
          showToast('That library link no longer works. Open your new library first.');
          return;
        }
        try {
          if (!(await putRecordLibrary(record, chart.id))) {
            if (record.dead) showToast('That library link no longer works. Open your new library first.');
            return;
          }
        } catch (error) {
          console.warn('Delete chart in browsed library failed:', error);
          showToast(serverErrorMessage(error,
            'Could not delete on the server. Check your connection; the chart is unchanged.'));
          return;
        }
        if (collab) {
          await deleteCollabObject(collab).catch((error) => {
            console.warn('Could not stop sharing deleted chart.', error);
            showToast('Chart deleted, but its collaboration link may still work.');
          });
        }
      }
      record.payload.charts = record.payload.charts.filter((item) => item.id !== chart.id);
      if (record.saved) delete record.saved[chart.id];
      if (!record.payload.charts.length) {
        const fresh = createChart('New Band/Orchestra Chart');
        record.payload.charts.push({
          id: fresh.id, data: Core.chartToBgrecoData(fresh),
          collab: null, collabUpdatedAt: null
        });
        record.saved = record.saved || {};
        record.saved[fresh.id] = JSON.stringify(fresh);
      }
      if (!record.payload.charts.some((item) => item.id === record.payload.activeChartId)) {
        record.payload.activeChartId = record.payload.charts[0].id;
      }
      browsedChartId = record.payload.activeChartId;
      writeLibraryCache();
      render();
      showToast('Chart deleted.');
      return;
    }

    const entry = library.entries.get(chart.id);
    if (savedCharts.has(chart.id) || collab) {
      // Deletion persists to the server immediately; if that fails,
      // keep the chart rather than diverge from the library.
      if (library.dead) {
        showToast('This library link no longer works. Open your new library first.');
        return;
      }
      let saved;
      try {
        saved = await putLibrary({ excludeChartId: chart.id });
      } catch (error) {
        console.warn('Delete chart failed:', error);
        showToast(serverErrorMessage(error,
          'Could not delete on the server. Check your connection; the chart is unchanged.'));
        return;
      }
      if (!saved) {
        if (!library.dead) {
          showToast('Could not delete on the server. Check your connection; the chart is unchanged.');
        }
        return;
      }
      if (collab) {
        try {
          await deleteCollabObject(collab);
        } catch (error) {
          console.warn('Could not stop sharing deleted chart.', error);
          showToast('Chart deleted, but its collaboration link may still work. Use Stop sharing from another copy if needed.');
        }
      }
      library.entries.delete(chart.id);
    }

    const deletedIndex = state.charts.findIndex((item) => item.id === chart.id);
    const charts = state.charts.filter((item) => item.id !== chart.id);
    // Deleting the last chart leaves a fresh default chart in its
    // place, starting clean like the revert path above.
    if (!charts.length) {
      const fresh = createChart('New Band/Orchestra Chart');
      charts.push(fresh);
      savedCharts.set(fresh.id, JSON.stringify(fresh));
    }
    const nextChart = chart.id === state.activeChartId
      ? charts[Math.min(deletedIndex, charts.length - 1)]
      : charts.find((item) => item.id === state.activeChartId) || charts[0];
    savedCharts.delete(chart.id);
    browsedChartId = nextChart.id;
    replaceState({ ...state, activeChartId: nextChart.id, charts }, 'Chart deleted.');
    writeLibraryCache();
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
    updateDocumentTitle(chart);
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
    if (!(await confirmAction('Reset every chair outline, label, and fill color? Hidden chairs and stands will stay as they are.', { confirmLabel: 'Reset colors' }))) return;
    commit((chart) => {
      Object.values(chart.slots).forEach((slot) => {
        slot.color = Core.DEFAULT_SLOT.color;
        slot.fillColor = Core.DEFAULT_SLOT.fillColor;
      });
    }, 'Chair colors reset.', 'Nothing to reset — colors are already the defaults.');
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

  function isTypingTarget(target) {
    return target instanceof HTMLInputElement
      || target instanceof HTMLTextAreaElement
      || target instanceof HTMLSelectElement;
  }

  function printChart() {
    if (mode === 'labels') {
      showToast('Finish or cancel label editing before printing.');
      return;
    }
    window.print();
  }
  elements.printButton.addEventListener('click', printChart);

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

  // Library mode adds the loaded chart; a guest session holds one
  // chart, so loading replaces it. replaceState pushes history, so
  // Undo rescues the replaced chart during this session.
  async function addImportedBgrecoChart(bgrecoChart) {
    // The chart behind a startup share link has resolved; the
    // confirmation belongs over the real destination, not the
    // loading state.
    elements.startupLoading.hidden = true;
    const chart = normalizeChart({ ...bgrecoChart, id: makeId('chart') });
    if (appMode === 'guest') {
      const current = activeChart();
      const warning = isDirty()
        ? `Load “${bgrecoChart.title}”? It will replace “${current.title || 'Untitled chart'}”, which has unsaved changes. Undo can bring it back during this session.`
        : `Load “${bgrecoChart.title}”? It will replace “${current.title || 'Untitled chart'}” in this guest session.`;
      if (!(await confirmAction(warning, { confirmLabel: 'Load' }))) return false;
      replaceState({ activeChartId: chart.id, charts: [chart] }, 'Chart loaded.');
      return true;
    }
    const destination = library && library.name ? ` in “${library.name}”` : ' in your library';
    if (!(await confirmAction(`Load “${bgrecoChart.title}” as a new chart${destination}?`, { confirmLabel: 'Load' }))) return false;
    replaceState(
      { ...state, activeChartId: chart.id, charts: [...state.charts, chart] },
      'Chart added to your library.'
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
    return chartFromParsed(Core.parseBgrecoText(text));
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

  function activeCollabEntry() {
    if (appMode !== 'library') return null;
    return library.entries.get(state.activeChartId)?.collab || null;
  }
  function collabLink(collab) {
    return `${pageUrl()}#c=${collab.id}.${collab.key}`;
  }

  // Snapshot: the link is in the dialog as soon as it opens; there
  // is no Generate step and nothing is saved online. With a saved
  // baseline (library/collaboration), unsaved changes prompt
  // save-first, as collaboration links do; a guest chart has no
  // saved version, so the snapshot carries the chart as it stands.
  async function openSnapshotDialog() {
    const chart = activeChart();
    let source = chart;
    if (appMode !== 'guest' && chartDirty(chart) && savedCharts.has(chart.id)) {
      const saveFirst = await confirmAction(
        'This chart has unsaved changes. The snapshot will show the latest saved version. Save first?',
        { confirmLabel: 'Save first', cancelLabel: 'Share anyway' }
      );
      if (saveFirst) {
        await saveChanges();
        if (chartDirty(chart)) return;
      } else {
        source = JSON.parse(savedCharts.get(chart.id));
      }
    }
    elements.snapshotNote.textContent = '';
    elements.snapshotInput.value = '';
    openDialog(elements.snapshotDialog);
    try {
      elements.snapshotInput.value =
        `${pageUrl()}#chart=${await encodeShareChart(source)}`;
      elements.snapshotInput.focus();
      elements.snapshotInput.select();
    } catch (error) {
      console.warn('Snapshot link failed:', error);
      elements.snapshotNote.textContent = 'Could not create a snapshot link in this browser.';
    }
  }
  elements.shareSnapshotButton.addEventListener('click', openSnapshotDialog);
  wireDialogClose(elements.snapshotDialog, elements.snapshotCloseButton);
  elements.snapshotCopy.addEventListener('click', () => copyLink(elements.snapshotInput, 'Link copied.'));

  // Collaboration: nothing is created on the server until Generate.
  // An already-shared chart shows its link and Stop sharing instead.
  function showCollabLink(link) {
    elements.collabInput.value = link || '';
    elements.collabRow.hidden = !link;
    elements.collabGenerate.hidden = Boolean(link);
    if (!link) elements.collabGenerate.disabled = false;
    elements.collabStopButton.hidden = !activeCollabEntry();
  }
  function openCollabDialog() {
    elements.collabGenerate.disabled = false;
    elements.collabNote.textContent = '';
    const existing = activeCollabEntry();
    showCollabLink(existing ? collabLink(existing) : '');
    openDialog(elements.collabDialog);
  }
  elements.getCollabLinkButton.addEventListener('click', openCollabDialog);
  elements.collabGenerate.addEventListener('click', async () => {
    elements.collabGenerate.disabled = true;
    elements.collabNote.textContent = 'Creating collaboration link…';
    try {
      const link = await createCollabLink();
      elements.collabNote.textContent = '';
      if (!link) {
        elements.collabGenerate.disabled = false;
        return;
      }
      showCollabLink(link);
      elements.collabInput.focus();
      elements.collabInput.select();
    } catch (error) {
      elements.collabGenerate.disabled = false;
      console.warn('Collaboration link failed:', error);
      elements.collabNote.textContent = error.chartGone
        ? error.message
        : error.unavailable
          ? 'Collaboration link unavailable here (needs the hosted web version). The snapshot link works anywhere.'
          : serverErrorMessage(error, 'Could not create the collaboration link. Check your connection and try again.');
    }
  });
  elements.collabStopButton.addEventListener('click', async () => {
    if (await stopSharing(activeChart())) {
      const current = activeCollabEntry();
      elements.collabNote.textContent = current
        ? 'That link stopped. A newer collaboration link is still active:'
        : 'Sharing stopped. The collaboration link no longer works.';
      showCollabLink(current ? collabLink(current) : '');
    }
  });
  wireDialogClose(elements.collabDialog, elements.collabCloseButton);
  elements.collabCopy.addEventListener('click', () => copyLink(elements.collabInput, 'Link copied.'));

  // Startup link resolution (and every store request) gets a
  // deadline, so a hung connection falls through to the existing
  // offline/dead-link handling instead of a blank loading state.
  const FETCH_TIMEOUT_MS = 10000;
  async function fetchWithTimeout(url, options = {}) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      return await fetch(url, { ...options, signal: controller.signal });
    } catch (error) {
      if (error && error.name === 'AbortError') {
        const timeout = new Error('The server took too long to respond.');
        timeout.timeout = true;
        throw timeout;
      }
      throw error;
    } finally {
      window.clearTimeout(timer);
    }
  }

  async function importChartFromShareLink() {
    const shortMatch = window.location.hash.match(/^#s=([A-Za-z0-9]{10})\.([A-Za-z0-9_-]{22})$/);
    if (shortMatch) {
      try {
        const response = await fetchWithTimeout(`/.netlify/functions/seating-share?id=${shortMatch[1]}`, { cache: 'no-store' });
        if (!response.ok) { const e = new Error('share'); e.status = response.status; throw e; }
        const payload = await response.json();
        const secret = base64UrlToBytes(shortMatch[2]);
        const key = await crypto.subtle.importKey('raw', secret, 'AES-GCM', false, ['decrypt']);
        const plain = await decryptPayload(key, payload);
        const sharedChart = chartFromShareText(new TextDecoder().decode(plain));
        if (!sharedChart) throw new Error('Share link did not contain a chart.');
        const imported = await addImportedBgrecoChart(sharedChart);
        if (imported) window.history.replaceState(null, '', pageUrl());
      } catch (error) {
        console.error(error);
        showToast(error.status === 429
          ? 'Too many requests right now. Wait a bit and try again.'
          : 'That share link could not be read.');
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
      if (imported) window.history.replaceState(null, '', pageUrl());
    } catch (error) {
      console.error(error);
      showToast('That share link could not be read.');
    }
  }

  elements.importButton.addEventListener('click', () => {
    showFileDialog({
      title: 'Load data file',
      text: appMode === 'guest'
        ? 'Select a saved chart from your computer. It will replace the chart in this guest session.'
        : 'Select a saved chart from your computer. It will be added as a new chart.',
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
    elements.urlImportInstructions.textContent = appMode === 'guest'
      ? 'Paste a bgreco.net chart URL. The chart is fetched from bgreco.net and replaces the chart in this guest session.'
      : 'Paste a bgreco.net chart URL. The chart is fetched from bgreco.net and added to your library as a new chart.';
    mode = 'url';
    elements.urlImportError.hidden = true;
    elements.urlImportError.textContent = '';
    render();
    elements.bgrecoUrlInput.focus();
    elements.bgrecoUrlInput.select();
  });

  elements.urlCancelButton.addEventListener('click', closeUrlImporter);
  elements.urlDialog.addEventListener('close', () => {
    if (mode === 'url') { mode = 'main'; render(); }
  });
  closeOnBackdrop(elements.urlDialog, () => elements.urlDialog.close());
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
          if (proxy.status === 429) {
            const e = new Error('rate limited'); e.status = 429; throw e;
          }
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
      showUrlImportError(error.status === 429
        ? 'Too many requests right now. Wait a bit and try again.'
        : 'Could not fetch that bgreco chart. Check the URL and your connection, or import the TXT file instead.');
    } finally {
      elements.urlImportButton.disabled = false;
      elements.urlImportButton.textContent = 'Load chart';
    }
  });

  // ---- Library links and collaboration links (hosted web version) ----
  // A library lives on the server as one encrypted object addressed
  // by a hash of its code; the code itself is the key and travels in
  // the link fragment, which browsers never send to the server.
  // A guest session holds one chart, in session storage only. Collaboration links
  // point at one encrypted chart object the owner can delete.
  // Function calls happen only on explicit actions: opening the app,
  // opening a library, selecting a shared chart, saving, generating
  // or stopping a link, resetting. Nothing polls.

  function hostedStoreAvailable() {
    return window.location.protocol === 'http:' || window.location.protocol === 'https:';
  }

  async function storeRequest(kind, id, method, body) {
    if (!hostedStoreAvailable()) {
      const error = new Error('Library links need the hosted web version.');
      error.unavailable = true;
      throw error;
    }
    const query = id ? `?kind=${kind}&id=${id}` : `?kind=${kind}`;
    const response = await fetchWithTimeout(`${STORE_ENDPOINT}${query}`, {
      method,
      cache: 'no-store',
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined
    });
    let data = null;
    try { data = await response.json(); } catch { /* non-JSON error page */ }
    if (!response.ok) {
      const error = new Error(response.status === 429
        ? 'Too many requests right now. Wait a bit and try again.'
        : `Store server returned ${response.status}`);
      error.status = response.status;
      error.data = data;
      throw error;
    }
    return data;
  }

  // A 429 gets its own wording wherever a server action fails;
  // other failures keep the action-specific message.
  function serverErrorMessage(error, fallback) {
    return error && error.status === 429
      ? 'Too many requests right now. Wait a bit and try again.'
      : fallback;
  }

  function randomCode() {
    return bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  }

  function parseLibraryCode(value) {
    const text = String(value || '');
    const fragment = text.match(/#library=([A-Za-z0-9_-]+)/);
    const cleaned = (fragment ? fragment[1] : text).replace(/[^A-Za-z0-9_-]/g, '');
    if (cleaned.length !== 43) return null;
    try {
      return base64UrlToBytes(cleaned).length === 32 ? cleaned : null;
    } catch { return null; }
  }

  async function libraryIdAndKey(code) {
    const secret = base64UrlToBytes(code);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', secret));
    const id = [...digest.slice(0, 16)]
      .map((byte) => byte.toString(16).padStart(2, '0')).join('');
    const key = await crypto.subtle.importKey('raw', secret, 'AES-GCM', false, ['encrypt', 'decrypt']);
    return { id, key };
  }

  function pageUrl() {
    return window.location.origin + window.location.pathname;
  }

  function libraryLink(code) {
    return `${pageUrl()}#library=${code}`;
  }

  async function sha256Hex(text) {
    const digest = new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
    );
    return [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  // ---- Guest session storage ----
  // Session storage is the truth; a local-storage mirror exists only
  // so a crash can recover. A clean close (pagehide) deletes the
  // mirror, so nothing guest remains on the device.
  function guestSnapshot() {
    return JSON.stringify({
      activeChartId: state.activeChartId,
      charts: state.charts,
      saved: Object.fromEntries(savedCharts)
    });
  }

  let ownGuestSnapshot = null;
  function persistGuestSession() {
    try {
      const snapshot = guestSnapshot();
      ownGuestSnapshot = snapshot;
      window.sessionStorage.setItem(GUEST_SESSION_KEY, snapshot);
      window.localStorage.setItem(GUEST_MIRROR_KEY, snapshot);
    } catch (error) {
      console.warn('Could not keep the guest chart for this session.', error);
    }
  }

  function clearGuestStorage() {
    try {
      window.sessionStorage.removeItem(GUEST_SESSION_KEY);
      window.localStorage.removeItem(GUEST_MIRROR_KEY);
    } catch { /* storage unavailable */ }
  }

  // ---- Collaboration session storage ----
  // Opening a collaboration link strips the token from the address,
  // so the session (link credentials plus the chart and its saved
  // baseline, unsaved edits included) is kept in session storage:
  // reloading the tab reopens the shared chart, closing the tab
  // ends it. An explicit library/snapshot/share link in the
  // address wins over a stored session and clears it.
  function persistCollabSession() {
    if (!collabSession || collabSession.dead) return;
    try {
      window.sessionStorage.setItem(COLLAB_SESSION_KEY, JSON.stringify({
        id: collabSession.id,
        key: collabSession.key,
        baseUpdatedAt: collabSession.baseUpdatedAt,
        chart: activeChart(),
        saved: savedCharts.get(state.activeChartId) || null
      }));
    } catch (error) {
      console.warn('Could not keep the collaboration session for this tab.', error);
    }
  }

  function clearCollabSession() {
    try { window.sessionStorage.removeItem(COLLAB_SESSION_KEY); } catch { /* ignore */ }
  }

  function readCollabSession() {
    try {
      const text = window.sessionStorage.getItem(COLLAB_SESSION_KEY);
      if (!text) return null;
      const parsed = JSON.parse(text);
      if (!parsed || !/^[A-Za-z0-9]{10}$/.test(parsed.id || '')
        || !/^[A-Za-z0-9_-]{22}$/.test(parsed.key || '')) return null;
      const chart = normalizeChart(parsed.chart);
      if (!chart) return null;
      return {
        id: parsed.id,
        key: parsed.key,
        baseUpdatedAt: parsed.baseUpdatedAt || null,
        chart,
        saved: typeof parsed.saved === 'string' ? parsed.saved : null
      };
    } catch { return null; }
  }

  function restoreGuestSnapshot(text) {
    const parsed = JSON.parse(text);
    if (!parsed || !Array.isArray(parsed.charts) || !parsed.charts.length) return false;
    const charts = parsed.charts.map((chart) => normalizeChart(chart))
      .filter((chart) => chart && !isSampleChart(chart));
    if (!charts.length) return false;
    // One guest chart: keep the active one if an older session
    // somehow stored several.
    const chart = charts.find((item) => item.id === parsed.activeChartId) || charts[0];
    state = { activeChartId: chart.id, charts: [chart] };
    savedCharts = new Map(Object.entries(parsed.saved || {})
      .filter(([id]) => id === chart.id));
    return true;
  }

  function loadGuestSession() {
    let recovered = false;
    try {
      const session = window.sessionStorage.getItem(GUEST_SESSION_KEY);
      if (session && restoreGuestSnapshot(session)) return false;
      const mirror = window.localStorage.getItem(GUEST_MIRROR_KEY);
      if (mirror && restoreGuestSnapshot(mirror)) recovered = true;
    } catch (error) {
      console.warn('Could not restore the guest chart.', error);
    }
    return recovered;
  }

  window.addEventListener('pagehide', () => {
    if (appMode === 'guest') {
      try {
        // Only remove our own mirror: another guest tab's
        // crash-recovery copy may be the one stored now.
        if (window.localStorage.getItem(GUEST_MIRROR_KEY) === ownGuestSnapshot) {
          window.localStorage.removeItem(GUEST_MIRROR_KEY);
        }
      } catch { /* ignore */ }
    }
  });

  // ---- Library cache ----
  // Decrypted libraries plus their codes: remembered ones in
  // local storage, this-tab-only ones in session storage.
  function libraryPayloadObject({ includeActive = false, excludeChartId = null } = {}) {
    const charts = [];
    for (const chart of state.charts) {
      if (chart.id === excludeChartId) continue;
      const isActive = chart.id === state.activeChartId;
      const saved = savedCharts.get(chart.id);
      if (!saved && !(includeActive && isActive)) continue;
      const source = includeActive && isActive ? chart : JSON.parse(saved);
      const entry = library.entries.get(chart.id) || {};
      charts.push({
        id: chart.id,
        data: Core.chartToBgrecoData(source),
        collab: entry.collab || null,
        collabUpdatedAt: entry.collabUpdatedAt || null
      });
    }
    const activeChartId = charts.some((chart) => chart.id === state.activeChartId)
      ? state.activeChartId
      : (charts[0] && charts[0].id) || null;
    return { name: library.name, activeChartId, charts };
  }

  // The device cache holds every chart as it stands, unsaved
  // edits included, plus the saved baselines — unlike the server
  // payload, which only carries saved versions. That is what
  // lets unsaved library work survive a reload or a detour
  // through a collaboration link, still marked unsaved.
  function libraryCachePayload() {
    return {
      name: library.name,
      activeChartId: state.activeChartId,
      charts: state.charts.map((chart) => {
        const entry = library.entries.get(chart.id) || {};
        return {
          id: chart.id,
          data: Core.chartToBgrecoData(chart),
          collab: entry.collab || null,
          collabUpdatedAt: entry.collabUpdatedAt || null
        };
      })
    };
  }

  // Fold the active library's live state back into its record,
  // so the map always holds every library as it stands.
  function syncActiveRecord() {
    if (appMode !== 'library' || !library) return;
    libraries.set(library.code, {
      code: library.code,
      keep: library.keep,
      baseUpdatedAt: library.baseUpdatedAt,
      payload: libraryCachePayload(),
      saved: Object.fromEntries(savedCharts),
      dead: Boolean(library.dead)
    });
  }
  // Multi-tab cache merge. Every tab holds the whole libraries
  // map in memory and writes on every edit, so a stale tab must
  // not clobber what another tab wrote since: a library created,
  // remembered/unremembered, deleted, or left with unsaved edits
  // there. cacheBase is each record as this tab last read or
  // wrote it; writing three-way merges ours / stored / base per
  // library, and per chart inside a library both tabs changed.
  // Codes this tab deleted or reset away are tombstoned so a
  // late async write cannot resurrect them.
  let cacheBase = new Map();
  const cacheTombstones = new Set();
  const recordJson = (record) => (record ? JSON.stringify(record) : null);
  function readStoredCacheFiles() {
    const records = new Map();
    const activeCodes = { local: null, session: null };
    for (const [storage, which] of [[window.localStorage, 'local'], [window.sessionStorage, 'session']]) {
      try {
        const text = storage.getItem(LIBRARIES_CACHE_KEY);
        if (!text) continue;
        const file = JSON.parse(text);
        for (const record of file.libraries || []) {
          if (validRecord(record)) records.set(record.code, record);
        }
        if (file.activeCode) activeCodes[which] = file.activeCode;
      } catch { /* unreadable file: treat as empty */ }
    }
    return { records, activeCodes };
  }
  function threeWay(base, ours, stored) {
    if (ours === stored) return ours;
    if (base !== undefined && ours === base) return stored;
    if (base !== undefined && stored === base) return ours;
    return undefined; // both changed: caller decides
  }
  function mergeCacheRecords(base, ours, stored, preferOurActiveChart = false) {
    // Both tabs changed this library (or one deleted it while
    // the other edited): keep unsaved work over deletion.
    if (!ours) return stored;
    if (!stored) {
      // Gone from storage while this tab edited it: deleted,
      // reset, or unremembered elsewhere. Keep the work, but
      // not as a remembered library.
      return base && base.keep && ours.keep ? { ...ours, keep: false } : ours;
    }
    const baseCharts = new Map(((base && base.payload.charts) || []).map((c) => [c.id, c]));
    const ourCharts = new Map((ours.payload.charts || []).map((c) => [c.id, c]));
    const storedCharts = new Map((stored.payload.charts || []).map((c) => [c.id, c]));
    const chartDirtyIn = (record, item) => recordChartDirty(record, item);
    const charts = [];
    const saved = {};
    const ids = [...ourCharts.keys(), ...storedCharts.keys()].filter(
      (id, index, all) => all.indexOf(id) === index);
    for (const id of ids) {
      const b = baseCharts.get(id); const o = ourCharts.get(id); const s = storedCharts.get(id);
      let item; let from;
      const pick = threeWay(recordJson(b), recordJson(o), recordJson(s));
      if (pick !== undefined) {
        item = pick === recordJson(o) ? o : s;
        from = item === o ? ours : stored;
      } else if (!o) { item = s; from = stored; }        // deleted here, edited there: keep edit
      else if (!s) { item = o; from = ours; }            // deleted there, edited here: keep edit
      else if (chartDirtyIn(stored, s) && !chartDirtyIn(ours, o)) { item = s; from = stored; }
      else { item = o; from = ours; }                    // both dirty/clean: this tab wrote last
      if (!item) continue;
      // Collaboration metadata merges separately from chart data:
      // a link created/stopped in the other tab must survive a
      // chart edit here, and vice versa.
      const collabPick = threeWay(
        recordJson(b && b.collab), recordJson(o && o.collab), recordJson(s && s.collab));
      const mergedItem = { ...item };
      if (collabPick !== undefined) {
        const source = collabPick === recordJson(o && o.collab) ? o : s;
        mergedItem.collab = (source && source.collab) || null;
        mergedItem.collabUpdatedAt = (source && source.collabUpdatedAt) || null;
      } else if (o && s && o.collab && s.collab && o.collab.id === s.collab.id) {
        mergedItem.collabUpdatedAt = [o.collabUpdatedAt, s.collabUpdatedAt]
          .filter(Boolean).sort().pop() || null;
      }
      charts.push(mergedItem);
      const baseline = from.saved && from.saved[id];
      if (baseline) saved[id] = baseline;
    }
    const scalar = (get) => {
      const pick = threeWay(base && get(base), get(ours), get(stored));
      return pick !== undefined ? pick : get(ours);
    };
    const activeChartId = preferOurActiveChart
      ? ours.payload.activeChartId
      : scalar((r) => r.payload.activeChartId);
    return {
      code: ours.code,
      keep: scalar((r) => Boolean(r.keep)),
      // The older base is the safe one: saving then prompts
      // about the newer online version instead of silently
      // overwriting it.
      baseUpdatedAt: [ours.baseUpdatedAt, stored.baseUpdatedAt].filter(Boolean).sort()[0]
        || ours.baseUpdatedAt || stored.baseUpdatedAt || null,
      payload: {
        name: scalar((r) => r.payload.name),
        activeChartId: charts.some((c) => c.id === activeChartId)
          ? activeChartId : (charts[0] && charts[0].id) || null,
        charts
      },
      saved,
      dead: Boolean(ours.dead || stored.dead)
    };
  }
  function writeLibraryCache() {
    syncActiveRecord();
    const stored = readStoredCacheFiles();
    const codes = new Set([...libraries.keys(), ...stored.records.keys(), ...cacheBase.keys()]);
    const merged = new Map();
    for (const code of codes) {
      if (cacheTombstones.has(code) && !libraries.has(code)) continue;
      const ours = libraries.get(code) || null;
      const theirs = stored.records.get(code) || null;
      const baseText = cacheBase.get(code);
      const base = baseText ? JSON.parse(baseText) : null;
      let record;
      const pick = threeWay(baseText, recordJson(ours), recordJson(theirs));
      if (pick !== undefined) record = pick ? JSON.parse(pick) : null;
      else record = mergeCacheRecords(base, ours, theirs, code === (appMode === 'library' && library ? library.code : null));
      if (record) merged.set(code, record);
    }
    // Adopt the merged map for non-active libraries so the
    // panel and later writes start from what other tabs did.
    // The active library's live state is not replaced mid-edit;
    // its base stays put so later writes keep merging instead
    // of clobbering the other tab's version of it.
    const activeCode = appMode === 'library' && library ? library.code : null;
    for (const code of codes) {
      if (code === activeCode) continue;
      const record = merged.get(code);
      if (record) {
        libraries.set(code, record);
        cacheBase.set(code, recordJson(record));
      } else {
        libraries.delete(code);
        cacheBase.delete(code);
      }
    }
    if (activeCode && merged.has(activeCode)
      && recordJson(merged.get(activeCode)) === recordJson(libraries.get(activeCode))) {
      cacheBase.set(activeCode, recordJson(merged.get(activeCode)));
    }
    const localRecords = [...merged.values()].filter((r) => r.keep);
    const sessionRecords = [...merged.values()].filter((r) => !r.keep);
    // The remembered file's active pointer must name a
    // remembered library (a session-only active library in
    // this tab must not erase it for new tabs); the session
    // file's pointer is this tab's own, for its reload.
    const localActive = activeCode && localRecords.some((r) => r.code === activeCode)
      ? activeCode
      : (localRecords.some((r) => r.code === stored.activeCodes.local)
        ? stored.activeCodes.local : (localRecords[0] && localRecords[0].code) || null);
    const sessionActive = activeCode
      || (appMode === 'guest' ? null : stored.activeCodes.session);
    const files = [
      [window.localStorage, localRecords, localActive],
      [window.sessionStorage, sessionRecords, sessionActive]
    ];
    for (const [storage, records, fileActiveCode] of files) {
      try {
        if (!records.length && !fileActiveCode) {
          storage.removeItem(LIBRARIES_CACHE_KEY);
        } else {
          storage.setItem(LIBRARIES_CACHE_KEY, JSON.stringify({
            version: 2, activeCode: fileActiveCode, libraries: records
          }));
        }
        storage.removeItem(LIBRARY_CACHE_KEY); // migrated in readLibrariesCache
      } catch (error) {
        console.warn('Could not cache libraries on this device.', error);
      }
    }
  }
  // Fold in records another tab wrote (for opening a library
  // this tab has not seen, or has not seen dirty) without
  // touching records this tab changed since its base.
  function adoptStoredRecords() {
    const { records } = readStoredCacheFiles();
    for (const [code, record] of records) {
      if (cacheTombstones.has(code)) continue;
      if (appMode === 'library' && library && library.code === code) continue;
      const ours = libraries.get(code);
      if (!ours || recordJson(ours) === cacheBase.get(code)) {
        libraries.set(code, record);
        cacheBase.set(code, recordJson(record));
      }
    }
  }
  function validRecord(record) {
    return record && parseLibraryCode(record.code) && record.payload
      && Array.isArray(record.payload.charts);
  }
  // Returns { records, activeCode }. Migrates the single-library
  // cache from before multiple libraries: same code, keep flag,
  // payload, and baselines become the one known library.
  function readLibrariesCache() {
    const records = new Map();
    let activeCode = null;
    let sessionActiveCode = null;
    for (const [storage, isSession] of [[window.localStorage, false], [window.sessionStorage, true]]) {
      try {
        const text = storage.getItem(LIBRARIES_CACHE_KEY);
        if (text) {
          const file = JSON.parse(text);
          for (const record of file.libraries || []) {
            if (validRecord(record)) records.set(record.code, record);
          }
          if (file.activeCode) {
            if (isSession) sessionActiveCode = file.activeCode;
            else activeCode = file.activeCode;
          }
          continue;
        }
        const old = storage.getItem(LIBRARY_CACHE_KEY);
        if (old) {
          const cache = JSON.parse(old);
          if (cache && parseLibraryCode(cache.code) && cache.payload) {
            records.set(cache.code, {
              code: cache.code,
              keep: Boolean(cache.keep),
              baseUpdatedAt: cache.baseUpdatedAt,
              payload: cache.payload,
              saved: cache.saved || {},
              dead: false
            });
            if (isSession) sessionActiveCode = cache.code;
            else activeCode = cache.code;
          }
        }
      } catch { /* try the other storage */ }
    }
    // This tab's choice wins over the remembered one.
    if (sessionActiveCode && records.has(sessionActiveCode)) activeCode = sessionActiveCode;
    if (!records.has(activeCode)) activeCode = records.keys().next().value || null;
    return { records, activeCode };
  }
  function clearLibraryCache() {
    try {
      for (const storage of [window.sessionStorage, window.localStorage]) {
        storage.removeItem(LIBRARIES_CACHE_KEY);
        storage.removeItem(LIBRARY_CACHE_KEY);
      }
    } catch { /* ignore */ }
  }

  function applyLibraryPayload(payload, { mergeCharts = [], keepActiveId = null, savedBaselines = null } = {}) {
    const entries = new Map();
    const charts = [];
    for (const item of (payload.charts || []).slice(0, 100)) {
      const chart = chartFromData(item.data, item.id);
      // A shared sample keeps its entry: dropping it would orphan
      // the collaboration link with no way to stop sharing.
      if (!chart || (isSampleChart(chart) && !item.collab)) continue;
      charts.push(chart);
      entries.set(chart.id, {
        collab: item.collab || null,
        collabUpdatedAt: item.collabUpdatedAt || null
      });
    }
    if (!charts.length) charts.push(createChart('New Band/Orchestra Chart'));
    library.entries = entries;
    library.name = String(payload.name || 'My charts').slice(0, 200);
    savedCharts = savedBaselines
      ? new Map(Object.entries(savedBaselines)
        .filter(([id, value]) => typeof value === 'string'
          && charts.some((chart) => chart.id === id)))
      : savedMap(charts);
    const mergedIds = [];
    for (const chart of mergeCharts) {
      if (charts.some((item) => item.id === chart.id)) chart.id = makeId('chart');
      charts.push(chart);
      mergedIds.push(chart.id);
    }
    const activeChartId = keepActiveId && charts.some((chart) => chart.id === keepActiveId)
      ? keepActiveId
      : charts.some((chart) => chart.id === payload.activeChartId)
        ? payload.activeChartId
        : charts[0].id;
    state = { activeChartId, charts };
    clearHistory();
    resetMode();
    return mergedIds;
  }

  function guestChartsToMerge() {
    if (appMode === 'guest') {
      if (isPristineDefault(state.charts[0])) return [];
      return [clone(state.charts[0])];
    }
    if (appMode === 'library' && library.dead) {
      return state.charts.map((chart) => clone(chart));
    }
    return [];
  }

  async function fetchLibrary(code) {
    const { id, key } = await libraryIdAndKey(code);
    const payload = await storeRequest('library', id, 'GET');
    if (payload.deleted) {
      const error = new Error('Library link replaced.');
      error.status = 410;
      throw error;
    }
    const plain = await decryptPayload(key, payload);
    return { payload: JSON.parse(new TextDecoder().decode(plain)), updatedAt: payload.updatedAt };
  }

  async function encryptLibraryPayload(code, payloadObject) {
    const { id, key } = await libraryIdAndKey(code);
    const plain = new TextEncoder().encode(JSON.stringify(payloadObject));
    return { id, payload: { ...await encryptPayload(key, plain), updatedAt: new Date().toISOString() } };
  }

  // Replace this copy with the server's. Offered where the need
  // appears: the changed-elsewhere banner and the save conflict.
  async function reloadLibraryFromServer({ confirmDirty = true } = {}) {
    const target = library;
    if (confirmDirty && anyDirty() && !(await confirmAction(
      'Reload your library from the server? Unsaved changes here will be lost.',
      { confirmLabel: 'Reload' }
    ))) return false;
    if (library !== target) return false; // switched meanwhile
    try {
      const { payload, updatedAt } = await fetchLibrary(target.code);
      if (library !== target) return false;
      library.baseUpdatedAt = updatedAt;
      library.offline = false;
      library.changedElsewhere = false;
      applyLibraryPayload(payload, { keepActiveId: state.activeChartId });
      writeLibraryCache();
      render();
      showToast('Library reloaded from the server.');
      // The online library copy may lag a newer collaboration
      // version of the open chart; pull that too.
      if (library.entries.get(state.activeChartId)?.collab) {
        refreshSharedChart(state.activeChartId).catch(() => {});
      }
      return true;
    } catch (error) {
      console.warn('Reload failed:', error);
      if (library !== target) return false;
      if (error.status === 404 || error.status === 410) {
        library.dead = true;
        library.changedElsewhere = false;
        writeLibraryCache();
        render();
        showToast('This library link no longer works — it may have been replaced.');
      } else {
        showToast(serverErrorMessage(error, 'Could not reach the server. Your copy here is unchanged.'));
      }
      return false;
    }
  }

  // Overwriting a newer online library replaces chart data with
  // this tab's saved baselines (plus the open chart), but the
  // library name and collaboration entries are metadata this
  // tab may simply be stale about: adopt the server's, so an
  // overwrite cannot revert a rename or orphan a live
  // collaboration link by dropping its entry.
  function adoptServerMetadata(payloadObject, latestPayload, entries) {
    if (latestPayload.name) payloadObject.name = latestPayload.name;
    const serverItems = new Map((latestPayload.charts || []).map((item) => [item.id, item]));
    for (const item of payloadObject.charts) {
      const serverItem = serverItems.get(item.id);
      if (!serverItem) continue;
      const oursNewer = item.collab && serverItem.collab
        && item.collab.id === serverItem.collab.id
        && item.collabUpdatedAt && serverItem.collabUpdatedAt
        && item.collabUpdatedAt > serverItem.collabUpdatedAt;
      if (!oursNewer) {
        item.collab = serverItem.collab || null;
        item.collabUpdatedAt = serverItem.collabUpdatedAt || null;
      }
      if (entries) {
        const entry = entries.get(item.id) || {};
        entry.collab = item.collab;
        entry.collabUpdatedAt = item.collabUpdatedAt;
        entries.set(item.id, entry);
      }
    }
  }

  // PUT the library (saved baselines, plus the open chart when
  // includeActive). Warns before replacing a newer server version.
  // Returns false when the user declines or the link is dead.
  async function putLibrary({ includeActive = false, excludeChartId = null, code = null, force = false } = {}) {
    const targetLibrary = code ? null : library;
    const targetCode = code || library.code;
    const payloadObject = libraryPayloadObject({ includeActive, excludeChartId });
    const markDead = () => {
      if (targetLibrary) {
        targetLibrary.dead = true;
        targetLibrary.changedElsewhere = false;
        if (library === targetLibrary) render();
        writeLibraryCache();
        showToast('This library link no longer works — it may have been replaced.');
      }
    };
    const put = async (forcePut) => {
      const { id, payload } = await encryptLibraryPayload(targetCode, payloadObject);
      await storeRequest('library', id, 'PUT', {
        payload,
        baseUpdatedAt: code ? null : targetLibrary.baseUpdatedAt,
        force: forcePut || Boolean(code)
      });
      return payload;
    };
    let payload;
    try {
      if (force && targetLibrary && targetLibrary.baseUpdatedAt) {
        // Explicit overwrite of an existing library: adopt the
        // server's name/collaboration metadata first.
        const latest = await fetchLibrary(targetCode);
        adoptServerMetadata(payloadObject, latest.payload, targetLibrary.entries);
        if (library === targetLibrary) library.name = payloadObject.name;
      }
      payload = await put(force);
    } catch (error) {
      if (error.status === 404 || error.status === 410) {
        if (!targetLibrary) throw error;
        markDead();
        return false;
      }
      if (error.status !== 409 || force) throw error;
      if (includeActive) {
        const choice = await confirmAction(
          'There’s a newer online version of your library. ' +
          'Overwrite it with this version, or use the online version? ' +
          'Using the online version loses unsaved changes here. ' +
          'Overwriting saves the open chart; unsaved changes to other charts stay unsaved here.',
          { confirmLabel: 'Overwrite online version', altLabel: 'Use online version' }
        );
        if (choice === 'alt') {
          await reloadLibraryFromServer({ confirmDirty: false });
          return false;
        }
        if (!choice) return false;
      } else {
        const replace = await confirmAction(
          'There’s a newer online version of your library. Save anyway and overwrite it?',
          { confirmLabel: 'Save anyway' }
        );
        if (!replace) return false;
      }
      try {
        const latest = await fetchLibrary(targetCode);
        adoptServerMetadata(payloadObject, latest.payload, targetLibrary.entries);
        if (library === targetLibrary) library.name = payloadObject.name;
        payload = await put(true);
      } catch (retryError) {
        if (retryError.status === 404 || retryError.status === 410) {
          markDead();
          return false;
        }
        throw retryError;
      }
    }
    if (targetLibrary) {
      targetLibrary.baseUpdatedAt = payload.updatedAt;
      targetLibrary.offline = false;
      targetLibrary.changedElsewhere = false;
      const record = libraries.get(targetCode);
      if (record && library !== targetLibrary) record.baseUpdatedAt = payload.updatedAt;
      writeLibraryCache();
    }
    return true;
  }

  // Apply a metadata-only change (collaboration entry, library
  // name) to the latest server payload instead of PUTting this
  // tab's whole library. A stale tab must not overwrite newer
  // chart data to record that a link was created or stopped, and
  // cancelling an overwrite prompt must not leave the server
  // metadata describing a link that no longer exists (or hiding
  // one that does). The mutator edits the decrypted payload and
  // returns false when there is nothing to change. This tab's
  // base stays where it was when the server had moved on, so a
  // later save still gets its conflict prompt; the banner says
  // the online version is newer.
  async function mergeLibraryMetadata(mutator, target = library) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let latest;
      try {
        latest = await fetchLibrary(target.code);
      } catch (error) {
        if (error.status === 404 || error.status === 410) {
          target.dead = true;
          if (library === target) target.changedElsewhere = false;
          writeLibraryCache();
          if (library === target) render();
        }
        throw error;
      }
      const stale = latest.updatedAt !== target.baseUpdatedAt;
      if (!mutator(latest.payload)) {
        if (stale && library === target) library.changedElsewhere = true;
        if (!stale && library !== target) target.baseUpdatedAt = latest.updatedAt;
        return true;
      }
      const { id, payload } = await encryptLibraryPayload(target.code, latest.payload);
      try {
        await storeRequest('library', id, 'PUT', {
          payload, baseUpdatedAt: latest.updatedAt, force: false
        });
      } catch (error) {
        if (error.status === 409) continue; // someone saved again; re-merge
        if (error.status === 404 || error.status === 410) target.dead = true;
        throw error;
      }
      if (library === target) {
        library.offline = false;
        if (stale) {
          library.changedElsewhere = true;
        } else {
          library.baseUpdatedAt = payload.updatedAt;
          library.changedElsewhere = false;
        }
      } else if (!stale) {
        target.baseUpdatedAt = payload.updatedAt;
      }
      writeLibraryCache();
      return true;
    }
    const error = new Error('Library kept changing on the server.');
    error.status = 409;
    throw error;
  }

  // Clear collaboration metadata for exactly the links that were
  // deleted. An entry pointing at a different (newer) link is
  // left alone: that link is live, and this tab is simply stale.
  function clearCollabMetadata(payload, deletedIds) {
    let changed = false;
    for (const item of payload.charts || []) {
      if (item.collab && deletedIds.has(item.collab.id)) {
        item.collab = null;
        item.collabUpdatedAt = null;
        changed = true;
      }
    }
    return changed;
  }

  // Library first, collaboration object second: cancelling or
  // using the online version at the library conflict must not
  // already have overwritten a collaborator's newer edit. If
  // the collaboration prompt is then declined, the library save
  // stands and the chart stays marked unsaved here, because it
  // still differs from what the collaboration link shows.
  async function saveLibraryChart({ force = false } = {}) {
    const chart = activeChart();
    const targetLibrary = library;
    const entry = library.entries.get(chart.id);
    const ownFlight = !saveInFlight;
    if (ownFlight) saveInFlight = true;
    let librarySaved = false;
    try {
      const saved = await putLibrary({ includeActive: true, force });
      if (!saved) return false;
      librarySaved = true;
      if (entry && entry.collab) {
        let updatedAt;
        try {
          updatedAt = await putCollabChart(entry.collab, chart, entry.collabUpdatedAt);
        } catch (error) {
          if (error.status !== 404 && error.status !== 410) throw error;
          // Sharing was stopped elsewhere; the library save
          // stands, the stale entry goes.
          const deadCollabId = entry.collab.id;
          entry.collab = null;
          entry.collabUpdatedAt = null;
          await mergeLibraryMetadata((serverPayload) => {
            const item = (serverPayload.charts || []).find((c) => c.id === chart.id);
            if (!item || !item.collab || item.collab.id !== deadCollabId) return false;
            item.collab = null;
            item.collabUpdatedAt = null;
            return true;
          }).catch(() => {});
          showToast('Changes saved to your library. Its collaboration link no longer works — sharing may have been stopped.');
          savedCharts.set(chart.id, JSON.stringify(chart));
          writeLibraryCache();
          render();
          return true;
        }
        if (!updatedAt) {
          showToast('Saved to your library. The collaboration link still shows the newer version saved through it.');
          writeLibraryCache();
          render();
          return false;
        }
        entry.collabUpdatedAt = updatedAt;
        // Record the new collaboration timestamp in the library
        // metadata; if that fails the stale timestamp only
        // causes a harmless re-pull elsewhere.
        await mergeLibraryMetadata((serverPayload) => {
          const item = (serverPayload.charts || []).find((c) => c.id === chart.id);
          if (!item || !item.collab || item.collab.id !== entry.collab.id) return false;
          if (item.collabUpdatedAt === updatedAt) return false;
          item.collabUpdatedAt = updatedAt;
          return true;
        }).catch((error) => {
          console.warn('Could not record collaboration timestamp:', error);
        });
      }
      if (library === targetLibrary) {
        savedCharts.set(chart.id, JSON.stringify(chart));
      }
      writeLibraryCache();
      updateSaveUi();
      render();
      showToast('Changes saved to your library.');
      return true;
    } catch (error) {
      console.warn('Library save failed:', error);
      showToast(error.unavailable
        ? 'Library links need the hosted web version.'
        : serverErrorMessage(error, librarySaved
          ? 'Saved to your library, but the collaboration link could not be updated. Your changes are still here.'
          : 'Could not save to your library. Check your connection; your changes are still here.'));
      return false;
    } finally {
      if (ownFlight) saveInFlight = false;
    }
  }

  // Banner action: Save only saves the open chart and is
  // disabled when that chart is clean, so overwriting a newer
  // online library needs an explicit whole-library action.
  // Scope: the open chart as it stands, every other chart at
  // its saved version here; unsaved changes to other charts
  // stay unsaved here, and other libraries are untouched.
  async function overwriteOnlineVersion() {
    if (appMode !== 'library' || !library || library.dead) return;
    const chart = activeChart();
    const otherDirty = state.charts.some(
      (item) => item.id !== chart.id && chartDirty(item));
    const parts = ['Overwrite the online version with this library as it stands here?'];
    if (isDirty()) parts.push(`Your unsaved changes to “${chart.title || 'Untitled chart'}” will be saved.`);
    if (otherDirty) parts.push('Unsaved changes to other charts will stay unsaved here.');
    parts.push('Changes saved online since you opened it will be lost.');
    if (!(await confirmAction(parts.join(' '),
      { confirmLabel: 'Overwrite online version' }))) return;
    if (isDirty()) {
      await saveLibraryChart({ force: true });
      return;
    }
    try {
      if (await putLibrary({ includeActive: true, force: true })) {
        render();
        showToast('Online version overwritten with this library.');
      }
    } catch (error) {
      console.warn('Overwrite failed:', error);
      showToast(serverErrorMessage(error,
        'Could not overwrite the online version. Check your connection; your copy here is unchanged.'));
    }
  }

  // Make a known library record the active one. The outgoing
  // library is folded into its record first, unsaved edits and
  // baselines included; nothing prompts, nothing is lost.
  function activateRecord(record, chartId = null) {
    if (saveInFlight) {
      showToast('Wait for the save to finish, then switch libraries.');
      return false;
    }
    cacheTombstones.delete(record.code);
    syncActiveRecord();
    appMode = 'library';
    collabSession = null;
    clearCollabSession();
    clearGuestStorage();
    library = {
      code: record.code,
      name: record.payload.name || 'My charts',
      keep: Boolean(record.keep),
      baseUpdatedAt: record.baseUpdatedAt,
      entries: new Map(),
      dead: Boolean(record.dead),
      offline: false,
      changedElsewhere: false
    };
    applyLibraryPayload(record.payload, {
      keepActiveId: chartId,
      savedBaselines: record.saved || null
    });
    browsedLibraryCode = record.code;
    browsedChartId = state.activeChartId;
    writeLibraryCache();
    render();
    const entry = library.entries.get(state.activeChartId);
    if (entry && entry.collab && !library.dead) {
      refreshSharedChart(state.activeChartId).catch(() => {});
    }
    return true;
  }
  function switchLibrary(code, chartId = null) {
    const record = libraries.get(code);
    if (!record) return;
    if (appMode === 'library' && library && library.code === code) {
      if (chartId) selectChart(chartId);
      return;
    }
    if (activateRecord(record, chartId)) refreshCachedLibrary().catch(() => {});
  }
  // After the active library is deleted: fall back
  // to another known library, or a fresh guest session.
  function leaveActiveLibrary() {
    const next = [...libraries.values()][0];
    if (next) {
      library = null; // do not fold the removed library back in
      activateRecord(next);
      return;
    }
    clearGuestStorage();
    clearCollabSession();
    library = null;
    collabSession = null;
    appMode = 'guest';
    state = defaultState();
    savedCharts = savedMap(state.charts);
    browsedLibraryCode = null;
    browsedChartId = null;
    clearHistory();
    resetMode();
    writeLibraryCache();
    render();
  }
  async function openLibrary(code, { keep, merge = true, shouldContinue = null } = {}) {
    syncActiveRecord();
    adoptStoredRecords(); // another tab may know it, unsaved work included
    const mergeCharts = merge ? guestChartsToMerge() : [];
    const guestActiveId = mergeCharts.length ? state.activeChartId : null;
    const deadCode = appMode === 'library' && library && library.dead
      ? library.code : null;
    // Already known on this device: switch to it, keeping its
    // unsaved work, instead of fetching a second copy. The
    // Remember choice still applies.
    const known = libraries.get(code);
    if (known && !mergeCharts.length) {
      known.keep = Boolean(keep);
      cacheTombstones.delete(code);
      if (appMode === 'library' && library && library.code === code) {
        library.keep = Boolean(keep); // already open: no re-activate, history kept
        writeLibraryCache();
        render();
        return [];
      }
      if (!activateRecord(known)) return null;
      refreshCachedLibrary().catch(() => {});
      return [];
    }
    const { payload, updatedAt } = await fetchLibrary(code);
    if (shouldContinue && !shouldContinue()) return null; // dialog cancelled meanwhile
    cacheTombstones.delete(code);
    // Unsaved work in a known copy survives a re-open: merge the
    // server payload under the cached charts when baselines say
    // this device has edits the server has not seen.
    const cached = known && recordDirty(known) ? known : null;
    appMode = 'library';
    collabSession = null;
    clearCollabSession();
    library = {
      code, name: payload.name || 'My charts', keep: Boolean(keep),
      baseUpdatedAt: updatedAt, entries: new Map(), dead: false, offline: false
    };
    let mergedIds = [];
    if (cached) {
      library.baseUpdatedAt = cached.baseUpdatedAt;
      applyLibraryPayload(cached.payload, {
        mergeCharts,
        keepActiveId: guestActiveId,
        savedBaselines: cached.saved || null
      });
      mergedIds = mergeCharts.map((chart) => chart.id);
      if (mergedIds.length) state.activeChartId = mergedIds[0];
      if (updatedAt !== cached.baseUpdatedAt) library.changedElsewhere = true;
    } else {
      mergedIds = applyLibraryPayload(payload, {
        mergeCharts,
        keepActiveId: guestActiveId
      });
      if (mergedIds.length) state.activeChartId = mergedIds[0];
    }
    if (deadCode && deadCode !== code) { libraries.delete(deadCode); cacheTombstones.add(deadCode); }
    clearGuestStorage();
    browsedLibraryCode = code;
    browsedChartId = state.activeChartId;
    writeLibraryCache();
    render();
    return mergedIds;
  }

  // Creating from a guest session (or a dead library) carries
  // the current charts in; creating another from a healthy
  // library starts fresh and leaves that library untouched.
  async function createLibrary(name) {
    syncActiveRecord();
    const code = randomCode();
    const carry = appMode === 'guest' || (library && library.dead);
    const charts = carry
      ? state.charts.map((chart) => clone(chart))
      : [createChart('New Band/Orchestra Chart')];
    const previous = { appMode, library, state, savedCharts };
    const deadCode = appMode === 'library' && library && library.dead
      ? library.code : null;
    appMode = 'library';
    library = {
      code, name: name || 'My charts', keep: true,
      baseUpdatedAt: null, entries: new Map(), dead: false, offline: false
    };
    savedCharts = savedMap(charts);
    state = { activeChartId: charts[0].id, charts };
    if (carry && previous.state) state.activeChartId = previous.state.activeChartId;
    try {
      await putLibrary({ includeActive: true, force: true });
    } catch (error) {
      appMode = previous.appMode;
      library = previous.library;
      state = previous.state;
      savedCharts = previous.savedCharts;
      throw error;
    }
    if (deadCode) { libraries.delete(deadCode); cacheTombstones.add(deadCode); }
    collabSession = null;
    clearCollabSession();
    clearGuestStorage();
    browsedLibraryCode = code;
    browsedChartId = state.activeChartId;
    writeLibraryCache();
    render();
    return code;
  }

  // ---- Collaboration links ----
  async function collabKeyFromBase64Url(value) {
    return crypto.subtle.importKey('raw', base64UrlToBytes(value), 'AES-GCM', false, ['encrypt', 'decrypt']);
  }

  async function encryptCollabChart(keyValue, chart) {
    const key = await collabKeyFromBase64Url(keyValue);
    const plain = new TextEncoder().encode(JSON.stringify({ data: Core.chartToBgrecoData(chart) }));
    return { ...await encryptPayload(key, plain), updatedAt: new Date().toISOString() };
  }

  // Returns the new updatedAt, or null when the user declines to
  // replace a version someone else saved in the meantime.
  async function putCollabChart(collab, chart, baseUpdatedAt) {
    const payload = await encryptCollabChart(collab.key, chart);
    const body = { payload, baseUpdatedAt: baseUpdatedAt || null, force: false };
    try {
      await storeRequest('collab', collab.id, 'PUT', body);
    } catch (error) {
      if (error.status !== 409) throw error;
      const replace = await confirmAction(
        'A newer version of this chart was saved since you opened it. Save anyway and replace it?',
        { confirmLabel: 'Save anyway' }
      );
      if (!replace) return null;
      await storeRequest('collab', collab.id, 'PUT', { ...body, force: true });
    }
    return payload.updatedAt;
  }

  async function chartFromCollabPayload(payload, keyValue, id) {
    const key = await collabKeyFromBase64Url(keyValue);
    const plain = await decryptPayload(key, payload);
    const data = JSON.parse(new TextDecoder().decode(plain)).data;
    return chartFromData(data, id);
  }

  async function deleteCollabObject(collab) {
    await storeRequest('collab', collab.id, 'DELETE', { ownerSecret: collab.ownerSecret });
  }

  async function createCollabLink() {
    const chart = activeChart();
    if (library.dead) {
      showToast('This library link no longer works. Open your new library first.');
      return null;
    }
    let source = chart;
    if (chartDirty(chart)) {
      const saved = savedCharts.get(chart.id);
      if (!saved) {
        showToast('Save this chart to your library first, then share it.');
        return null;
      }
      const saveFirst = await confirmAction(
        'This chart has unsaved changes. The collaboration link will show the latest saved version. Save first?',
        { confirmLabel: 'Save first', cancelLabel: 'Generate anyway' }
      );
      if (saveFirst) {
        await saveLibraryChart();
        if (chartDirty(chart)) return null;
      } else {
        source = JSON.parse(saved);
      }
    }
    const key = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(16)));
    const ownerSecret = randomCode();
    const payload = await encryptCollabChart(key, source);
    const { id } = await storeRequest('collab', null, 'POST', {
      payload,
      ownerHash: await sha256Hex(ownerSecret)
    });
    const collab = { id, key, ownerSecret };
    const entry = library.entries.get(chart.id) || {};
    entry.collab = collab;
    entry.collabUpdatedAt = payload.updatedAt;
    library.entries.set(chart.id, entry);
    try {
      // The mutator also runs on retries, and "nothing to change"
      // covers both "already recorded" and "cannot record here"
      // (chart gone from the server library, or shared under a
      // different link), so track which one happened.
      let recorded = false;
      let existing = null;
      await mergeLibraryMetadata((serverPayload) => {
        recorded = false;
        existing = null;
        const item = (serverPayload.charts || [])
          .find((chartItem) => chartItem.id === chart.id);
        if (!item) return false;
        if (item.collab && item.collab.id !== collab.id) {
          existing = item; // already shared elsewhere: adopt that link
          return false;
        }
        recorded = true;
        if (item.collab) return false; // already recorded
        item.collab = collab;
        item.collabUpdatedAt = payload.updatedAt;
        return true;
      });
      if (existing) {
        entry.collab = existing.collab;
        entry.collabUpdatedAt = existing.collabUpdatedAt || null;
        await deleteCollabObject(collab).catch(() => {});
        writeLibraryCache();
        render();
        showToast('This chart was already shared. Here is its collaboration link.');
        return collabLink(entry.collab);
      }
      if (!recorded) {
        const error = new Error('This chart is no longer in the online library. Use the online version, then share it.');
        error.chartGone = true;
        throw error;
      }
    } catch (error) {
      // Do not leave a live link the library does not know about.
      entry.collab = null;
      entry.collabUpdatedAt = null;
      await deleteCollabObject(collab).catch(() => {});
      throw error;
    }
    writeLibraryCache();
    render();
    return collabLink(collab);
  }

  async function stopSharing(chart) {
    const entry = library.entries.get(chart.id);
    if (!entry || !entry.collab) return false;
    if (!(await confirmAction(
      `Stop sharing “${chart.title || 'Untitled chart'}”? The collaboration link will stop working for everyone.`,
      { confirmLabel: 'Stop sharing' }
    ))) return false;
    try {
      await deleteCollabObject(entry.collab);
    } catch (error) {
      if (error.status !== 404) {
        console.warn('Stop sharing failed:', error);
        showToast(serverErrorMessage(error, 'Could not stop sharing. Check your connection.'));
        return false;
      }
    }
    const deletedId = entry.collab.id;
    entry.collab = null;
    entry.collabUpdatedAt = null;
    writeLibraryCache();
    let newer = null;
    try {
      await mergeLibraryMetadata((serverPayload) => {
        const changed = clearCollabMetadata(serverPayload, new Set([deletedId]));
        const item = (serverPayload.charts || []).find((c) => c.id === chart.id);
        newer = item && item.collab && item.collab.id !== deletedId ? item : null;
        return changed;
      });
    } catch (error) {
      console.warn('Library update after stop sharing failed:', error);
      showToast('Sharing stopped. The library will catch up on your next save.');
    }
    if (newer) {
      // Stopped an old link; a newer one created elsewhere is
      // still live and is now the chart's link here too.
      entry.collab = newer.collab;
      entry.collabUpdatedAt = newer.collabUpdatedAt || null;
      writeLibraryCache();
      showToast('That collaboration link stopped. A newer collaboration link for this chart is still active.');
    }
    render();
    return true;
  }

  async function refreshSharedChart(chartId) {
    const targetLibrary = library;
    const entry = library.entries.get(chartId);
    if (!entry || !entry.collab) return;
    let payload;
    try {
      payload = await storeRequest('collab', entry.collab.id, 'GET');
    } catch (error) {
      if (error.status !== 404 && error.status !== 410) throw error;
      // The link this tab knows is dead: sharing was stopped,
      // or stopped and recreated elsewhere. Adopt the server
      // library's current entry instead of showing a dead link.
      if (library !== targetLibrary) return;
      try {
        const latest = await fetchLibrary(targetLibrary.code);
        if (library !== targetLibrary) return;
        const item = (latest.payload.charts || []).find((c) => c.id === chartId);
        entry.collab = (item && item.collab) || null;
        entry.collabUpdatedAt = (item && item.collabUpdatedAt) || null;
        if (latest.updatedAt !== targetLibrary.baseUpdatedAt) {
          targetLibrary.changedElsewhere = true;
        }
      } catch (fetchError) {
        if (fetchError.status === 404 || fetchError.status === 410) {
          targetLibrary.dead = true;
        }
      }
      writeLibraryCache();
      render();
      return;
    }
    if (library !== targetLibrary) return; // switched meanwhile
    if (!payload.updatedAt || payload.updatedAt === entry.collabUpdatedAt) return;
    if (entry.collabUpdatedAt && payload.updatedAt < entry.collabUpdatedAt) return;
    const chart = state.charts.find((item) => item.id === chartId);
    if (!chart) return;
    if (chartDirty(chart)) {
      showToast('A collaborator saved a newer version of this chart. Revert or save your changes to see it.');
      return;
    }
    const updated = await chartFromCollabPayload(payload, entry.collab.key, chartId);
    if (!updated || library !== targetLibrary) return;
    if (!state.charts.some((item) => item.id === chartId)) return;
    state.charts = state.charts.map((item) => item.id === chartId ? updated : item);
    savedCharts.set(chartId, JSON.stringify(updated));
    entry.collabUpdatedAt = payload.updatedAt;
    writeLibraryCache();
    render();
    showToast('Updated from collaboration link.');
  }

  async function saveCollabChart() {
    const chart = activeChart();
    try {
      const updatedAt = await putCollabChart(
        { id: collabSession.id, key: collabSession.key }, chart, collabSession.baseUpdatedAt
      );
      if (!updatedAt) return;
      collabSession.baseUpdatedAt = updatedAt;
      savedCharts.set(chart.id, JSON.stringify(chart));
      persistCollabSession();
      updateSaveUi();
      render();
      showToast('Changes saved. Everyone with the link can see them.');
    } catch (error) {
      console.warn('Collaboration save failed:', error);
      showToast(error.status === 404
        ? 'This collaboration link no longer works — sharing may have been stopped.'
        : serverErrorMessage(error, 'Could not save. Check your connection; your changes are still here.'));
    }
  }

  // The owner opening their own collaboration link: detectable
  // only when their library is on this device (kept, or
  // session-only in this tab), because the cache records each
  // shared chart's link id and key. No server call; on another
  // device the owner is indistinguishable from a collaborator.
  function findOwnerLibrary(id, keyValue) {
    // Search every library known on this device, re-reading the
    // cache: another tab may have updated it since this tab
    // opened the link, unsaved library charts included.
    const { records } = readLibrariesCache();
    for (const record of records.values()) {
      const item = (record.payload.charts || []).find((chartItem) => chartItem.collab
        && chartItem.collab.id === id && chartItem.collab.key === keyValue);
      if (item) return { record, chartId: item.id };
    }
    return null;
  }

  async function openOwnLibrary() {
    if (isDirty()) {
      const choice = await confirmAction(
        'You have unsaved changes to this chart. Save them before opening your library, or discard them?',
        { confirmLabel: 'Save first', altLabel: 'Discard changes' }
      );
      if (!choice) return;
      if (choice === true) {
        await saveCollabChart();
        if (isDirty()) return; // save failed or was declined
      }
    }
    const owner = findOwnerLibrary(collabSession.id, collabSession.key);
    if (!owner) {
      showToast('Your library is no longer in this browser.');
      return;
    }
    // Adopt the re-read records (another tab may have added a
    // library or unsaved work), then switch to the owner's.
    libraries = readLibrariesCache().records;
    cacheBase = new Map([...libraries].map(([code, record]) => [code, JSON.stringify(record)]));
    clearCollabSession();
    activateRecord(libraries.get(owner.record.code) || owner.record, owner.chartId);
  }

  async function openCollabChart(id, keyValue) {
    const payload = await storeRequest('collab', id, 'GET');
    const chart = await chartFromCollabPayload(payload, keyValue);
    if (!chart) throw new Error('Collaboration link did not contain a chart.');
    appMode = 'collab';
    library = null;
    collabSession = { id, key: keyValue, baseUpdatedAt: payload.updatedAt, ownerChartId: findOwnerLibrary(id, keyValue)?.chartId || null };
    state = { activeChartId: chart.id, charts: [chart] };
    savedCharts = savedMap([chart]);
    clearHistory();
    resetMode();
    persistCollabSession();
    render();
  }

  // Reloading a collaboration tab: the stored session reopens the
  // shared chart (over any kept library) and re-fetches it. Unsaved
  // edits survive, like the guest/library caches; a newer online
  // version only replaces a clean chart, otherwise saving prompts
  // as usual. A dead link is reported here, not by falling back to
  // the library; the chart stays on screen and the stored session
  // is cleared so the next reload starts normally.
  async function restoreCollabSession(stored) {
    appMode = 'collab';
    library = null;
    collabSession = {
      id: stored.id, key: stored.key, baseUpdatedAt: stored.baseUpdatedAt,
      ownerChartId: findOwnerLibrary(stored.id, stored.key)?.chartId || null
    };
    state = { activeChartId: stored.chart.id, charts: [stored.chart] };
    savedCharts = new Map(stored.saved ? [[stored.chart.id, stored.saved]] : []);
    clearHistory();
    resetMode();
    render();
    let payload;
    try {
      payload = await storeRequest('collab', stored.id, 'GET');
    } catch (error) {
      if (error.status === 404) {
        collabSession.dead = true; // render() must not re-persist it
        clearCollabSession();
        showToast('That collaboration link no longer works — sharing may have been stopped.');
      } else {
        console.warn('Could not re-check the collaboration chart:', error);
        showToast(serverErrorMessage(error, 'Could not reach the server — showing the copy from this tab.'));
      }
      render();
      return;
    }
    if (!payload.updatedAt || payload.updatedAt === stored.baseUpdatedAt) return;
    if (isDirty()) {
      showToast('A newer version of this chart was saved since you opened it. Revert or save your changes to see it.');
      return;
    }
    try {
      const chart = await chartFromCollabPayload(payload, stored.key, stored.chart.id);
      if (!chart) return;
      collabSession.baseUpdatedAt = payload.updatedAt;
      state = { activeChartId: chart.id, charts: [chart] };
      savedCharts = savedMap([chart]);
      persistCollabSession();
      render();
      showToast('Updated from collaboration link.');
    } catch (error) {
      console.warn('Could not read the newer collaboration chart:', error);
    }
  }

  elements.makeCopyButton.addEventListener('click', async () => {
    const confirmed = await confirmAction(
      'Open your own copy in a new tab? It will not be connected to the shared chart.',
      { confirmLabel: 'Open copy' }
    );
    if (!confirmed) return;
    // Open the tab inside the click's user activation, before the
    // async snapshot encoding, so popup blockers let it through.
    const copyWindow = window.open('', '_blank');
    if (!copyWindow) {
      showToast('The new tab was blocked. Allow popups for this site, then try again.');
      return;
    }
    copyWindow.opener = null;
    try {
      copyWindow.location = `${pageUrl()}#chart=${await encodeShareChart(activeChart())}`;
    } catch (error) {
      console.warn('Make-copy snapshot failed:', error);
      copyWindow.close();
      showToast('Could not create the copy in this browser.');
    }
  });

  // ---- Load / Save / manage library dialogs ----
  const showLibraryLinkError = errorShower(elements.libraryLinkError);
  const showSaveLibraryError = errorShower(elements.saveLibraryError);
  const showLibraryManageError = errorShower(elements.libraryManageError);

  function openLoadLibraryDialog() {
    showLibraryLinkError(library && library.dead
      ? 'This library link no longer works — it may have been replaced. Paste your new library link; your charts here will merge into it.'
      : '');
    if (!elements.loadLibraryDialog.open) openDialog(elements.loadLibraryDialog);
    elements.libraryCodeInput.focus();
  }

  function openSaveLibraryDialog() {
    showSaveLibraryError('');
    elements.libraryNameInput.value = 'My charts';
    if (!elements.saveLibraryDialog.open) openDialog(elements.saveLibraryDialog);
    elements.libraryNameInput.focus();
    elements.libraryNameInput.select();
  }

  function openManageLibraryDialog(code) {
    syncActiveRecord();
    const record = libraries.get(code || (library && library.code));
    if (!record) return;
    manageLibraryCode = record.code;
    showLibraryManageError('');
    elements.libraryManageNameInput.value = record.payload.name || 'My charts';
    elements.libraryLinkInput.value = libraryLink(record.code);
    if (!elements.manageLibraryDialog.open) openDialog(elements.manageLibraryDialog);
  }
  function manageRecord() {
    syncActiveRecord();
    return libraries.get(manageLibraryCode) || null;
  }

  function showBookmarkStep(code) {
    closeDialog(elements.saveLibraryDialog);
    closeDialog(elements.manageLibraryDialog);
    const link = libraryLink(code);
    elements.libraryBookmarkInput.value = link;
    elements.libraryBookmarkDrag.href = link;
    elements.libraryBookmarkEmail.href =
      `mailto:?subject=${encodeURIComponent('My seating chart library link')}`
      + `&body=${encodeURIComponent(`My chart library: ${link}\n\nAnyone with this link can open and change the library, so keep it private.`)}`;
    elements.libraryBookmarkSavedCheckbox.checked = false;
    elements.libraryBookmarkDoneButton.disabled = true;
    if (!elements.bookmarkDialog.open) openDialog(elements.bookmarkDialog);
    elements.libraryBookmarkInput.focus();
    elements.libraryBookmarkInput.select();
  }

  elements.loadLibraryButton.addEventListener('click', openLoadLibraryDialog);
  elements.saveLibraryButton.addEventListener('click', openSaveLibraryDialog);
  // Cancelling the open dialog cancels the save that was waiting
  // on it; the flag must not fire on a later, unrelated open.
  // Cleared synchronously here, not on the close event: that
  // event can land after the dialog has been reopened.
  let loadLibraryToken = 0;
  const cancelLoadLibrary = () => {
    pendingSaveAfterOpen = false;
    loadLibraryToken += 1; // an open still fetching must not switch after cancel
    closeDialog(elements.loadLibraryDialog);
  };
  wireDialogClose(elements.loadLibraryDialog, elements.loadLibraryCloseButton, cancelLoadLibrary);
  elements.loadLibraryDialog.addEventListener('cancel', cancelLoadLibrary);
  wireDialogClose(elements.saveLibraryDialog, elements.saveLibraryCloseButton);
  wireDialogClose(elements.manageLibraryDialog, elements.manageLibraryCloseButton);
  wireDialogClose(elements.bookmarkDialog, elements.bookmarkCloseButton);
  elements.libraryBookmarkSavedCheckbox.addEventListener('change', () => {
    elements.libraryBookmarkDoneButton.disabled = !elements.libraryBookmarkSavedCheckbox.checked;
  });
  elements.libraryBookmarkDoneButton.addEventListener('click', () => {
    closeDialog(elements.bookmarkDialog);
    showToast('Your library is open. Save whenever you edit a chart.');
  });

  elements.libraryLinkCopyButton.addEventListener('click', () =>
    copyLink(elements.libraryLinkInput, 'Library link copied. Keep it private.'));
  elements.libraryBookmarkCopyButton.addEventListener('click', () =>
    copyLink(elements.libraryBookmarkInput, 'Library link copied. Keep it private.'));

  elements.libraryOpenButton.addEventListener('click', async () => {
    const code = parseLibraryCode(elements.libraryCodeInput.value);
    if (!code) {
      showLibraryLinkError('That does not look like a library link. Check for missing characters.');
      return;
    }
    if (saveInFlight) {
      showLibraryLinkError('Wait for the save to finish, then open the library.');
      return;
    }
    elements.libraryOpenButton.disabled = true;
    const token = loadLibraryToken;
    try {
      const mergedIds = await openLibrary(code, {
        keep: elements.libraryKeepCheckbox.checked,
        shouldContinue: () => token === loadLibraryToken
      });
      if (!mergedIds) return; // cancelled, or a save started meanwhile
      const shouldSave = pendingSaveAfterOpen;
      pendingSaveAfterOpen = false;
      closeDialog(elements.loadLibraryDialog);
      showToast(mergedIds.length === 1
        ? 'Library open. Your guest chart was added — save to keep it there.'
        : mergedIds.length
          ? 'Library open. Your charts here were added — save to keep them there.'
          : 'Library open.');
      if (shouldSave && isDirty()) saveChanges();
    } catch (error) {
      console.warn('Open library failed:', error);
      showLibraryLinkError(error.unavailable
        ? 'Library links need the hosted web version.'
        : error.status === 404 || error.status === 410
          ? 'That library link no longer works — it may have been replaced.'
          : serverErrorMessage(error, 'Could not open that library. Check the link and your connection.'));
    } finally {
      elements.libraryOpenButton.disabled = false;
    }
  });

  elements.libraryCreateConfirmButton.addEventListener('click', async () => {
    if (saveInFlight) {
      showSaveLibraryError('Wait for the save to finish, then create the library.');
      return;
    }
    elements.libraryCreateConfirmButton.disabled = true;
    try {
      const code = await createLibrary(
        elements.libraryNameInput.value.trim() || 'My charts'
      );
      pendingSaveAfterOpen = false;
      showBookmarkStep(code);
    } catch (error) {
      console.warn('Create library failed:', error);
      showSaveLibraryError(error.unavailable
        ? 'Library links need the hosted web version.'
        : serverErrorMessage(error, 'Could not create your library. Check your connection and try again.'));
    } finally {
      elements.libraryCreateConfirmButton.disabled = false;
    }
  });

  elements.libraryManageNameInput.addEventListener('change', async () => {
    const record = manageRecord();
    if (!record) return;
    const name = elements.libraryManageNameInput.value.trim() || 'My charts';
    const previous = record.payload.name || 'My charts';
    if (name === previous) return;
    try {
      await mergeLibraryMetadata((serverPayload) => {
        if (serverPayload.name === name) return false;
        serverPayload.name = name;
        return true;
      }, record);
      // Only adopt the name locally once the server has it:
      // an optimistic cache write would survive a rollback
      // through the multi-tab cache merge.
      const current = libraries.get(record.code) || record;
      current.payload.name = name;
      if (library && library.code === record.code) library.name = name;
      writeLibraryCache();
      render();
      if (libraries.has(record.code)) showToast('Library name saved.');
    } catch (error) {
      if (!libraries.has(record.code)) return; // forgotten/deleted meanwhile
      record.payload.name = previous;
      if (library && library.code === record.code) library.name = previous;
      elements.libraryManageNameInput.value = previous;
      writeLibraryCache();
      render();
      showLibraryManageError(error.status === 404 || error.status === 410
        ? 'That library link no longer works — it may have been replaced.'
        : serverErrorMessage(error, 'Could not save the name. Check your connection.'));
    }
  });

  elements.libraryResetButton.addEventListener('click', async () => {
    const record = manageRecord();
    if (!record) return;
    if (recordDirty(record)) {
      showLibraryManageError('Save your changes first, then get a new library link.');
      return;
    }
    if (!(await confirmAction(
      'Get a new library link? The old link will stop working everywhere, including your other devices. Your charts and collaboration links stay the same.',
      { confirmLabel: 'Get a new link' }
    ))) return;
    elements.libraryResetButton.disabled = true;
    const oldCode = record.code;
    const newCode = randomCode();
    try {
      const latest = await fetchLibrary(oldCode);
      if (latest.updatedAt !== record.baseUpdatedAt) {
        if (library && library.code === oldCode) {
          library.changedElsewhere = true;
          render();
        }
        showLibraryManageError('There is a newer online version of your library. Use the online version first, then get a new link.');
        return;
      }
      // Upload and verify the new copy before deleting the old one,
      // so a failure leaves the old link working. The payload is
      // the saved charts only, exactly as the server holds them.
      const payloadObject = latest.payload;
      const { id: newId, payload } = await encryptLibraryPayload(newCode, payloadObject);
      await storeRequest('library', newId, 'PUT', { payload, baseUpdatedAt: null, force: true });
      const verified = await fetchLibrary(newCode);
      const { id: oldId } = await libraryIdAndKey(oldCode);
      await storeRequest('library', oldId, 'DELETE');
      libraries.delete(oldCode);
      cacheTombstones.add(oldCode);
      record.code = newCode;
      record.baseUpdatedAt = verified.updatedAt;
      record.dead = false;
      libraries.set(newCode, record);
      if (library && library.code === oldCode) {
        library.code = newCode;
        library.baseUpdatedAt = verified.updatedAt;
        library.dead = false;
      }
      if (browsedLibraryCode === oldCode) browsedLibraryCode = newCode;
      manageLibraryCode = newCode;
      writeLibraryCache();
      render();
      showBookmarkStep(newCode);
    } catch (error) {
      console.warn('Reset library link failed:', error);
      if (error.status === 404 || error.status === 410) {
        record.dead = true;
        if (library && library.code === oldCode) library.dead = true;
        writeLibraryCache();
        render();
        showLibraryManageError('That library link no longer works — it may have been replaced.');
      } else {
        showLibraryManageError(serverErrorMessage(error, 'Could not get a new link. Your old link still works; check your connection and try again.'));
      }
    } finally {
      elements.libraryResetButton.disabled = false;
    }
  });

  elements.libraryDeleteButton.addEventListener('click', async () => {
    const record = manageRecord();
    if (!record) return;
    // Fetch the latest first: a stale tab must not orphan a
    // collaboration link created elsewhere (its owner secret
    // lives only in this library), and the confirm should
    // count the charts actually on the server.
    let latestPayload = null;
    if (!record.dead) {
      try {
        latestPayload = (await fetchLibrary(record.code)).payload;
      } catch (error) {
        if (error.status === 404 || error.status === 410) {
          const wasActive = appMode === 'library' && library && library.code === record.code;
          libraries.delete(record.code);
          cacheTombstones.add(record.code);
          if (browsedLibraryCode === record.code) browsedLibraryCode = null;
          closeDialog(elements.manageLibraryDialog);
          if (wasActive) {
            if (elements.libraryDialog.open) closeDialog(elements.libraryDialog);
            leaveActiveLibrary();
          } else {
            writeLibraryCache();
            render();
          }
          showToast('That library was already deleted.');
          return;
        }
        showLibraryManageError(serverErrorMessage(error,
          'Could not reach the server to delete your library. Check your connection and try again.'));
        return;
      }
    }
    const name = (latestPayload && latestPayload.name) || record.payload.name || 'My charts';
    const chartCount = ((latestPayload && latestPayload.charts) || record.payload.charts || []).length;
    const collabs = ((latestPayload && latestPayload.charts) || record.payload.charts || [])
      .map((item) => item.collab)
      .filter(Boolean);
    const collabClause = collabs.length
      ? `, and ${collabs.length} collaboration link${collabs.length === 1 ? '' : 's'} will stop working`
      : '';
    const dirtyClause = recordDirty(record) ? 'Unsaved changes here will be lost too. ' : '';
    if (!(await confirmAction(
      `Delete “${name}” from the server? Its ${chartCount} chart${chartCount === 1 ? '' : 's'} will be gone for everyone with the library link${collabClause}. ${dirtyClause}This cannot be undone.`,
      { confirmLabel: 'Delete library' }
    ))) return;
    elements.libraryDeleteButton.disabled = true;
    try {
      // Collaboration objects first: their owner secrets live only in
      // this library, so deleting the library first would orphan them
      // working forever. A failed collaboration delete doesn't block
      // the library delete; it just gets a warning in the toast.
      let failedCollabs = 0;
      let deletedCollabs = 0;
      for (const collab of collabs) {
        try {
          await deleteCollabObject(collab);
          deletedCollabs += 1;
        } catch (error) {
          if (error.status === 404 || error.status === 410) deletedCollabs += 1;
          else failedCollabs += 1;
        }
      }
      try {
        const { id } = await libraryIdAndKey(record.code);
        await storeRequest('library', id, 'DELETE');
      } catch (error) {
        console.warn('Delete library failed:', error);
        if (deletedCollabs) {
          const deletedIds = new Set(collabs.map((collab) => collab.id));
          for (const item of record.payload.charts || []) {
            if (item.collab && deletedIds.has(item.collab.id)) {
              item.collab = null;
              item.collabUpdatedAt = null;
            }
          }
          if (library && library.code === record.code) {
            for (const entry of library.entries.values()) {
              if (entry.collab && deletedIds.has(entry.collab.id)) {
                entry.collab = null;
                entry.collabUpdatedAt = null;
              }
            }
          }
          writeLibraryCache();
          render();
          await mergeLibraryMetadata(
            (serverPayload) => clearCollabMetadata(serverPayload, deletedIds), record
          ).catch((mergeError) => {
            console.warn('Could not clear collaboration metadata:', mergeError);
          });
        }
        showLibraryManageError(deletedCollabs
          ? 'Could not delete your library — it is still on the server, but its collaboration links have already stopped working. Check your connection and try again.'
          : 'Could not delete your library. It is still on the server; check your connection and try again.');
        return;
      }
      const wasActive = appMode === 'library' && library && library.code === record.code;
      libraries.delete(record.code);
      cacheTombstones.add(record.code);
      if (browsedLibraryCode === record.code) browsedLibraryCode = null;
      closeDialog(elements.manageLibraryDialog);
      if (wasActive) {
        if (elements.libraryDialog.open) closeDialog(elements.libraryDialog);
        leaveActiveLibrary();
      } else {
        writeLibraryCache();
        render();
      }
      showToast(failedCollabs
        ? 'Library deleted, but a collaboration link could not be deleted and may still work.'
        : 'Library deleted from the server.');
    } finally {
      elements.libraryDeleteButton.disabled = false;
    }
  });

  // ---- Guest save / stay dialogs ----
  // Both offer the same preservation routes: open an existing
  // library, create one, or export a data file.
  function wirePreserveDialog(dialog, buttons) {
    const close = () => closeDialog(dialog);
    wireDialogClose(dialog, buttons.close, close);
    buttons.keep.addEventListener('click', close);
    buttons.open.addEventListener('click', () => {
      close();
      pendingSaveAfterOpen = true;
      openLoadLibraryDialog();
    });
    buttons.create.addEventListener('click', () => {
      close();
      openSaveLibraryDialog();
    });
    buttons.file.addEventListener('click', () => {
      close();
      elements.exportButton.click();
    });
  }
  wirePreserveDialog(elements.guestSaveDialog, {
    close: elements.guestSaveCloseButton, keep: elements.guestSaveKeepButton,
    open: elements.guestSaveOpenButton, create: elements.guestSaveCreateButton,
    file: elements.guestSaveFileButton
  });
  wirePreserveDialog(elements.stayDialog, {
    close: elements.stayCloseButton, keep: elements.stayKeepButton,
    open: elements.stayOpenButton, create: elements.stayCreateButton,
    file: elements.stayFileButton
  });

  // ---- Startup ----
  async function refreshCachedLibrary() {
    // Capture the library: the fetch may resolve after the
    // user switches away, and applying this payload to the
    // newly active library would swap its charts and name.
    const target = library;
    if (!target) return;
    try {
      const { payload, updatedAt } = await fetchLibrary(target.code);
      if (library !== target) return;
      if (updatedAt === target.baseUpdatedAt) {
        target.offline = false;
        return;
      }
      if (anyDirty()) {
        target.changedElsewhere = true;
        target.offline = false;
        render();
        return;
      }
      target.baseUpdatedAt = updatedAt;
      target.offline = false;
      target.changedElsewhere = false;
      applyLibraryPayload(payload, { keepActiveId: state.activeChartId });
      writeLibraryCache();
      render();
      if (library.entries.get(state.activeChartId)?.collab) {
        refreshSharedChart(state.activeChartId).catch(() => {});
      }
    } catch (error) {
      if (library !== target) return;
      if (error.status === 404 || error.status === 410) {
        target.dead = true;
        target.changedElsewhere = false;
        writeLibraryCache();
        showToast('This library link no longer works — it may have been replaced.');
      } else {
        target.offline = true;
      }
      render();
    }
  }

  async function initStorage() {
    const hash = window.location.hash;
    const libraryMatch = hash.match(/^#library=([A-Za-z0-9_-]+)$/);
    const collabMatch = hash.match(/^#c=([A-Za-z0-9]{10})\.([A-Za-z0-9_-]{22})$/);
    const shareMatch = /^#(?:chart=[A-Za-z0-9_-]+|s=[A-Za-z0-9]{10}\.[A-Za-z0-9_-]{22})$/.test(hash);

    // An explicit link in the address wins over a stored
    // collaboration session (a make-copy tab inherits the session
    // storage of the tab that opened it, snapshot link and all).
    // With no link, reloading a collaboration tab reopens the
    // shared chart instead of falling back to a kept library.
    const storedCollab = readCollabSession();
    if (storedCollab && (libraryMatch || shareMatch)) clearCollabSession();
    const restoreCollab = storedCollab && !libraryMatch && !collabMatch && !shareMatch
      ? storedCollab : null;

    // The guest chart loads first so opening a library can merge it.
    const recovered = restoreCollab ? false : loadGuestSession();
    const cachedLibraries = readLibrariesCache();
    libraries = cachedLibraries.records;
    cacheBase = new Map([...libraries].map(([code, record]) => [code, JSON.stringify(record)]));
    if (libraries.size && !libraryMatch && !collabMatch && !restoreCollab) {
      const record = libraries.get(cachedLibraries.activeCode)
        || [...libraries.values()][0];
      appMode = 'library';
      library = {
        code: record.code, name: record.payload.name || 'My charts',
        keep: Boolean(record.keep), baseUpdatedAt: record.baseUpdatedAt,
        entries: new Map(), dead: Boolean(record.dead), offline: false
      };
      applyLibraryPayload(record.payload, { savedBaselines: record.saved || null });
      browsedLibraryCode = record.code;
      browsedChartId = state.activeChartId;
      writeLibraryCache(); // persist a migrated single-library cache
    }
    if (restoreCollab) {
      // Show the stored collaboration chart immediately; the
      // server re-check below only updates or reports it. Without
      // this the first render is the guest default.
      appMode = 'collab';
      library = null;
      collabSession = {
        id: restoreCollab.id, key: restoreCollab.key,
        baseUpdatedAt: restoreCollab.baseUpdatedAt,
        ownerChartId: findOwnerLibrary(restoreCollab.id, restoreCollab.key)?.chartId || null
      };
      state = { activeChartId: restoreCollab.chart.id, charts: [restoreCollab.chart] };
      savedCharts = new Map(restoreCollab.saved
        ? [[restoreCollab.chart.id, restoreCollab.saved]] : []);
      clearHistory();
      resetMode();
    }
    // A link in the address has nothing truthful to show until it
    // resolves, so the neutral loading state (visible in the
    // static HTML) stays up instead of flashing the guest
    // default. A share link landing in a kept library is the
    // exception: the library on screen is its real destination.
    // Stored collaboration and kept-library states above render
    // immediately, and a plain guest visit never sees loading.
    const linkPending = Boolean(libraryMatch || collabMatch
      || (shareMatch && appMode !== 'library'));
    elements.startupLoading.hidden = !linkPending;
    storageReady = true;
    render();
    if (recovered && appMode === 'guest') {
      showToast('Recovered your guest chart from before the browser closed unexpectedly.');
    }

    if (libraryMatch) {
      const code = parseLibraryCode(libraryMatch[1]);
      window.history.replaceState(null, '', pageUrl());
      if (!code) {
        elements.startupLoading.hidden = true;
        showToast('That library link could not be read.');
        return;
      }
      try {
        // A direct link to a new library stays this-tab-only
        // until it is opened with Remember checked; a library
        // already known here keeps its remembered state.
        const known = libraries.get(code);
        await openLibrary(code, { keep: known ? known.keep : false });
        if (!known || !known.keep) {
          showToast('This library will not be remembered in this browser. Open another library… with remember in browser checked to keep it here.');
        }
      } catch (error) {
        console.warn('Open library link failed:', error);
        showToast(error.status === 404 || error.status === 410
          ? 'That library link no longer works — it may have been replaced.'
          : serverErrorMessage(error, 'Could not open that library. Check your connection.'));
        render();
      } finally {
        elements.startupLoading.hidden = true;
      }
      return;
    }

    if (collabMatch) {
      window.history.replaceState(null, '', pageUrl());
      try {
        await openCollabChart(collabMatch[1], collabMatch[2]);
      } catch (error) {
        console.warn('Open collaboration link failed:', error);
        clearCollabSession();
        showToast(error.status === 404
          ? 'That collaboration link no longer works — sharing may have been stopped.'
          : serverErrorMessage(error, 'That collaboration link could not be read.'));
        render();
      } finally {
        elements.startupLoading.hidden = true;
      }
      return;
    }

    if (restoreCollab) {
      await restoreCollabSession(restoreCollab);
      return;
    }

    if (appMode === 'library') refreshCachedLibrary().catch(() => {});
    try {
      await importChartFromShareLink();
    } finally {
      elements.startupLoading.hidden = true;
    }
  }

  elements.resetButton.addEventListener('click', async () => {
    const chart = activeChart();
    if (!(await confirmAction(`Reset “${chart.title}”? Labels, hidden chairs, colors, stands, and layout options will be cleared. The title, notes, and row counts will stay.`, { confirmLabel: 'Reset chart' }))) return;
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
    }, 'Chart reset. Undo can restore the previous version during this session.',
    'Nothing to reset — the chart is already in its reset state.');
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (mode === 'labels') closeLabelEditor(false);
      else if (mode === 'colors') {
        mode = 'main';
        render();
      } else if (mode === 'url') {
        closeUrlImporter();
      }
      return;
    }

    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      saveChanges();
      return;
    }
    if (isTypingTarget(event.target)) return;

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
      printChart();
    }
  });

  window.addEventListener('beforeunload', (event) => {
    syncActiveRecord();
    const sessionDirty = [...libraries.values()]
      .some((record) => !record.keep && recordDirty(record));
    if (!anyDirty() && !sessionDirty) return;
    event.preventDefault();
    event.returnValue = '';
    if (appMode === 'guest') {
      // beforeunload cannot show custom buttons; if this timer
      // fires, the user stayed, so offer to save then.
      window.setTimeout(() => {
        if (appMode === 'guest' && anyDirty() && !elements.stayDialog.open) {
          openDialog(elements.stayDialog);
        }
      }, 800);
    }
  });

  if (window.desktopApp) {
    const isTyping = () => isTypingTarget(document.activeElement);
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
      window.desktopApp.onPrint(printChart);
    }
  }

  populatePalette();
  initStorage().catch((error) => {
    console.warn('Storage startup failed:', error);
    elements.startupLoading.hidden = true;
    storageReady = true;
    render();
  });
})();
