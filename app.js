(() => {
  'use strict';

  const Core = window.SeatingChartCore;
  const GEOMETRY = Core.GEOMETRY;
  const LIMITS = Core.LIMITS;
  const NUMBERING = Core.NUMBERING;
  const CHART_DEFAULTS = Core.CHART_DEFAULTS;
  const GUEST_SESSION_KEY = 'orchestra-seating-chart:guest-session';
  const GUEST_MIRROR_KEY = 'orchestra-seating-chart:guest-mirror';
  const LIBRARIES_CACHE_KEY = 'orchestra-seating-chart:libraries-cache';
  const COLLAB_SESSION_KEY = 'orchestra-seating-chart:collab-session';
  const SHARED_CACHE_KEY = 'orchestra-seating-chart:shared-with-me';
  const TAB_SELECTION_KEY = 'orchestra-seating-chart:tab-selection';
  const CREATED_LIBRARIES_KEY =
    'orchestra-seating-chart:created-libraries';
  // Deleted-library tombstones kept per storage file: enough
  // that a stale tab learns of a deletion, bounded so the
  // cache file cannot grow with every library ever deleted.
  const DELETED_LIBRARY_TOMBSTONE_MAX = 50;
  const STORE_ENDPOINT = '/.netlify/functions/seating-store';
  const ACCOUNT_ENDPOINT = '/.netlify/functions/seating-account';
  const IDENTITY_ENDPOINT = '/.netlify/identity';
  const IDENTITY_SESSION_KEY = 'orchestra-seating-chart:identity-session';
  const IDENTITY_PENDING_KEY = 'orchestra-seating-chart:identity-pending';
  const IDENTITY_SIGNOUT_KEY = 'orchestra-seating-chart:identity-signed-out-at';
  const ACCOUNT_EXCLUDED_KEY = 'orchestra-seating-chart:account-excluded';
  const PENDING_LIBRARY_CHART_KEY =
    'orchestra-seating-chart:pending-library-chart';
  const TAB_SYNC_CHANNEL = 'orchestra-seating-chart:tab-sync';
  const ACCOUNT_SYNC_LOCK = 'orchestra-seating-chart:account-sync';
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const TEXT_ENCODER = new TextEncoder();
  const TEXT_DECODER = new TextDecoder();
  const RAD_PER_DEGREE = Math.PI / 180;
  // bgreco's chair palette, in its original order.
  const PALETTE = [
    '#000000', '#666666', '#ff0000', '#990000', '#ff9900', '#bf9000',
    '#00dd00', '#38761d', '#0088ff', '#0000ff', '#dd00dd', '#9900ff'
  ];

  // One specification for every chart text role. Editor and
  // print request Arial or Times New Roman; the PDF names
  // standard Helvetica or Times, their metric-compatible
  // counterparts. Sizes are SVG units for chart roles and
  // physical points for the title and notes page roles.
  // CSS receives these values as custom properties below, so
  // the stylesheet consumes this table instead of restating
  // families, sizes, weights, or strokes.
  const TEXT_FAMILY_STACKS = Object.freeze({
    sans: 'Arial, "Helvetica Neue", Helvetica, sans-serif',
    serif: '"Times New Roman", Times, serif'
  });
  const TEXT_FAMILY_PDF = Object.freeze({
    sans: 'helvetica', serif: 'times'
  });
  // The disabled podium is editor-only (print and PDF hide
  // it), so its role carries no PDF face.
  // Chair and podium text centers on its seat or rect by an
  // explicit baseline offset (baselineEm of the font size
  // below the center, plus the podium's extra unit), never
  // dominant-baseline: central: Safari does not honor that
  // the way Chrome does and draws the glyphs high, and
  // svg2pdf.js ignores it outright. 0.35em is the drop the
  // central/middle rendering produced, so editor, print,
  // and PDF place the baseline identically.
  const TEXT_ROLES = Object.freeze({
    chair: Object.freeze({
      family: 'sans', weight: 400, baselineEm: 0.35,
      lineHeightEm: 1.1
    }),
    stand: Object.freeze({
      family: 'serif', weight: 700, size: 22,
      baselineOffsetY: 6.5
    }),
    podium: Object.freeze({
      family: 'serif', weight: 700, size: 19,
      baselineEm: 0.35, baselineOffsetY: 1
    }),
    podiumDisabled: Object.freeze({
      family: 'sans', weight: 400, size: 16,
      firstBaselineOffsetY: -14, lineHeight: 17
    }),
    legend: Object.freeze({
      family: 'serif', weight: 700, size: 15
    }),
    title: Object.freeze({
      family: 'serif', weight: 700, editorSize: 28,
      sizePt: 22.5, leadingPt: 28.125, baselineEm: 0.89,
      marginBottomPt: 1.5
    }),
    notes: Object.freeze({
      family: 'sans', weight: 400, sizePt: 10.5,
      leadingPt: 15.225, baselineEm: 0.91, marginTopPt: 7.5
    })
  });
  const CHART_TEXT = Object.freeze({
    stand: '×',
    legend: '× = music stand',
    podium: 'Podium',
    podiumDisabled: Object.freeze(['Click to', 'enable', 'podium'])
  });
  // Primitive stroke widths, shared by CSS drawing and by
  // bounds extents. The label halo is derived from label
  // size in labelStrokeWidth, with these named parameters.
  const CHART_STROKES = Object.freeze({
    chair: 2, rowLine: 2, podium: 2, stand: 1,
    labelHaloMin: 2.5, labelHaloEm: 0.3
  });
  // The Letter-landscape page Print and Download PDF both
  // produce, in physical points. Title and notes typography
  // comes from TEXT_ROLES; this object owns page geometry
  // and the hidden set neither renderer draws.
  const PRINT_SPEC = Object.freeze({
    pageWidthPt: 792, // US Letter landscape
    pageHeightPt: 612,
    marginPt: 25.2, // 0.35in on every side
    titleSizePt: TEXT_ROLES.title.sizePt,
    titleLeadingPt: TEXT_ROLES.title.leadingPt,
    titleMarginBottomPt: TEXT_ROLES.title.marginBottomPt,
    titleBaselineEm: TEXT_ROLES.title.baselineEm,
    notesSizePt: TEXT_ROLES.notes.sizePt,
    notesLeadingPt: TEXT_ROLES.notes.leadingPt,
    notesMarginTopPt: TEXT_ROLES.notes.marginTopPt,
    notesBaselineEm: TEXT_ROLES.notes.baselineEm,
    chartMaxHeightPt: 457.2, // 6.35in cap
    rowLineOpacity: 0.72,
    hiddenSelectors: Object.freeze([
      '.chair.hidden-chair',
      '.stand-target.off',
      '.stand-target rect',
      '.podium.disabled',
      '.stand-legend.no-enabled-stands'
    ])
  });
  // Publish the role and page specifications to CSS. The
  // script runs before the first render, so editor and
  // print styles read the same values the bounds code,
  // SVG creation, and PDF builder read.
  (function applyTextRoleStyles() {
    const style = document.documentElement.style;
    const set = (name, value) => style.setProperty(name, String(value));
    set('--font-chart-sans', TEXT_FAMILY_STACKS.sans);
    set('--font-chart-serif', TEXT_FAMILY_STACKS.serif);
    set('--text-title-size', `${TEXT_ROLES.title.editorSize}px`);
    set('--text-title-weight', TEXT_ROLES.title.weight);
    set('--text-chair-weight', TEXT_ROLES.chair.weight);
    set('--text-stand-size', `${TEXT_ROLES.stand.size}px`);
    set('--text-stand-weight', TEXT_ROLES.stand.weight);
    set('--text-podium-size', `${TEXT_ROLES.podium.size}px`);
    set('--text-podium-weight', TEXT_ROLES.podium.weight);
    set('--text-podium-disabled-size',
      `${TEXT_ROLES.podiumDisabled.size}px`);
    set('--text-podium-disabled-weight',
      TEXT_ROLES.podiumDisabled.weight);
    set('--text-legend-size', `${TEXT_ROLES.legend.size}px`);
    set('--text-legend-weight', TEXT_ROLES.legend.weight);
    set('--text-notes-weight', TEXT_ROLES.notes.weight);
    set('--stroke-chair', `${CHART_STROKES.chair}px`);
    set('--stroke-row-line', `${CHART_STROKES.rowLine}px`);
    set('--stroke-podium', `${CHART_STROKES.podium}px`);
    set('--stroke-stand', `${CHART_STROKES.stand}px`);
    set('--print-serif', TEXT_FAMILY_STACKS.serif);
    set('--print-sans', TEXT_FAMILY_STACKS.sans);
    set('--print-title-size', `${PRINT_SPEC.titleSizePt}pt`);
    set('--print-title-leading', `${PRINT_SPEC.titleLeadingPt}pt`);
    set('--print-title-weight', TEXT_ROLES.title.weight);
    set('--print-title-margin-bottom',
      `${PRINT_SPEC.titleMarginBottomPt}pt`);
    set('--print-notes-size', `${PRINT_SPEC.notesSizePt}pt`);
    set('--print-notes-leading', `${PRINT_SPEC.notesLeadingPt}pt`);
    set('--print-notes-weight', TEXT_ROLES.notes.weight);
    set('--print-notes-margin-top',
      `${PRINT_SPEC.notesMarginTopPt}pt`);
    set('--print-chart-max-height',
      `${PRINT_SPEC.chartMaxHeightPt}pt`);
    set('--print-chair-weight', TEXT_ROLES.chair.weight);
    set('--print-stand-weight', TEXT_ROLES.stand.weight);
    set('--print-podium-weight', TEXT_ROLES.podium.weight);
    set('--print-legend-weight', TEXT_ROLES.legend.weight);
    set('--print-row-line-opacity', PRINT_SPEC.rowLineOpacity);
  })();
  const textRoleFont = (role, size = role.size) =>
    `${role.weight} ${size}px ${TEXT_FAMILY_STACKS[role.family]}`;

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
  // One dialog shell for every dialog. The dialogs
  // themselves are static markup with their own wording,
  // focus choices, and consequences; the shell owns the
  // dismiss policy wiring: which buttons dismiss (×, Cancel,
  // Done where Done only closes), whether a backdrop click
  // dismisses, what dismissal does beyond closing, whether
  // a busy operation blocks dismissal, and what Esc does.
  // Esc policies are named because they genuinely differ
  // and the differences are load-bearing:
  //   'native'         no listener; the browser closes the
  //                    dialog and dismiss side effects (such
  //                    as refocusing the empty-state New
  //                    chart button) do not run.
  //   'dismiss'        Esc runs the same dismiss as ×.
  //   'dismiss-prevent' Esc is prevented from closing
  //                    natively, then dismiss runs (choice
  //                    dialogs settle their promise there;
  //                    delete-account goes back to sign-out).
  //   'must-answer'    Esc does nothing; backdrop is off
  //                    too, and only the dialog's own Done
  //                    button leaves (remember popups).
  //   'busy-guard'     Esc closes natively unless busyWhen
  //                    says an operation is in flight.
  // busyWhen also blocks ×/Cancel/backdrop dismissal. One
  // inconsistency is deliberate: remove-shared has busyWhen
  // but Esc 'native', so Esc can still close it mid-flight;
  // changing that is a product call, not a refactor.
  function defineDialog(dialog, {
    closeButtons = [],
    dismiss = null,
    busyWhen = null,
    escape = 'native',
    backdrop = true
  } = {}) {
    const runDismiss = () => {
      if (busyWhen && busyWhen()) return;
      if (dismiss) dismiss();
      else closeDialog(dialog);
    };
    closeButtons.forEach((button) =>
      button.addEventListener('click', runDismiss));
    if (backdrop) {
      dialog.addEventListener('click', (event) => {
        if (event.target === dialog) runDismiss();
      });
    }
    if (escape === 'must-answer') {
      dialog.addEventListener('cancel', (event) =>
        event.preventDefault());
    } else if (escape === 'busy-guard') {
      dialog.addEventListener('cancel', (event) => {
        if (busyWhen && busyWhen()) event.preventDefault();
      });
    } else if (escape === 'dismiss') {
      dialog.addEventListener('cancel', runDismiss);
    } else if (escape === 'dismiss-prevent') {
      dialog.addEventListener('cancel', (event) => {
        event.preventDefault();
        runDismiss();
      });
    }
  }
  // Copy feedback lives on the button itself: "✓ Copied" for
  // about two seconds, then back to the original label. The
  // reserved width in CSS keeps link rows from shifting.
  const COPY_FEEDBACK_MS = 2000;
  const copyTimers = new WeakMap();
  function resetCopyButton(button) {
    if (!button) return;
    window.clearTimeout(copyTimers.get(button));
    copyTimers.delete(button);
    if (button.dataset.copyLabel) button.textContent = button.dataset.copyLabel;
  }
  function resetCopyButtons(root) {
    if (!root) return;
    root.querySelectorAll('.copy-button, .copy-all-button')
      .forEach(resetCopyButton);
  }
  async function copyText(button, text, copiedLabel = '✓ Copied') {
    if (!button.dataset.copyLabel) button.dataset.copyLabel = button.textContent;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      resetCopyButton(button);
      return false;
    }
    button.textContent = copiedLabel;
    window.clearTimeout(copyTimers.get(button));
    copyTimers.set(button, window.setTimeout(
      () => resetCopyButton(button), COPY_FEEDBACK_MS));
    return true;
  }
  async function copyLink(input, button) {
    input.focus();
    input.select();
    if (!await copyText(button, input.value)) {
      showToast('Copy failed; the link is selected for manual copying.');
    }
  }
  // A stored object that is not there (404) or was deleted
  // and tombstoned (410) is gone either way: the link it
  // belonged to no longer works, and retrying cannot revive it.
  function isGone(error) {
    return Boolean(error)
      && (error.status === 404 || error.status === 410);
  }
  const RATE_LIMIT_MESSAGE =
    'Too many requests right now. Wait a bit and try again.';
  function statusError(status, message, data) {
    const error = new Error(message);
    error.status = status;
    if (data !== undefined) error.data = data;
    return error;
  }
  // Parse a JSON response body; a non-JSON error page reads
  // as null data. On failure the thrown error carries the
  // status and whatever data parsed, with the caller's
  // wording for that status.
  async function jsonResponseData(response, messageForStatus) {
    let data = null;
    try { data = await response.json(); } catch { /* non-JSON error page */ }
    if (!response.ok) {
      throw statusError(response.status,
        messageForStatus(response.status), data);
    }
    return data;
  }
  function errorShower(element) {
    return (message) => {
      element.textContent = message || '';
      element.hidden = !message;
    };
  }

  const nowIso = () => new Date().toISOString();
  function validTimestamp(value) {
    return typeof value === 'string' && !Number.isNaN(Date.parse(value))
      ? value : null;
  }
  function latestTimestamp(...values) {
    return values.map(validTimestamp).filter(Boolean).sort().pop() || null;
  }
  function formatModified(value) {
    const timestamp = validTimestamp(value);
    if (!timestamp) return '';
    const date = new Date(timestamp);
    const sameYear = date.getFullYear() === new Date().getFullYear();
    return date.toLocaleString(undefined, {
      month: 'short', day: 'numeric',
      ...(sameYear ? {} : { year: 'numeric' }),
      hour: 'numeric', minute: '2-digit'
    });
  }
  function deadReasonText(reason, { active = false } = {}) {
    if (reason === 'removed') {
      return active
        ? 'This library was removed from your Google account in another tab. It still exists online, but this copy can no longer save.'
        : 'A library was removed from your Google account in another tab.';
    }
    if (reason === 'signed-out') {
      return 'You signed out in another tab.';
    }
    if (reason === 'deleted') {
      return active
        ? 'This library was deleted in another tab.'
        : 'A library was deleted in another tab.';
    }
    return 'This library link no longer works — the library may have been deleted.';
  }
  function normalizeDeadReason(reason) {
    return ['deleted', 'removed', 'signed-out'].includes(reason)
      ? reason : 'deleted';
  }

  function savedMap(charts) {
    return new Map(charts.map((chart) => [chart.id, JSON.stringify(chart)]));
  }
  function clearHistory() {
    historyStacks = {};
  }
  // Clearing the active library's history (reload from
  // server) leaves revision tombstones so other tabs adopt
  // the clearing instead of resurrecting their stacks on
  // their next write.
  function clearSharedHistory() {
    for (const stack of Object.values(historyStacks)) {
      stack.undo = [];
      stack.redo = [];
      stack.rev = (stack.rev || 0) + 1;
    }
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
  // This tab's own selection, in session storage so it
  // survives a reload of this tab but no other tab's choices
  // move it: { code, charts: { libraryCode: chartId } }.
  // The shared cache record's activeChartId / activeCode only
  // remember the last library/chart opened anywhere, which
  // is what a fresh tab (no selection stored) opens.
  let tabSelection = { code: null, charts: {}, sharedId: null };
  try {
    const parsed = JSON.parse(window.sessionStorage.getItem(TAB_SELECTION_KEY));
    if (parsed && typeof parsed === 'object') {
      tabSelection = {
        code: parseLibraryCode(parsed.code),
        sharedId: typeof parsed.sharedId === 'string'
          ? parsed.sharedId : null,
        charts: parsed.charts && typeof parsed.charts === 'object'
          ? Object.fromEntries(Object.entries(parsed.charts)
            .filter(([code, chartId]) => parseLibraryCode(code)
              && (typeof chartId === 'string' || chartId === null)))
          : {}
      };
    }
  } catch { /* no stored selection: fresh tab */ }
  let tabSelectionText = null;
  function noteTabSelection() {
    if (appMode === 'collab' && collabSession) {
      tabSelection.sharedId = collabSession.id;
    } else if (appMode !== 'library' || !library) return;
    else {
      tabSelection.code = library.code;
      tabSelection.charts[library.code] = state.activeChartId;
      tabSelection.sharedId = null;
    }
    const text = JSON.stringify(tabSelection);
    if (text === tabSelectionText) return;
    tabSelectionText = text;
    try { window.sessionStorage.setItem(TAB_SELECTION_KEY, text); }
    catch { /* selection just will not survive reload */ }
  }
  function clearTabSelection() {
    tabSelection = { code: null, charts: {}, sharedId: null };
    tabSelectionText = null;
    try { window.sessionStorage.removeItem(TAB_SELECTION_KEY); }
    catch { /* ignore */ }
  }
  // Libraries created in this tab, by code. A created
  // library that is not remembered in this browser may have
  // its magic link nowhere else, so closing the tab warns
  // about it even when nothing is unsaved; a library opened
  // from its link needs no such warning, because the link is
  // already in the user's hands. Session storage keeps the
  // provenance across a reload of this tab, which restores
  // the session-only library too, and ends it with the tab.
  // It is not part of the library record, so no other tab
  // opening the same library inherits it.
  const createdLibraryCodes = new Set();
  try {
    const parsed = JSON.parse(
      window.sessionStorage.getItem(CREATED_LIBRARIES_KEY));
    if (Array.isArray(parsed)) {
      for (const code of parsed) {
        if (parseLibraryCode(code)) createdLibraryCodes.add(code);
      }
    }
  } catch { /* no stored provenance: nothing created here */ }
  function writeCreatedLibraryCodes() {
    try {
      if (createdLibraryCodes.size) {
        window.sessionStorage.setItem(CREATED_LIBRARIES_KEY,
          JSON.stringify([...createdLibraryCodes]));
      } else {
        window.sessionStorage.removeItem(CREATED_LIBRARIES_KEY);
      }
    } catch { /* provenance just will not survive reload */ }
  }
  function noteCreatedLibrary(code) {
    createdLibraryCodes.add(code);
    writeCreatedLibraryCodes();
  }
  function forgetCreatedLibrary(code) {
    if (createdLibraryCodes.delete(code)) writeCreatedLibraryCodes();
  }
  let manageLibraryCode = null; // library Edit library… acts on
  let shareLibraryCode = null; // library Share… acts on
  // Google sign-in (Netlify Identity) only remembers library
  // links; the magic link stays the mechanism underneath.
  let identityUser = null; // { id, email } when signed in
  let identitySession = null; // { accessToken, refreshToken, expiresAt }
  let accountCodes = new Set(); // codes Google remembers for this user
  let accountLibraries = []; // [{ code, name }] as Google remembers them
  let accountSharedEntries = []; // sharing links Google remembers
  let accountSyncInFlight = null;
  let accountRemovalInFlight = null;
  let pendingIdentityAdoption = false;
  let pendingRemoteSignOut = false;
  // The last sign-out marker this tab has seen. Only a marker
  // that changes while the tab is open is a sign-out to
  // mirror; an old marker must not forget a magic-link
  // library opened signed out afterwards.
  let identitySignOutMarker = null;
  try {
    identitySignOutMarker =
      window.localStorage.getItem(IDENTITY_SIGNOUT_KEY);
  } catch { /* storage unavailable */ }
  let collabSession = null; // { id, key, baseUpdatedAt }
  // Shared with me: other people's collaboration links.
  let sharedEntries = new Map(); // collab id -> entry
  let sharedRemoved = new Map(); // collab id -> tombstone
  let sharedKeep = false; // remembered in this browser
  let sharedCacheBase = null; // collection as last read/written
  let browsedSharedId = null; // shared chart targeted in switcher
  // A pending shared chart held while a guest imports another
  // chart: it still joins Shared with me when a library is
  // opened or created, exactly as if the import had not
  // intervened. It rides in the guest session snapshot.
  let heldPendingShared = null;
  let storageReady = false;
  let pendingSaveAfterOpen = false;
  let saveInFlight = false;
  let lastSaveError = null;
  let mode = 'main';
  let printMode = false;
  let editingRowIndex = null;
  let labelPreviewSize = null;
  let selectedColor = '#000000';
  // Undo/redo history is shared state, not per-tab: per-chart
  // stacks travel with the library record (guest/collaboration
  // sessions carry theirs the same way), so tabs showing the
  // same chart agree on undo/redo availability too — edit in
  // one tab, undo in another, redo in a third. An entry holds
  // the affected charts as they were before the change
  // ({ chart, index }, or null for "did not exist"), the chart
  // the user was viewing after it (its stack key), and the
  // chart to view after travelling back. That covers plain
  // edits and chart creation/deletion/import alike.
  let historyStacks = {}; // chartId -> { undo: [entry], redo: [entry] }
  let historySeq = 0;
  let toastTimer = null;
  let toastMeta = null; // e.g. { rememberCode, keep } for a remember toast
  // Cross-tab sync: the library record as last sent to or
  // received from another tab, per code — the shared state
  // both tabs are known to agree on. Unsaved edits mirror
  // live, so editing in either tab continues the same state;
  // a write also carries the hash of the shared state it was
  // based on, so a change that was NOT based on what this tab
  // currently shows (a true simultaneous race, or an edit
  // made here while adoption was deferred) is the only kind
  // that can conflict, and it keeps this tab's work.
  const lastIncomingRecords = new Map();
  const lastSyncBase = new Map(); // code -> { recordHash, basedOn }
  // Hashes of shared states already superseded here: a stale
  // echo of one must not revert a newer state. A genuine
  // revert to an old state is based on the current state,
  // which distinguishes it.
  const sharedRecordHistory = new Map(); // code -> Set of hashes
  const lastOwnRecordHash = new Map(); // code -> hash last written here
  const sharedOrigin = new Map(); // code -> 'own' | 'other' (last shared state)
  let collabSharedOrigin = null;
  const sharedCollabHistory = new Set();
  const SHARED_HISTORY_MAX_ENTRIES = 30;
  function noteSharedRecord(code, text) {
    if (!code || !text) return;
    let set = sharedRecordHistory.get(code);
    if (!set) { set = new Set(); sharedRecordHistory.set(code, set); }
    set.add(recordContentHash(JSON.parse(text)));
    if (set.size > SHARED_HISTORY_MAX_ENTRIES) {
      set.delete(set.values().next().value);
    }
  }
  let lastIncomingCollab = null;
  let lastCollabSyncBase = null; // { stateHash, basedOn }
  let pendingTabSync = null;
  let hashReloadHash = null; // fragment a pasted-link reload is opening
  let guestLibraryOpenInFlight = false;
  let pendingCollabSync = null;
  let tabSyncToastShown = false;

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
    elements.confirmDialog.classList.toggle('confirm-wide',
      Boolean(options.wide));
    const titleNodes = options.title
      ? [Object.assign(document.createElement('strong'), {
        className: 'confirm-title', textContent: options.title
      })] : [];
    elements.confirmDialogMessage.replaceChildren(
      ...titleNodes,
      ...(Array.isArray(message) ? message : [message]));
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
    processPendingTabSync();
    const next = confirmQueue.shift();
    if (next) confirmAction(next.message, next.options).then(next.resolve);
  }
  elements.confirmOkButton.addEventListener('click', () => settleConfirm(true));
  elements.confirmAltButton.addEventListener('click', () => settleConfirm('alt'));
  defineDialog(elements.confirmDialog, {
    closeButtons: [elements.confirmCancelButton],
    dismiss: () => settleConfirm(false),
    escape: 'dismiss-prevent'
  });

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
    processPendingTabSync();
  }
  defineDialog(elements.fileDialog, {
    closeButtons: [elements.fileCancelButton],
    dismiss: closeFileDialog,
    escape: 'dismiss-prevent'
  });
  elements.fileActionButton.addEventListener('click', () => {
    const action = fileDialogAction;
    closeFileDialog();
    if (action) action();
  });
  let textEditSnapshot = null;

  function makeId(prefix = 'id') {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return `${prefix}-${window.crypto.randomUUID()}`;
    }
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function rowsFromCounts(counts) {
    return counts.map((count) => ({
      count, labels: [], labelSize: LIMITS.defaultLabelSize
    }));
  }
  function emptyRows() {
    return rowsFromCounts(
      Array(CHART_DEFAULTS.emptyRowCount).fill(0));
  }
  function defaultRows() {
    return rowsFromCounts([...CHART_DEFAULTS.templateRowCounts]);
  }

  // The template chart a fresh guest visitor lands on.
  // New charts inside a library are untitled and empty
  // instead: eight rows of zero, none straight.
  function createChart(title, { untitled = false } = {}) {
    const chart = {
      id: makeId('chart'),
      title,
      notes: '',
      rows: untitled ? emptyRows() : defaultRows(),
      straightRows: untitled
        ? 0 : CHART_DEFAULTS.templateStraightRows,
      numbering: CHART_DEFAULTS.numbering,
      showStands: CHART_DEFAULTS.showStands,
      colorChairs: CHART_DEFAULTS.colorChairs,
      colorLabels: CHART_DEFAULTS.colorLabels,
      sharedStands: {},
      flip: CHART_DEFAULTS.flip,
      seatSize: CHART_DEFAULTS.seatSize,
      podiumEnabled: CHART_DEFAULTS.podiumEnabled,
      podiumStand: CHART_DEFAULTS.podiumStand,
      slots: {}
    };

    return chart;
  }
  function createTemplateChart() {
    return createChart('New Band/Orchestra Chart');
  }

  function defaultState() {
    const chart = createTemplateChart();
    return { activeChartId: chart.id, charts: [chart] };
  }

  // Total chairs across rows, hidden included: the zero
  // that gates export/share creation and the chairs hint.
  // Visible count is a different number (all-hidden reads
  // 0 in the switcher but still exports).
  function totalChairCount(chart) {
    return chart ? chart.rows.reduce(
      (sum, row) => sum + (row.count || 0), 0) : 0;
  }
  // Rows shown in switcher meta: the span from the first
  // row with chairs to the last, inclusive, so empty rows
  // between content count and empty scaffold rows do not.
  // Parked labels on a zero row do not extend the span.
  function contentRowSpan(chart) {
    if (!chart) return 0;
    let first = -1;
    let last = -1;
    chart.rows.forEach((row, index) => {
      if (row.count > 0) {
        if (first < 0) first = index;
        last = index;
      }
    });
    return first < 0 ? 0 : last - first + 1;
  }

  function validColor(value, fallback) {
    return /^#[0-9a-f]{6}$/i.test(String(value || '')) ? String(value) : fallback;
  }

  function normalizeChart(candidate) {
    if (!candidate || typeof candidate !== 'object') return null;
    const rows = Array.isArray(candidate.rows) && candidate.rows.length
      ? candidate.rows.slice(0, LIMITS.maxRows).map((row) => ({
          count: Core.clampInteger(row && row.count, 0,
            LIMITS.maxChairsPerRow, 0),
          labels: Array.isArray(row && row.labels)
            ? row.labels.slice(0, LIMITS.maxLabelsPerRow)
              .map((label) => String(label).slice(0, LIMITS.maxLabelLength))
            : [],
          labelSize: Number(Core.clamp(
            Number(row && row.labelSize) || LIMITS.defaultLabelSize,
            LIMITS.minLabelSize, LIMITS.maxLabelSize,
            LIMITS.defaultLabelSize).toFixed(2))
        }))
      : emptyRows();

    const validSlotKey = (key, maxColumn) => {
      if (!/^\d+:\d+$/.test(key)) return false;
      const [keyRow, keyColumn] = key.split(':').map(Number);
      return keyRow < LIMITS.maxRows && keyColumn < maxColumn;
    };
    const slots = {};
    if (candidate.slots && typeof candidate.slots === 'object') {
      Object.entries(candidate.slots).forEach(([key, slot]) => {
        if (!validSlotKey(key, LIMITS.maxChairsPerRow)
          || !slot || typeof slot !== 'object') return;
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
      title: String(candidate.title || '')
        .slice(0, LIMITS.maxTitleLength),
      notes: String(candidate.notes || '')
        .slice(0, LIMITS.maxNotesLength),
      rows,
      straightRows: Core.clampInteger(candidate.straightRows, 0, rows.length, 0),
      // A candidate carrying boolean numbering fields
      // instead of the numbering enum resolves to the mode
      // those fields describe.
      numbering: Core.resolveNumbering(candidate),
      showStands: Core.defaultedBoolean(candidate.showStands,
        CHART_DEFAULTS.showStands),
      colorChairs: Core.defaultedBoolean(candidate.colorChairs,
        CHART_DEFAULTS.colorChairs),
      colorLabels: Core.defaultedBoolean(candidate.colorLabels,
        CHART_DEFAULTS.colorLabels),
      sharedStands: candidate.sharedStands && typeof candidate.sharedStands === 'object'
        ? Object.fromEntries(Object.entries(candidate.sharedStands)
            .filter(([key, value]) => validSlotKey(
              key, LIMITS.maxChairsPerRow - 1) && value === true))
        : {},
      flip: Core.defaultedBoolean(candidate.flip,
        CHART_DEFAULTS.flip),
      seatSize: Core.clampInteger(candidate.seatSize,
        LIMITS.minSeatSize, LIMITS.maxSeatSize,
        CHART_DEFAULTS.seatSize),
      // A missing podiumEnabled takes the one default,
      // matching createChart and bgreco import; an explicit
      // field is preserved as it stands.
      podiumEnabled: Core.defaultedBoolean(candidate.podiumEnabled,
        CHART_DEFAULTS.podiumEnabled),
      podiumStand: Core.defaultedBoolean(candidate.podiumStand,
        CHART_DEFAULTS.podiumStand),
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

  function isPristineDefault(chart) {
    const fresh = createTemplateChart();
    return JSON.stringify({ ...chart, id: fresh.id }) === JSON.stringify(fresh);
  }

  // Saving is explicit and per chart: edits live in memory until
  // Save is pressed, and Save/Revert act on the open chart only.
  // Other charts keep their own unsaved state in the background.
  // Compare canonically: a chart restored from the device
  // cache has been through the reference format, so its JSON
  // differs from the saved baseline even when nothing was
  // edited. No baseline is dirty; no chart is dirty unless
  // the caller says a missing chart is simply not dirty
  // (a shared entry with no chart yet).
  function dirtyAgainstBaseline(chart, saved,
    { noChartDirty = true } = {}) {
    if (!chart) return noChartDirty;
    if (!saved) return true;
    try {
      return canonicalChart(chart) !== canonicalChart(JSON.parse(saved));
    } catch {
      return true;
    }
  }
  function chartDirty(chart) {
    return dirtyAgainstBaseline(chart, savedCharts.get(chart.id));
  }

  function isDirty() {
    const chart = activeChart();
    return chart ? chartDirty(chart) : false;
  }

  function anyDirty() {
    return state.charts.some(chartDirty);
  }

  // Dirty check for a chart in a non-active library record: its
  // payload data against its saved baseline, canonically.
  function recordChartDirty(record, item) {
    const saved = record.saved && record.saved[item.id];
    if (!saved) return true;
    return dirtyAgainstBaseline(
      chartFromData(item.data, item.id), saved);
  }
  function recordDirty(record) {
    if (library && record.code === library.code && appMode === 'library') return anyDirty();
    return (record.payload.charts || []).some((item) => recordChartDirty(record, item));
  }
  // Unsaved work anywhere except the chart currently showing:
  // other charts in this library, or any chart in another
  // library or Shared with me.
  function recordDirtyCount(record) {
    return (record.payload.charts || [])
      .filter((item) => recordChartDirty(record, item)).length;
  }
  function otherUnsavedCount() {
    syncActiveRecord();
    syncActiveSharedEntry();
    let count = 0;
    if (appMode === 'library' && library) {
      count += state.charts.filter((chart) =>
        chart.id !== state.activeChartId && chartDirty(chart)).length;
    }
    for (const record of libraries.values()) {
      if (appMode === 'library' && library
        && record.code === library.code) continue;
      count += recordDirtyCount(record);
    }
    count += [...sharedEntries.values()].filter((entry) =>
      !(appMode === 'collab' && collabSession
        && collabSession.id === entry.id)
      && sharedEntryDirty(entry)).length;
    return count;
  }
  function otherUnsaved() {
    return otherUnsavedCount() > 0;
  }
  // Every unsaved chart the badge and Save all count: the
  // background count plus the open chart when it is dirty.
  // A guest chart has nowhere to save to, so it never counts.
  function totalUnsavedCount() {
    return otherUnsavedCount()
      + (appMode !== 'guest' && isDirty() ? 1 : 0);
  }

  function updateSaveUi() {
    const dirty = isDirty();
    elements.saveButton.disabled = !dirty;
    elements.discardButton.disabled = !dirty;
    // Library/collaborator status covers this chart only: a
    // red dot beside black unbolded text. The library name
    // button counts every unsaved chart, this one included.
    // A guest's warning is the banner under the strip,
    // rendered with the other banners.
    const guest = appMode === 'guest';
    elements.saveStatusText.textContent =
      !guest && dirty ? 'Unsaved changes' : '';
    elements.saveStatusDot.hidden = guest || !dirty;
    const unsavedCount = totalUnsavedCount();
    elements.libraryUnsavedNote.textContent =
      `${unsavedCount} unsaved`;
    elements.libraryUnsavedNote.hidden = !(
      (appMode === 'library' || appMode === 'collab')
      && libraries.size && unsavedCount > 0);
    updateSaveAllButton();
    // Title and notes edits update save UI without a full
    // render, so the guest banner follows dirtiness here
    // as well as in the banner renderer.
    if (guest) {
      elements.appBanner.textContent = dirty
        ? 'Export or sync before you close this tab to keep '
          + 'your unsaved changes.' : '';
      elements.appBanner.hidden = !dirty;
    }
    if (storageReady && appMode === 'guest') persistGuestSession();
    if (storageReady && appMode === 'collab') {
      persistCollabSession();
      if (sharedEntries.size || sharedRemoved.size) {
        writeSharedCollection();
      }
    }
    if (storageReady && appMode === 'library') writeLibraryCache();
  }

  async function saveChanges() {
    if (saveInFlight || !isDirty()) return;
    saveInFlight = true;
    try {
      await saveChangesOnce();
    } finally {
      saveInFlight = false;
      processPendingTabSync();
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
  async function revertActiveChart({ confirm = true, quiet = false } = {}) {
    if (!isDirty()) return true;
    const chart = activeChart();
    const saved = savedCharts.get(chart.id);
    const message = saved
      ? `Revert unsaved changes to “${chart.title}” and go back to the last saved version?`
      : `Revert “${chart.title}”? It has never been saved, so this removes it.`;
    if (confirm && !(await confirmAction(message, { confirmLabel: 'Revert' }))) return false;
    if (saved) {
      state.charts = state.charts.map((item) => item.id === chart.id ? JSON.parse(saved) : item);
    } else {
      state.charts = state.charts.filter((item) => item.id !== chart.id);
      if (appMode === 'library' && library) {
        library.entries.delete(chart.id);
        noteImmediateSaveDeletion(library.code, chart.id);
      }
      if (!state.charts.length && appMode !== 'library') {
        // Guest and collaboration sessions always hold one
        // chart; only a library can be empty. The fresh
        // default starts clean, with a baseline, so it does
        // not read as unsaved forever.
        const fresh = createTemplateChart();
        state.charts.push(fresh);
        savedCharts.set(fresh.id, JSON.stringify(fresh));
      }
      state.activeChartId = state.charts.length
        ? state.charts[0].id : null;
      if (appMode === 'library' && library) {
        library.sharedActiveChartId = state.activeChartId;
      }
    }
    if (library) library.otherTabConflict = false;
    if (collabSession) collabSession.otherTabConflict = false;
    // Reverting clears this chart's history (in every tab,
    // via the shared record); other charts' stacks still
    // describe their own contents. Saving keeps history:
    // undo after save is allowed.
    const revertedStack = historyStackFor(historyStacks, chart.id);
    revertedStack.undo = [];
    revertedStack.redo = [];
    revertedStack.rev = (revertedStack.rev || 0) + 1;
    if (appMode === 'collab') {
      // Stamp and write the clean entry, and broadcast the
      // reverted state, so another tab showing this chart
      // mirrors the revert instead of resurrecting the
      // discarded edit through the collection merge.
      touchSharedModified();
      writeSharedCollection();
      persistCollabSession();
    }
    resetMode();
    render();
    if (!quiet) showToast('Changes reverted.');
    return true;
  }
  elements.discardButton.addEventListener('click', () => revertActiveChart());

  function resetMode() {
    mode = 'main';
    editingRowIndex = null;
    labelPreviewSize = null;
  }

  // The open chart, or null in an empty library. A stale
  // activeChartId with charts present falls back to the
  // first chart; zero charts is a valid state with no chart
  // synthesized to fill it.
  function activeChart() {
    return state.charts.find((chart) => chart.id === state.activeChartId)
      || state.charts[0] || null;
  }

  function clone(value) {
    return structuredClone(value);
  }

  // Undo history is bounded so a long session cannot grow
  // storage without limit; the size cap counts JSON
  // characters, a close proxy for bytes that needs no
  // encoding pass on every edit.
  const HISTORY_MAX_ENTRIES = 100;
  const HISTORY_MAX_JSON_CHARS = 256 * 1024;
  function historyStackFor(stacks, chartId) {
    if (!stacks[chartId]) stacks[chartId] = { undo: [], redo: [], rev: 0 };
    return stacks[chartId];
  }
  function historyEntryCount(stacks) {
    return Object.values(stacks).reduce(
      (total, stack) => total + stack.undo.length + stack.redo.length, 0);
  }
  // Global cap across a library's per-chart stacks: oldest
  // entries (by sequence) go first, undo before redo. A single
  // entry larger than the size cap is kept — it is one chart.
  function enforceHistoryCap(stacks) {
    const evictOldest = (kind) => {
      let oldest = null;
      for (const stack of Object.values(stacks)) {
        for (const entry of stack[kind]) {
          if (!oldest || entry.seq < oldest.entry.seq) oldest = { stack, entry };
        }
      }
      if (!oldest) return false;
      const list = oldest.stack[kind];
      list.splice(list.indexOf(oldest.entry), 1);
      return true;
    };
    while (historyEntryCount(stacks) > HISTORY_MAX_ENTRIES) {
      if (!evictOldest('undo') && !evictOldest('redo')) break;
    }
    while (historyEntryCount(stacks) > 1
      && JSON.stringify(stacks).length > HISTORY_MAX_JSON_CHARS) {
      if (!evictOldest('undo') && !evictOldest('redo')) break;
    }
    for (const [chartId, stack] of Object.entries(stacks)) {
      // Empty stacks with a revision stay: they are the
      // tombstone that stops a stale tab resurrecting history
      // another tab cleared (revert, reload).
      if (!stack.undo.length && !stack.redo.length && !stack.rev) {
        delete stacks[chartId];
      }
    }
    return stacks;
  }
  // Validate history arriving from storage or another tab.
  // Deep mode normalizes every snapshot chart; shallow mode
  // (cache-file reads on every write) only checks shape and
  // caps, and snapshots are normalized when travelled to.
  function sanitizeHistory(raw, { deep = true } = {}) {
    const stacks = {};
    if (!raw || typeof raw !== 'object') return stacks;
    for (const [chartId, stack] of Object.entries(raw)) {
      if (!stack || typeof stack !== 'object') continue;
      const clean = {
        undo: [], redo: [],
        rev: Number.isFinite(stack.rev) ? stack.rev : 0
      };
      for (const kind of ['undo', 'redo']) {
        for (const entry of Array.isArray(stack[kind]) ? stack[kind] : []) {
          // A null view is the empty library: deleting the
          // last chart lands there, and undoing from there
          // lands back on the chart.
          if (!entry || !(typeof entry.view === 'string' || entry.view === null)
            || !(typeof entry.resultView === 'string' || entry.resultView === null)
            || !entry.charts || typeof entry.charts !== 'object') continue;
          const charts = {};
          let valid = true;
          for (const [id, item] of Object.entries(entry.charts)) {
            if (item === null) { charts[id] = null; continue; }
            if (!item || typeof item !== 'object' || !item.chart
              || typeof item.chart !== 'object') { valid = false; break; }
            // Re-canonicalize after normalizing: snapshots are
            // stored canonical, and an adopted stack must hash
            // identically to the originator's or echo/divergence
            // detection sees a different shared state.
            const normalized = deep
              ? normalizeChart({ ...item.chart, id }) : item.chart;
            if (!normalized) { valid = false; break; }
            const chart = deep
              ? JSON.parse(canonicalChart(normalized)) : normalized;
            charts[id] = {
              chart,
              index: Number.isInteger(item.index) ? item.index : 0
            };
          }
          if (!valid || !Object.keys(charts).length) continue;
          clean[kind].push({
            seq: Number.isFinite(entry.seq) ? entry.seq : 0,
            view: entry.view, resultView: entry.resultView, charts
          });
        }
      }
      if (clean.undo.length || clean.redo.length || clean.rev) {
        stacks[chartId] = clean;
      }
    }
    enforceHistoryCap(stacks);
    for (const stack of Object.values(stacks)) {
      for (const entry of [...stack.undo, ...stack.redo]) {
        if (entry.seq > historySeq) historySeq = entry.seq;
      }
    }
    return stacks;
  }
  function restoreHistory(raw) {
    historyStacks = sanitizeHistory(raw);
  }
  // Collaboration tabs each key the shared chart by their own
  // id; history arriving from another such tab is re-keyed to
  // this tab's id (single chart, so all stacks merge into one).
  function rekeyHistory(raw, chartId) {
    const stacks = sanitizeHistory(raw);
    const merged = { undo: [], redo: [], rev: 0 };
    for (const stack of Object.values(stacks)) {
      for (const kind of ['undo', 'redo']) {
        for (const entry of stack[kind]) {
          const charts = {};
          for (const item of Object.values(entry.charts)) {
            charts[chartId] = item
              ? { chart: { ...item.chart, id: chartId }, index: item.index }
              : null;
          }
          merged[kind].push({
            seq: entry.seq, view: chartId, resultView: chartId, charts
          });
        }
      }
    }
    for (const stack of Object.values(stacks)) {
      merged.rev = Math.max(merged.rev, stack.rev || 0);
    }
    merged.undo.sort((a, b) => a.seq - b.seq);
    merged.redo.sort((a, b) => a.seq - b.seq);
    return enforceHistoryCap(
      merged.undo.length || merged.redo.length || merged.rev
        ? { [chartId]: merged } : {});
  }
  function mergeHistoryStacks(base, ours, stored) {
    const stacks = {};
    const ids = new Set([
      ...Object.keys(base || {}), ...Object.keys(ours || {}),
      ...Object.keys(stored || {})
    ]);
    for (const id of ids) {
      const b = base && base[id]; const o = ours && ours[id];
      const t = stored && stored[id];
      const pick = threeWay(
        JSON.stringify(b || null), JSON.stringify(o || null),
        JSON.stringify(t || null));
      let chosen;
      if (pick !== undefined) {
        chosen = pick ? JSON.parse(pick) : null;
      } else {
        // Both tabs changed this chart's history since the
        // base (one may just be writing back an adopted
        // record while the other edits again): the higher
        // revision is the newer stack. Equal revisions with
        // different contents are a true race; the writer wins,
        // matching the chart-content merge.
        chosen = ((t && t.rev) || 0) > ((o && o.rev) || 0) ? t : o;
      }
      if (chosen) stacks[id] = chosen;
    }
    return enforceHistoryCap(stacks);
  }
  // Affected charts between two states, as they were before.
  function historyDiff(before, after) {
    const beforeById = new Map(before.charts.map((chart, index) => [chart.id, { chart, index }]));
    const afterById = new Map(after.charts.map((chart) => [chart.id, chart]));
    const charts = {};
    for (const [id, item] of beforeById) {
      const next = afterById.get(id);
      if (!next || canonicalChart(item.chart) !== canonicalChart(next)) {
        // Canonical form strips a default slot per chair;
        // snapshots would otherwise be kilobytes each.
        charts[id] = {
          chart: JSON.parse(canonicalChart(item.chart)), index: item.index
        };
      }
    }
    for (const id of afterById.keys()) {
      if (!beforeById.has(id)) charts[id] = null;
    }
    return charts;
  }
  // History stacks are keyed by the chart being viewed after
  // a change; the empty library views no chart, so its stack
  // (delete-last recovery) keys under this sentinel instead.
  const NO_CHART_STACK = '__no-chart__';
  const historyStackKey = (chartId) => chartId || NO_CHART_STACK;
  function pushHistoryEntry(stacks, view, resultView, charts) {
    if (!Object.keys(charts).length) return false;
    historySeq += 1;
    const stack = historyStackFor(stacks, historyStackKey(view));
    stack.undo.push({ seq: historySeq, view, resultView, charts });
    stack.rev = (stack.rev || 0) + 1;
    // A new change invalidates redo for the viewed chart and
    // every chart it touched; other charts' redo snapshots
    // still describe their own unchanged contents.
    for (const id of [view, ...Object.keys(charts)]) {
      if (stacks[id] && stacks[id].redo.length) {
        stacks[id].redo = [];
        stacks[id].rev = (stacks[id].rev || 0) + 1;
      }
    }
    enforceHistoryCap(stacks);
    return true;
  }
  // The single undo entry point. Every undoable change —
  // active-chart edits, imports/loads, text edits, and
  // add/delete in a browsed library — describes itself as a
  // before/after pair of chart-list states, and transact
  // diffs them into one per-chart history entry. New chart
  // operations (however exotic their contents) only need to
  // produce the after state; they do not push history
  // themselves. Returns false when nothing actually changed,
  // so no entry is pushed and redo survives.
  function transact(before, after, stacks = historyStacks) {
    return pushHistoryEntry(stacks,
      after.activeChartId, before.activeChartId,
      historyDiff(before, after));
  }
  // A library record as a chart-list state, for transact.
  function recordState(record, activeChartId = record.payload.activeChartId) {
    return {
      activeChartId,
      charts: (record.payload.charts || [])
        .map((item) => chartFromData(item.data, item.id))
        .filter(Boolean)
    };
  }

  // Canonical form for change detection: a slot holding only
  // defaults (created by painting a chair its current color, say)
  // is not a change, and neither is a false shared-stand entry.
  function canonicalChart(chart) {
    const copy = clone(chart);
    // A baseline carrying three numbering booleans where
    // the live chart carries one enum value canonicalizes
    // to the enum, so the shape difference alone is never
    // an unsaved change. Boolean defaults likewise:
    // a missing field and its default are the same chart.
    copy.numbering = Core.resolveNumbering(copy);
    delete copy.showNumbers;
    delete copy.restartNumbers;
    delete copy.rowLetters;
    for (const field of ['showStands', 'colorChairs',
      'colorLabels', 'flip', 'podiumEnabled', 'podiumStand']) {
      copy[field] = Core.defaultedBoolean(copy[field],
        CHART_DEFAULTS[field]);
    }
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
      if (!row.labels.length) row.labelSize = LIMITS.defaultLabelSize;
    });
    // Field order is part of the canonical string, and a
    // baseline can carry `numbering` in a different position
    // than a live chart. Rebuild in normalizeChart's field
    // order so the two compare equal; unknown fields keep
    // their relative order after these.
    const fieldOrder = ['id', 'title', 'notes', 'rows',
      'straightRows', 'numbering', 'showStands', 'colorChairs',
      'colorLabels', 'sharedStands', 'flip', 'seatSize',
      'podiumEnabled', 'podiumStand', 'slots'];
    const ordered = {};
    for (const field of fieldOrder) {
      if (field in copy) ordered[field] = copy[field];
    }
    for (const field of Object.keys(copy)) {
      if (!(field in ordered)) ordered[field] = copy[field];
    }
    return JSON.stringify(ordered);
  }

  function canonicalState(value) {
    const copy = clone(value);
    copy.charts = copy.charts.map((chart) => JSON.parse(canonicalChart(chart)));
    return JSON.stringify(copy);
  }

  function touchLibraryModified(chartIds = [], when = nowIso()) {
    if (appMode === 'collab') {
      touchSharedModified(when);
      return;
    }
    if (appMode !== 'library' || !library) return;
    library.modifiedAt = when;
    for (const id of chartIds) {
      const entry = library.entries.get(id)
        || { collab: null, collabUpdatedAt: null, modifiedAt: null };
      entry.modifiedAt = when;
      library.entries.set(id, entry);
    }
  }
  function touchRecordModified(record, chartIds = [], when = nowIso()) {
    if (!record) return;
    record.modifiedAt = when;
    if (record.payload) record.payload.modifiedAt = when;
    for (const item of (record.payload && record.payload.charts) || []) {
      if (chartIds.includes(item.id)) item.modifiedAt = when;
    }
    if (library && record.code === library.code) {
      touchLibraryModified(chartIds, when);
    }
  }

  // Returns false when the mutator changed nothing: no undo entry
  // is pushed and redo survives. The success message is then
  // replaced by noOpMessage, if one was given.
  function commit(mutator, message, noOpMessage) {
    if (!activeChart()) return false;
    const before = clone(state);
    mutator(activeChart());
    if (canonicalState(before) === canonicalState(state)) {
      state = before;
      updateSaveUi();
      render();
      if (noOpMessage) showToast(noOpMessage);
      return false;
    }
    transact(before, state);
    touchLibraryModified([state.activeChartId]);
    render();
    if (message) showToast(message);
    return true;
  }

  // Chart creation passes recordHistory: false — creation
  // skips the undo stack, so later edits undo back to the
  // creation state and stop there. Deletion and edits keep
  // their entries.
  function replaceState(nextState, message, { recordHistory = true } = {}) {
    if (appMode === 'library' && library
      && nextState.activeChartId !== state.activeChartId) {
      library.sharedActiveChartId = nextState.activeChartId;
    }
    const beforeState = clone(state);
    if (recordHistory) transact(beforeState, nextState);
    touchLibraryModified(Object.keys(historyDiff(beforeState, nextState))
      .filter((id) => nextState.charts.some((chart) => chart.id === id)));
    state = nextState;
    resetMode();
    render();
    if (message) showToast(message);
  }

  function travelHistory(kind, doneMessage) {
    if (mode === 'labels') {
      showToast('Finish or cancel label editing before undoing.');
      return;
    }
    const stack = historyStacks[historyStackKey(state.activeChartId)];
    const entry = stack && stack[kind][stack[kind].length - 1];
    if (!entry) return;
    stack[kind].pop();
    stack.rev = (stack.rev || 0) + 1;
    // The opposite entry captures the affected charts as they
    // stand now, keyed by the chart this travel lands on, so
    // redo/undo is available exactly where the user ends up.
    const oppositeCharts = {};
    for (const id of Object.keys(entry.charts)) {
      const index = state.charts.findIndex((chart) => chart.id === id);
      oppositeCharts[id] = index === -1 ? null
        : { chart: JSON.parse(canonicalChart(state.charts[index])), index };
    }
    historySeq += 1;
    const oppositeStack = historyStackFor(
      historyStacks, historyStackKey(entry.resultView));
    oppositeStack[kind === 'undo' ? 'redo' : 'undo'].push({
      seq: historySeq, view: entry.resultView,
      resultView: entry.view, charts: oppositeCharts
    });
    oppositeStack.rev = (oppositeStack.rev || 0) + 1;
    const previousActiveId = state.activeChartId;
    let charts = [...state.charts];
    for (const [id, item] of Object.entries(entry.charts)) {
      charts = charts.filter((chart) => chart.id !== id);
      if (item) {
        const chart = normalizeChart({ ...clone(item.chart), id });
        if (chart) {
          charts.splice(Math.max(0, Math.min(item.index, charts.length)), 0, chart);
          if (appMode === 'library' && library && !library.entries.has(id)) {
            library.entries.set(id, { collab: null, collabUpdatedAt: null, modifiedAt: null });
          }
        }
      }
    }
    // Travelling can land on the empty library (redoing a
    // delete-last); no chart is synthesized to fill it.
    const activeChartId = charts.some((chart) => chart.id === entry.resultView)
      ? entry.resultView
      : entry.resultView === null && !charts.length ? null
        : charts.some((chart) => chart.id === entry.view)
          ? entry.view : (charts[0] && charts[0].id) || null;
    state = { activeChartId, charts };
    if (appMode === 'library' && library
      && activeChartId !== previousActiveId) {
      library.sharedActiveChartId = activeChartId;
    }
    enforceHistoryCap(historyStacks);
    const previousMode = mode;
    mode = previousMode === 'colors' && activeChartId === previousActiveId
      ? 'colors' : 'main';
    editingRowIndex = null;
    labelPreviewSize = null;
    touchLibraryModified(Object.keys(entry.charts)
      .filter((id) => charts.some((chart) => chart.id === id)));
    render();
    showToast(doneMessage);
  }
  function undo() { travelHistory('undo', 'Undone.'); }
  function redo() { travelHistory('redo', 'Redone.'); }

  const TOAST_MS = 5000;
  // A toast raised while a modal dialog is open would sit
  // behind it and expire unseen, so it queues instead: its
  // display time starts only once no dialog is open, and
  // queued toasts show in the order they were raised.
  const toastQueue = [];
  function displayToast(message, meta) {
    toastMeta = meta;
    elements.toast.textContent = message;
    elements.toast.classList.add('visible');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      elements.toast.classList.remove('visible');
      toastMeta = null;
      toastTimer = null;
      flushToastQueue();
    }, TOAST_MS);
  }
  function flushToastQueue() {
    if (toastTimer || !toastQueue.length) return;
    if (document.querySelector('dialog[open]')) return;
    const next = toastQueue.shift();
    displayToast(next.message, next.meta);
  }
  function showToast(message, meta = null) {
    if (document.querySelector('dialog[open]')) {
      // A queued toast the same as the one before it, or a
      // remember toast superseding an earlier one for the
      // same library, replaces it in place rather than
      // replaying stale news after the dialog closes.
      const last = toastQueue[toastQueue.length - 1];
      if (last && last.message === message) return;
      const stale = meta && meta.rememberCode
        ? toastQueue.findIndex((entry) => entry.meta
          && entry.meta.rememberCode === meta.rememberCode)
        : -1;
      if (stale >= 0) toastQueue[stale] = { message, meta };
      else toastQueue.push({ message, meta });
      return;
    }
    displayToast(message, meta);
  }
  document.addEventListener('close', () => {
    window.setTimeout(flushToastQueue, 0);
  }, true);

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
    focusDataRow(elements.chartSvg, 'focus-id', focusId,
      { preventScroll: true });
  }
  function dataRow(root, attribute, value) {
    return root.querySelector(`[data-${attribute}="${value}"]`);
  }
  function focusDataRow(root, attribute, value, options) {
    const row = dataRow(root, attribute, value);
    if (row) row.focus(options);
  }
  function focusSelectedRow(root, selector) {
    const row = root.querySelector(selector);
    if (row) row.focus();
  }

  function updateDocumentTitle(chart) {
    if (!chart) {
      // Empty library: the library name alone is the title.
      document.title = appMode === 'library' && library
        ? library.name : 'Band/Orchestra Seating Chart';
      return;
    }
    document.title = appMode === 'library' && library
      ? `${chart.title || 'Untitled chart'} · ${library.name}`
      : appMode === 'collab' && sharedEntries.has(collabSession?.id)
        ? `${chart.title || 'Untitled chart'} · Shared with me`
        : `${chart.title || 'Untitled chart'} · Band/Orchestra Seating Chart`;
  }

  let emptyStateShown = false;
  function render() {
    noteTabSelection();
    const focusId = focusedChartElementId();
    updateSaveUi();
    const chart = activeChart();
    const empty = !chart;
    if (chart) {
      elements.paintOutline.checked = chart.colorChairs;
      elements.paintLabel.checked = chart.colorLabels;
    }
    elements.noChartMode.hidden = !empty;
    elements.mainMode.hidden = empty || mode === 'labels' || mode === 'colors';
    elements.labelMode.hidden = empty || mode !== 'labels';
    elements.colorMode.hidden = empty || mode !== 'colors';
    elements.emptyLibraryState.hidden = !empty;
    elements.chartSvg.toggleAttribute('hidden', empty);
    elements.printedTitle.hidden = empty;
    elements.notesCard.hidden = empty;
    if (mode === 'url') openDialog(elements.urlDialog);
    else closeDialog(elements.urlDialog);
    renderMainControls(chart);
    renderHeader(chart);
    if (chart) renderChart(chart);
    const history = historyStacks[historyStackKey(state.activeChartId)];
    elements.undoButton.disabled = !(history && history.undo.length);
    elements.redoButton.disabled = !(history && history.redo.length);
    updateDocumentTitle(chart);
    renderAppChrome();
    restoreChartFocus(focusId);
    if (empty && !emptyStateShown
      && !document.querySelector('dialog[open]')) {
      const focused = document.activeElement;
      if (!focused || focused === document.body
        || focused.closest('[hidden]')) {
        elements.emptyNewChartButton.focus();
      }
    }
    emptyStateShown = empty;
  }

  // Top-strip cards and the state banner follow the storage mode.
  // Guests hold one chart; the sync card is where everything that
  // touches the server lives.
  function renderAppChrome() {
    const dead = appMode === 'library' && library && library.dead;
    // The Sync card always shows. With a library known, its
    // top button is the switcher — a library name, or
    // "Shared with me" while a shared chart is open. A guest
    // with no library gets Open/Create instead, plus Copy
    // sharing link below while a shared chart is open.
    const showSwitcher = libraries.size > 0
      && (appMode === 'library' || appMode === 'collab');
    elements.chartLibraryButton.hidden = !showSwitcher;
    // Import and Save link… stay available on a shared chart:
    // importing switches to the imported chart (it never
    // overwrites the shared one), and a snapshot is just a
    // copy of what is on screen. Make your own copy… lives
    // in the banner only.
    elements.importButton.disabled = false;
    elements.importBgrecoUrlButton.disabled = false;
    const empty = !activeChart();
    const zeroChairs = !empty && totalChairCount(activeChart()) === 0;
    elements.controlsSlot.classList.toggle('guest-slot', appMode === 'guest');
    elements.controlsSlot.classList.toggle('empty-slot', empty);
    // Guests preserve work via Export or Sync directly; a Save
    // button would only open a menu of those same options.
    // Ctrl/Cmd+S opens that dialog as a keyboard courtesy.
    // Revert is hidden too: a guest chart was never saved, so
    // reverting just discards it. Undo covers start-over. An
    // empty library likewise has nothing to save or revert:
    // the slot shows undo/redo only, and Export and Share
    // access stay visible but disabled.
    elements.saveButton.hidden = appMode === 'guest' || empty;
    elements.discardButton.hidden = appMode === 'guest' || empty;
    // Nothing to export from a zero-chair chart (or an
    // empty library): the whole Export card disables.
    // Import, Save, and Revert stay live at zero.
    for (const button of [elements.exportButton,
      elements.saveLinkButton, elements.downloadPdfButton,
      elements.printButton]) {
      button.disabled = empty || zeroChairs;
    }
    // The guest keep/stay dialogs' data-file route is an
    // export too; Create/Open library stay available.
    elements.guestSaveFileButton.disabled = zeroChairs;
    elements.stayFileButton.disabled = zeroChairs;
    elements.loadLibraryButton.hidden = !(appMode === 'guest'
      || (appMode === 'collab' && !libraries.size));
    // SVG elements do not reflect the hidden property to the
    // attribute, so toggle the attribute itself.
    const showingShared = appMode === 'collab'
      && collabSession && sharedEntries.has(collabSession.id);
    elements.libraryGoogleIcon.toggleAttribute('hidden',
      !identityUser || showingShared);
    elements.libraryPeopleIcon.toggleAttribute('hidden', !showingShared);
    elements.chartLibraryButton.querySelector('.book-icon')
      .toggleAttribute('hidden', Boolean(identityUser) || showingShared);
    elements.savedWithGoogleBadge.hidden = !identityUser;
    // The badge is the signed-in email alone, ellipsized in
    // the header with the full address as its tooltip.
    const email = identityUser && identityUser.email
      ? identityUser.email : '';
    elements.savedWithGoogleEmail.textContent = email;
    elements.savedWithGoogleBadge.title = email;
    elements.savedWithGoogleBadge.setAttribute('aria-label',
      email ? `Signed in as ${email}` : 'Signed in with Google');
    updateSaveAllButton();
    elements.librarySignInButton.hidden = Boolean(identityUser);
    elements.librarySignOutButton.hidden = !identityUser;
    // Signing in in another tab moots the explanation.
    if (identityUser && elements.signInDialog.open) {
      closeDialog(elements.signInDialog);
    }
    // An Open dialog left up while sign-in state changes in
    // another tab follows the new state too.
    if (elements.loadLibraryDialog.open) refreshLoadLibraryDialog();
    elements.saveLibraryButton.hidden = !(appMode === 'guest'
      || (appMode === 'collab' && !libraries.size));
    if (showingShared) {
      elements.libraryNameLabel.textContent = 'Shared with me';
      const unsaved = totalUnsavedCount();
      elements.chartLibraryButton.setAttribute('aria-label',
        `Shared with me ▾${unsaved ? `, ${unsaved} unsaved chart${unsaved === 1 ? '' : 's'}` : ''}`);
      elements.chartLibraryButton.title = unsaved
        ? `${unsaved} unsaved chart${unsaved === 1 ? '' : 's'}` : '';
    } else if (appMode === 'collab' && libraries.size) {
      // A shared chart not in the collection (the owner's
      // own link, or removed elsewhere with unsaved work):
      // the switcher still opens, browsed to a library.
      const record = libraries.get(browsedLibraryCode)
        || [...libraries.values()][0];
      elements.libraryNameLabel.textContent =
        record.payload.name || 'My charts';
      elements.chartLibraryButton.setAttribute('aria-label',
        `${record.payload.name || 'My charts'} ▾`);
      elements.chartLibraryButton.title = '';
    } else if (appMode === 'library' && library) {
      elements.libraryNameLabel.textContent = library.name;
      const unsaved = totalUnsavedCount();
      const libraryLabel = `${library.name} ▾${unsaved ? `, ${unsaved} unsaved chart${unsaved === 1 ? '' : 's'}` : ''}`;
      elements.chartLibraryButton.setAttribute('aria-label', libraryLabel);
      elements.chartLibraryButton.title = unsaved
        ? `${unsaved} unsaved chart${unsaved === 1 ? '' : 's'}`
        : identityUser && identityUser.email
          ? `Signed in as ${identityUser.email}` : '';
    }
    if (appMode === 'collab') {
      // In place of Share access: the sharing link itself,
      // never the yellow shared-access treatment. It opens
      // the collaborator form of the Share access dialog.
      elements.getCollabLinkButton.disabled = false;
      elements.getCollabLinkLabel.textContent = 'Sharing link…';
      elements.getCollabLinkButton.classList.remove('shared-active');
      elements.getCollabLinkButton.classList.add('people-active');
      elements.getCollabLinkButton.setAttribute('aria-label',
        'Sharing link… Everyone with the link can edit.');
    } else {
      const shared = appMode === 'library' && !dead
        && library.entries.get(state.activeChartId)?.collab;
      // No new sharing link at zero chairs, but an existing
      // one stays manageable: Shared access… (link, stop
      // sharing) is always functional once a link exists.
      elements.getCollabLinkButton.disabled =
        appMode !== 'library' || dead || empty
        || (zeroChairs && !shared);
      elements.getCollabLinkLabel.textContent = shared
        ? 'Shared access…' : 'Share access…';
      elements.getCollabLinkButton.classList.remove('people-active');
      elements.getCollabLinkButton.classList.toggle('shared-active', Boolean(shared));
      if (shared) {
        elements.getCollabLinkButton.setAttribute('aria-label',
          'Shared access… Everyone with the link can edit.');
      } else {
        elements.getCollabLinkButton.removeAttribute('aria-label');
      }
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
    if (empty) {
      // The empty state speaks for itself; no banner.
      banner.hidden = true;
    } else if (appMode === 'guest' && isDirty()) {
      banner.textContent = 'Export or sync before you close '
        + 'this tab to keep your unsaved changes.';
      banner.hidden = false;
    } else if (appMode === 'collab' && collabSession && collabSession.ownerChartId) {
      banner.append(document.createTextNode(
        'This is your chart. Saved changes are visible to everyone with the link. '));
      addButton('Open in my library…', () => openOwnLibrary());
      banner.hidden = false;
    } else if (appMode === 'collab' && collabSession && collabSession.dead) {
      banner.append(document.createTextNode(
        'This sharing link no longer works. '));
      addButton('Make your own copy…', () => openMakeCopyDialog());
      const entry = sharedEntries.get(collabSession.id);
      if (entry) {
        banner.append(document.createTextNode(' '));
        addButton('Remove…', () => openRemoveSharedDialog(entry));
      }
      banner.hidden = false;
    } else if (appMode === 'collab') {
      banner.append(document.createTextNode(
        'You’re editing someone else’s chart. Saved changes are visible to everyone with the link. '));
      addButton('Make your own copy…', () => openMakeCopyDialog());
      if (collabSession.otherTabConflict) {
        banner.append(document.createTextNode(
          ' This chart also changed in another tab; your unsaved changes here are kept, and saving may ask which version to keep.'));
      }
      banner.hidden = false;
    } else if (dead) {
      banner.append(document.createTextNode(
        `${deadReasonText(library.deadReason, { active: true })} `));
      addButton('Open library…', () => openLoadLibraryDialog());
      banner.append(document.createTextNode(' with a library link; your charts here will merge into it.'));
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
    } else if (appMode === 'library' && library && library.otherTabConflict) {
      banner.textContent = 'This chart changed in another tab. Your unsaved changes here are kept — saving may ask which version to keep.';
      banner.hidden = false;
    } else if (appMode === 'library' && library && library.offline) {
      banner.textContent = 'Couldn’t reach the server — showing the copy from this browser. Saves will retry.';
      banner.hidden = false;
    } else {
      banner.hidden = true;
    }
  }


  // ---- Library switcher (two panels) ----
  // Browsing libraries is not switching: the left list
  // chooses which library's charts the right panel shows.
  // A single click (or Enter) on a chart opens it — switching
  // library too if it was only being browsed — and the panel
  // stays open with the new current library/chart shown.
  // Arrow keys only move the focus/Duplicate/Delete target. Unsaved work is preserved
  // per library in its cache record either way.
  function browsedRecord() {
    syncActiveRecord();
    if (browsedLibraryCode === SHARED_BROWSED) return null;
    return libraries.get(browsedLibraryCode)
      || (library && libraries.get(library.code))
      || [...libraries.values()][0] || null;
  }
  function browsedCharts(record) {
    if (!record) return [];
    if (appMode === 'library' && library && record.code === library.code) {
      return state.charts.map((chart) => ({
        chart,
        collab: library.entries.get(chart.id)?.collab || null,
        modifiedAt: library.entries.get(chart.id)?.modifiedAt || null,
        dirty: chartDirty(chart)
      }));
    }
    return (record.payload.charts || []).map((item) => ({
      chart: chartFromData(item.data, item.id),
      collab: item.collab || null,
      modifiedAt: item.modifiedAt || null,
      dirty: recordChartDirty(record, item)
    })).filter((entry) => entry.chart);
  }
  // The name text truncates; the red unsaved dot is a
  // separate flex item, so a long name can never push it
  // out of the row or clip it away. An unsaved name is
  // bold as well as dotted.
  function nameWithUnsavedDot(label, dirty) {
    const name = document.createElement('span');
    name.className = `chart-file-name${dirty ? ' unsaved-name' : ''}`;
    const text = document.createElement('span');
    text.className = 'chart-file-name-text';
    text.textContent = label;
    name.append(text);
    if (dirty) {
      const dot = document.createElement('span');
      dot.className = 'unsaved-dot';
      dot.setAttribute('aria-hidden', 'true');
      name.append(dot);
    }
    return name;
  }
  function renderLibraryPanel() {
    if (!libraries.size
      || (appMode !== 'library' && appMode !== 'collab')) return;
    // Rebuilding the rows must not drop keyboard focus
    // (e.g. an async refresh landing after a click).
    const focused = document.activeElement;
    const focusChartId = focused && elements.chartLibrary.contains(focused)
      ? focused.dataset.chartId : null;
    const focusLibraryCode = focused
      && (elements.libraryList.contains(focused)
        || elements.sharedLibraryArea.contains(focused))
      && !focused.classList.contains('library-remember-checkbox')
      ? focused.dataset.libraryCode : null;
    syncActiveState();
    const browsingShared = browsedLibraryCode === SHARED_BROWSED
      && sharedEntries.size > 0;
    if (!browsingShared && !libraries.has(browsedLibraryCode)) {
      browsedLibraryCode = appMode === 'library' && library
        ? library.code : [...libraries.keys()][0];
    }
    const record = browsingShared ? null : browsedRecord();
    const charts = browsingShared ? [] : browsedCharts(record);
    if (browsingShared) {
      if (!sharedEntries.has(browsedSharedId)) {
        browsedSharedId = appMode === 'collab' && collabSession
          && sharedEntries.has(collabSession.id)
          ? collabSession.id
          : [...sharedEntries.keys()][0] || null;
      }
      browsedChartId = browsedSharedId
        ? sharedChartId(browsedSharedId) : null;
    } else if (!charts.some((entry) => entry.chart.id === browsedChartId)) {
      browsedChartId = (appMode === 'library' && library
        && record.code === library.code
        ? state.activeChartId
        : (record.payload.activeChartId && charts.some((e) => e.chart.id === record.payload.activeChartId)
          ? record.payload.activeChartId : (charts[0] && charts[0].chart.id))) || null;
    }
    // Libraries and Shared with me are two collections in
    // one switcher, so they render through the same row
    // builders; only their descriptors differ (a real
    // library has Edit/Share and a dead-link state, Shared
    // with me has a people icon and no owner actions).
    const peopleIcon = () =>
      elements.getCollabLinkButton
        .querySelector('.people-icon').cloneNode(true);
    const shareIcon = () =>
      elements.getCollabLinkButton
        .querySelector('.share-icon').cloneNode(true);
    const rememberControl = (collection) => {
      const remember = document.createElement('input');
      remember.type = 'checkbox';
      remember.className = 'library-remember-checkbox';
      remember.checked = Boolean(collection.keep);
      remember.setAttribute('aria-label',
        `Remember in browser: ${collection.name}`);
      remember.addEventListener('click',
        (event) => event.stopPropagation());
      remember.addEventListener('change', () => {
        collection.onRemember(remember.checked);
        renderLibraryPanel();
        const box = (collection.code === SHARED_BROWSED
          ? elements.sharedLibraryArea : elements.libraryList)
          .querySelector('.library-remember-checkbox');
        if (box) box.focus();
        // Unchecking a library opens its warning instead of
        // the toast: the magic link is the thing to act on,
        // and the warning already says what the toast would.
        // Checking, and unchecking Shared with me (whose
        // sharing links are already in the user's hands),
        // keep the toast.
        if (!remember.checked && collection.onUnremember) {
          collection.onUnremember();
          return;
        }
        showToast(remember.checked
          ? `“${collection.name}” will be remembered in this browser.`
          : `“${collection.name}” will not be remembered in this browser.`,
        collection.toastMeta
          ? { ...collection.toastMeta, keep: remember.checked }
          : undefined);
      });
      const metaState = document.createElement('span');
      metaState.textContent = 'Remember in browser'
        + (collection.deadLabel ? ` · ${collection.deadLabel}` : '');
      const control = document.createElement('span');
      control.className = 'library-remember-control';
      control.append(remember, metaState);
      return control;
    };
    const collectionRow = (collection) => {
      const selected = collection.code === browsedLibraryCode;
      const row = document.createElement('div');
      row.className = `chart-file library-file${collection.className || ''}${selected ? ' selected' : ''}${collection.current ? ' current' : ''}`;
      row.dataset.libraryCode = collection.code;
      row.tabIndex = 0;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(selected));
      if (collection.current) row.setAttribute('aria-current', 'true');
      const text = document.createElement('span');
      text.className = 'chart-file-text';
      const name = nameWithUnsavedDot(
        collection.name, collection.dirty);
      const meta = document.createElement('span');
      meta.className = 'chart-file-meta library-file-meta';
      const modified = formatModified(collection.modifiedAt);
      const metaPrefix = document.createElement('span');
      metaPrefix.className = 'library-meta-prefix';
      metaPrefix.textContent =
        `${collection.count} chart${collection.count === 1 ? '' : 's'}`
        + (modified ? ` · ${modified}` : '');
      meta.append(metaPrefix);
      if (identityUser) {
        if (collection.deadLabel) {
          const deadState = document.createElement('span');
          deadState.textContent = ` · ${collection.deadLabel}`;
          meta.append(deadState);
        }
      } else {
        meta.append(rememberControl(collection));
      }
      text.append(name, meta);
      if (collection.icon) {
        const icon = document.createElement('span');
        icon.className = 'chart-file-icon';
        icon.setAttribute('aria-hidden', 'true');
        icon.append(collection.icon);
        row.append(icon);
      }
      row.append(text);
      if (selected && collection.actions) {
        const actions = document.createElement('span');
        actions.className = 'library-row-actions';
        for (const action of collection.actions) {
          const button = document.createElement('button');
          button.type = 'button';
          button.textContent = action.label;
          button.setAttribute('aria-label', action.ariaLabel);
          button.addEventListener('click', (event) => {
            event.stopPropagation();
            action.onClick();
          });
          actions.append(button);
        }
        row.append(actions);
      }
      row.setAttribute('aria-label',
        `${collection.name}${collection.current ? ', current library' : ''}${collection.dirty ? ', unsaved changes' : ''}${modified ? `, modified ${modified}` : ''}${identityUser ? '' : collection.keep ? ', remember in browser' : ', do not remember in browser'}`);
      row.addEventListener('click', () => {
        browsedLibraryCode = collection.code;
        browsedChartId = null;
        renderLibraryPanel();
        focusSelectedRow(collection.code === SHARED_BROWSED
          ? elements.sharedLibraryArea : elements.libraryList,
          '.library-file.selected');
      });
      return row;
    };
    const collections = [...libraries.values()].map((item) => ({
      code: item.code,
      name: item.payload.name || 'My charts',
      dirty: recordDirty(item),
      count: (item.payload.charts || []).length,
      modifiedAt: latestTimestamp(
        item.modifiedAt, item.payload.modifiedAt, item.baseUpdatedAt,
        ...(item.payload.charts || []).map((chart) => chart.modifiedAt)),
      current: appMode === 'library' && library
        && item.code === library.code,
      keep: Boolean(item.keep),
      deadLabel: item.dead ? (item.deadReason === 'removed'
        ? 'removed from account'
        : item.deadReason === 'deleted'
          ? 'deleted' : 'link no longer works') : null,
      toastMeta: { rememberCode: item.code },
      onRemember: (keep) => {
        item.keep = keep;
        if (library && item.code === library.code) library.keep = keep;
        writeLibraryCache();
      },
      onUnremember: () => openNotRememberedDialog({
        name: item.payload.name || 'My charts',
        link: libraryLink(item.code)
      }),
      actions: [
        {
          label: '✎ Edit…',
          ariaLabel: `Edit library ${item.payload.name || 'My charts'}`,
          onClick: () => openManageLibraryDialog(item.code)
        },
        {
          label: 'Share…',
          ariaLabel: `Share library ${item.payload.name || 'My charts'}`,
          onClick: () => openShareLibraryDialog(item.code)
        }
      ]
    }));
    elements.libraryList.replaceChildren(
      ...collections.map(collectionRow));
    // Shared with me: literally outside and below the closed
    // real-libraries box, in its own pale area with a single
    // border, always last, and only when a shared chart is
    // saved. No Edit/Share: it is not a library.
    const sharedArea = elements.sharedLibraryArea;
    sharedArea.hidden = !sharedEntries.size;
    sharedArea.replaceChildren(...(sharedEntries.size
      ? [collectionRow({
        code: SHARED_BROWSED,
        className: ' shared-library-file',
        name: 'Shared with me',
        dirty: sharedCollectionDirty(),
        count: sharedEntries.size,
        modifiedAt: latestTimestamp(
          ...[...sharedEntries.values()]
            .map((entry) => entry.modifiedAt)),
        current: appMode === 'collab' && collabSession
          && sharedEntries.has(collabSession.id),
        keep: Boolean(sharedKeep),
        icon: peopleIcon(),
        onRemember: (keep) => {
          sharedKeep = keep;
          writeSharedCollection();
        }
      })] : []));
    elements.libraryChartActions.hidden = browsingShared;
    elements.sharedChartActions.hidden = !browsingShared;
    const chartRow = (item) => {
      // A div, not a button: the share box inside is
      // itself a button, and buttons cannot nest.
      const row = document.createElement('div');
      row.tabIndex = 0;
      row.className = `chart-file${item.selected ? ' selected' : ''}${item.current ? ' current' : ''}`;
      row.dataset.chartId = item.id;
      if (item.sharedId) row.dataset.sharedId = item.sharedId;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(item.selected));
      if (item.current) row.setAttribute('aria-current', 'true');
      row.title = item.title;
      const text = document.createElement('span');
      text.className = 'chart-file-text';
      const name = nameWithUnsavedDot(item.title, item.dirty);
      const meta = document.createElement('span');
      meta.className = 'chart-file-meta';
      const modified = formatModified(item.modifiedAt);
      if (item.dead) {
        const dead = document.createElement('span');
        dead.className = 'shared-dead';
        dead.textContent = 'Link no longer works';
        meta.append(dead);
        if (modified) {
          meta.append(document.createTextNode(` · ${modified}`));
        }
      } else {
        meta.textContent = item.meta
          + (modified ? ` · ${modified}` : '');
      }
      text.append(name, meta);
      row.append(text);
      // Every chart carries its share state at the right
      // end: yellow Shared access… for a live link, gray
      // Share access… for an unshared library chart, gray
      // Sharing link… for a chart shared with me. Opening
      // one switches to this chart first (browsed library
      // included), then shows the same dialog the sync
      // card's button shows.
      const share = item.share;
      if (share) {
        const box = document.createElement('button');
        box.type = 'button';
        box.className = `shared-live-box ${share.className}`;
        box.disabled = Boolean(share.disabled);
        box.setAttribute('aria-label', share.ariaLabel);
        box.append(share.icon(),
          document.createTextNode(share.label));
        box.addEventListener('click', async (event) => {
          event.stopPropagation();
          if (item.sharedId) browsedSharedId = item.sharedId;
          await openBrowsedChart(item.id, true);
          openCollabDialog();
        });
        row.append(box);
      }
      row.setAttribute('aria-label',
        `${item.title}${item.current ? ', current chart' : ''}${item.dirty ? ', unsaved' : ''}${item.dead ? ', link no longer works' : ''}${modified ? `, modified ${modified}` : ''}${item.collab ? ', shared access' : ''}`);
      row.addEventListener('click', item.onOpen);
      return row;
    };
    const chartMeta = (chart) => chart
      ? `${contentRowSpan(chart)} rows · ${Core.visibleChairCount(chart)} chairs`
      : '';
    let chartItems;
    if (browsingShared) {
      const entry = sharedEntries.get(browsedSharedId);
      elements.sharedRemoveButton.disabled = !entry;
      elements.browsedLibraryName.textContent = 'Shared with me';
      elements.chartLibraryCount.textContent =
        `${sharedEntries.size} chart${sharedEntries.size === 1 ? '' : 's'}`;
      chartItems = [...sharedEntries.values()].map((item) => ({
        id: sharedChartId(item.id),
        sharedId: item.id,
        title: item.title || 'Untitled chart',
        dirty: sharedEntryDirty(item),
        modifiedAt: item.modifiedAt,
        dead: Boolean(item.dead),
        meta: chartMeta(item.chart),
        selected: item.id === browsedSharedId,
        current: appMode === 'collab' && collabSession
          && collabSession.id === item.id,
        share: {
          label: 'Sharing link…',
          className: 'sharing-link-box',
          icon: peopleIcon,
          ariaLabel: `Sharing link for ${item.title || 'Untitled chart'}. Everyone with the link can edit.`
        },
        onOpen: () => {
          browsedSharedId = item.id;
          openBrowsedChart(sharedChartId(item.id));
        }
      }));
    } else {
      elements.browsedLibraryName.textContent =
        record.payload.name || 'My charts';
      elements.chartLibraryCount.textContent =
        `${charts.length} chart${charts.length === 1 ? '' : 's'}`;
      chartItems = charts.map(({ chart, collab, modifiedAt, dirty }) => ({
        id: chart.id,
        title: chart.title || 'Untitled chart',
        dirty,
        modifiedAt,
        meta: chartMeta(chart),
        collab: Boolean(collab),
        // Nothing is shown selected in a browsed non-current
        // library; browsedChartId still names the Duplicate/
        // Delete target and the row Enter would open. The
        // current chart is the open one, left-bordered
        // wherever it is browsed from its own library.
        selected: appMode === 'library' && library
          && record.code === library.code
          && chart.id === browsedChartId,
        current: appMode === 'library' && library
          && record.code === library.code
          && chart.id === state.activeChartId,
        share: collab ? {
          label: 'Shared access…',
          className: 'shared-access-box',
          icon: peopleIcon,
          ariaLabel: `Shared access for ${chart.title || 'Untitled chart'}. Everyone with the link can edit.`
        } : {
          label: 'Share access…',
          className: 'share-access-box',
          icon: shareIcon,
          // No new sharing link at zero chairs or from a
          // dead library, matching the sync card's button.
          disabled: Boolean(record.dead)
            || totalChairCount(chart) === 0,
          ariaLabel: `Share access for ${chart.title || 'Untitled chart'}`
        },
        onOpen: () => openBrowsedChart(chart.id)
      }));
    }
    if (!browsingShared && !chartItems.length) {
      // An empty browsed library has no Open button: New
      // underneath is the way in. Duplicate/Copy/Delete
      // stay visible but disabled with no chart targeted.
      const emptyNote = document.createElement('div');
      emptyNote.className = 'empty-chart-list';
      emptyNote.textContent = 'No charts in this library';
      elements.chartLibrary.replaceChildren(emptyNote);
    } else {
      elements.chartLibrary.replaceChildren(
        ...chartItems.map(chartRow));
    }
    const hasBrowsedChart = !browsingShared
      && charts.some((entry) => entry.chart.id === browsedChartId);
    elements.newChartButton.disabled = browsingShared;
    elements.duplicateChartButton.disabled = !hasBrowsedChart;
    elements.copyToLibraryButton.disabled = !hasBrowsedChart;
    elements.deleteChartButton.disabled = !hasBrowsedChart;
    if (focusChartId) {
      focusDataRow(elements.chartLibrary, 'chart-id', focusChartId);
    } else if (focusLibraryCode) {
      focusDataRow(focusLibraryCode === SHARED_BROWSED
        ? elements.sharedLibraryArea : elements.libraryList,
        'library-code', focusLibraryCode);
    }
  }
  async function openBrowsedChart(chartId, closePanel = false) {
    catchUpTabSync();
    if (browsedLibraryCode === SHARED_BROWSED) {
      const id = browsedSharedId
        || String(chartId || '').replace(/^shared-/, '');
      const entry = sharedEntries.get(id);
      if (!entry) return;
      browsedSharedId = id;
      if (appMode === 'collab' && collabSession
        && collabSession.id === id) {
        renderLibraryPanel();
      } else {
        await openSharedEntry(id);
      }
      if (closePanel) {
        closeLibraryDialog();
        return;
      }
      renderLibraryPanel();
      focusDataRow(elements.chartLibrary, 'chart-id', sharedChartId(id));
      return;
    }
    const record = browsedRecord();
    if (!record) return;
    if (appMode === 'library' && library
      && record.code === library.code) {
      selectChart(chartId);
    } else {
      switchLibrary(record.code, chartId);
    }
    if (closePanel) {
      closeLibraryDialog();
      return;
    }
    // Panel stays open: show the now-current library/chart
    // selected, and put focus back on its row (the render
    // replaced it).
    browsedLibraryCode = library.code;
    browsedChartId = state.activeChartId;
    renderLibraryPanel();
    focusDataRow(elements.chartLibrary, 'chart-id',
      state.activeChartId);
  }
  // Anchor the switcher under the library-name button, right
  // edges aligned, clamped to the viewport; flip above the
  // button when there is not room below.
  const SWITCHER_MAX_WIDTH = 780;
  const SWITCHER_VIEWPORT_MARGIN = 8;
  const SWITCHER_BUTTON_GAP = 4;
  function positionLibraryDialog() {
    const dialog = elements.libraryDialog;
    if (!dialog.open) return;
    const button = elements.chartLibraryButton.getBoundingClientRect();
    const width = Math.min(SWITCHER_MAX_WIDTH,
      window.innerWidth - 2 * SWITCHER_VIEWPORT_MARGIN);
    dialog.style.width = `${width}px`;
    dialog.style.maxHeight =
      `${window.innerHeight - 2 * SWITCHER_VIEWPORT_MARGIN}px`;
    const height = dialog.offsetHeight;
    let left = Math.min(button.right - width,
      window.innerWidth - width - SWITCHER_VIEWPORT_MARGIN);
    left = Math.max(SWITCHER_VIEWPORT_MARGIN, left);
    let top = button.bottom + SWITCHER_BUTTON_GAP;
    if (top + height > window.innerHeight - SWITCHER_VIEWPORT_MARGIN
      && button.top - height - SWITCHER_BUTTON_GAP
        >= SWITCHER_VIEWPORT_MARGIN) {
      top = button.top - height - SWITCHER_BUTTON_GAP;
    }
    top = Math.max(SWITCHER_VIEWPORT_MARGIN, Math.min(top,
      window.innerHeight - height - SWITCHER_VIEWPORT_MARGIN));
    dialog.style.left = `${left}px`;
    dialog.style.top = `${top}px`;
  }
  window.addEventListener('resize', positionLibraryDialog);

  function renderMainControls(chart) {
    renderLibraryPanel();
    if (!chart) {
      elements.chartTitle.value = '';
      elements.chartNotes.value = '';
      elements.printedNotes.textContent = '';
      elements.rowControls.replaceChildren();
      return;
    }
    if (document.activeElement !== elements.chartTitle) elements.chartTitle.value = chart.title;
    if (document.activeElement !== elements.chartNotes) elements.chartNotes.value = chart.notes;
    elements.printedNotes.textContent = chart.notes;
    elements.notesCard.classList.toggle('notes-empty', chart.notes.trim() === '');
    elements.chairsHint.hidden = totalChairCount(chart) === 0;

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
      input.max = String(LIMITS.maxChairsPerRow);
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
      const removeLabel = chart.rows.length === 1
        ? 'Remove all chairs'
        : `Remove row ${rowIndex + 1}`;
      removeButton.title = removeLabel;
      removeButton.setAttribute('aria-label', removeLabel);
      removeButton.addEventListener('click', () => removeRow(rowIndex));

      wrapper.append(label, input, editButton, removeButton);
      return wrapper;
    }));

    elements.addRowButton.disabled = chart.rows.length >= LIMITS.maxRows;
    elements.straightValue.textContent = String(chart.straightRows);
    elements.straightMinus.disabled = chart.straightRows <= 0;
    elements.straightPlus.disabled = chart.straightRows >= chart.rows.length;
    // Three checkboxes, one enum: each box is checked
    // exactly when the mode includes it, and a box is
    // disabled when its mode is unreachable from here.
    elements.showNumbers.checked =
      chart.numbering !== NUMBERING.none;
    elements.restartNumbers.checked =
      chart.numbering === NUMBERING.restart
      || chart.numbering === NUMBERING.letters;
    elements.restartNumbers.disabled =
      chart.numbering === NUMBERING.none;
    elements.rowLetters.checked =
      chart.numbering === NUMBERING.letters;
    elements.rowLetters.disabled =
      chart.numbering !== NUMBERING.restart
      && chart.numbering !== NUMBERING.letters;
    elements.showStands.checked = chart.showStands;
    elements.standsHint.hidden = !chart.showStands;
    elements.flipChart.checked = chart.flip;
    elements.seatSizeValue.textContent = `${chart.seatSize}%`;
    elements.seatSizeMinus.disabled = chart.seatSize <= LIMITS.minSeatSize;
    elements.seatSizePlus.disabled = chart.seatSize >= LIMITS.maxSeatSize;
  }

  function renderHeader(chart) {
    elements.printedTitle.textContent = chart ? chart.title || '' : '';

  }

  function svgElement(name, attributes = {}, textContent) {
    const element = document.createElementNS(SVG_NS, name);
    Object.entries(attributes).forEach(([key, value]) => element.setAttribute(key, String(value)));
    if (textContent !== undefined) element.textContent = textContent;
    return element;
  }

  // Framing invariant: every frame is the union of explicit
  // primitive extents — chair, stand, and podium rects with
  // their strokes, row-line paths, and measured label boxes —
  // plus a legend band reserved at the top in viewBox units.
  // The title and notes are page layout above and below the
  // SVG, so nothing tucks the chart under either one, and the
  // band keeps the legend clear of the topmost content at
  // every scale. Minimum frame sizes keep a zero or one-row
  // chart near template scale instead of enlarging a lone
  // podium to fill the viewport.
  const FRAME = Object.freeze({
    padding: 8,
    legendInsetX: 16,
    legendGap: 6,
    editorMinWidth: 900,
    editorMinHeight: 380,
    printMinWidth: 640,
    printMinHeight: 320
  });
  // Bounds include half of each primitive stroke so
  // containment covers the ink, not just the geometry.

  function clampedSeatSize(chart) {
    return Core.clamp(chart.seatSize, LIMITS.minSeatSize,
      LIMITS.maxSeatSize, LIMITS.defaultSeatSize);
  }

  // The font size a row's labels actually draw at, preview
  // included: while the label editor previews a size for its
  // row, that size is what renders, so it is also what the
  // frame must contain. Seat size scales the label with the
  // chair symbol; centers never move.
  function effectiveLabelFontSize(chart, rowIndex) {
    const base = mode === 'labels' && editingRowIndex === rowIndex
      && labelPreviewSize
      ? labelPreviewSize
      : chart.rows[rowIndex].labelSize;
    return base * clampedSeatSize(chart) / 100 * 4 / 3;
  }

  function labelStrokeWidth(fontSize) {
    return Math.max(CHART_STROKES.labelHaloMin,
      fontSize * CHART_STROKES.labelHaloEm);
  }

  // Measured text extents, centered horizontally on the
  // anchor: how far ink reaches left and right of center,
  // and above and below the alphabetic baseline. Canvas
  // measurement matches the browser's own shaping; the
  // fallback estimate is deliberately wide so containment
  // degrades to extra frame, never to clipping.
  const TEXT_BOX_CACHE_MAX_ENTRIES = 2000;
  const textBoxCache = new Map();
  let measureContext = null;
  function measureText(text, font, fontSize) {
    const key = `${font}|${text}`;
    if (textBoxCache.has(key)) return textBoxCache.get(key);
    let box = {
      width: text.length * fontSize * 0.72,
      left: text.length * fontSize * 0.36,
      right: text.length * fontSize * 0.36,
      ascent: fontSize * 0.8,
      descent: fontSize * 0.25
    };
    if (!measureContext) {
      measureContext = document.createElement('canvas')
        .getContext('2d');
    }
    if (measureContext) {
      measureContext.font = font;
      const metrics = measureContext.measureText(text);
      if (metrics) {
        box = {
          width: metrics.width,
          // Ink spans [-actualBoundingBoxLeft,
          // actualBoundingBoxRight] from a start anchor;
          // centering shifts it by half the advance width.
          left: metrics.width / 2
            + (metrics.actualBoundingBoxLeft || 0),
          right: (metrics.actualBoundingBoxRight ?? metrics.width)
            - metrics.width / 2,
          ascent: metrics.actualBoundingBoxAscent
            ?? fontSize * 0.8,
          descent: metrics.actualBoundingBoxDescent
            ?? fontSize * 0.25
        };
      }
    }
    if (textBoxCache.size > TEXT_BOX_CACHE_MAX_ENTRIES) textBoxCache.clear();
    textBoxCache.set(key, box);
    return box;
  }

  // The largest box over several font specs. Chair labels
  // normally draw in the Arial/Helvetica pairing, but text
  // outside WinAnsi embeds DejaVu in the PDF, so the frame
  // contains the larger of the role face and that fallback.
  function measureTextMax(text, fonts, fontSize) {
    const box = { width: 0, left: 0, right: 0, ascent: 0, descent: 0 };
    fonts.forEach((font) => {
      const measured = measureText(text, font, fontSize);
      box.width = Math.max(box.width, measured.width);
      box.left = Math.max(box.left, measured.left);
      box.right = Math.max(box.right, measured.right);
      box.ascent = Math.max(box.ascent, measured.ascent);
      box.descent = Math.max(box.descent, measured.descent);
    });
    return box;
  }

  // A chair label's box relative to its seat center. Lines
  // stack at the chair role's lineHeightEm around the
  // center (the tspan offsets renderChairs draws), each
  // line's baseline sits baselineEm below its line center,
  // and the white halo stroke extends past the glyphs by
  // half its width. Editor and print draw Arial regular and
  // the PDF Helvetica regular, its metric-compatible
  // counterpart, or embedded DejaVu regular for text
  // outside WinAnsi, so Arial and DejaVu are measured.
  function labelBox(text, fontSize) {
    const fonts = [
      textRoleFont(TEXT_ROLES.chair, fontSize),
      `${TEXT_ROLES.chair.weight} ${fontSize}px `
        + '"DejaVu Sans", Arial, sans-serif'
    ];
    const lines = text.split('%');
    let left = 0;
    let right = 0;
    let top = 0;
    let bottom = 0;
    lines.forEach((line, index) => {
      const centerY = (index - (lines.length - 1) / 2)
        * TEXT_ROLES.chair.lineHeightEm * fontSize;
      const measured = measureTextMax(line, fonts, fontSize);
      const baselineY = centerY
        + TEXT_ROLES.chair.baselineEm * fontSize;
      const halo = labelStrokeWidth(fontSize) / 2;
      left = Math.max(left, measured.left + halo);
      right = Math.max(right, measured.right + halo);
      top = Math.min(top, baselineY - measured.ascent - halo);
      bottom = Math.max(bottom, baselineY + measured.descent + halo);
    });
    return { minX: -left, maxX: right, minY: top, maxY: bottom };
  }

  function createBounds() {
    const bounds = {
      minX: Infinity, minY: Infinity,
      maxX: -Infinity, maxY: -Infinity
    };
    bounds.include = (minX, minY, maxX, maxY) => {
      bounds.minX = Math.min(bounds.minX, minX);
      bounds.minY = Math.min(bounds.minY, minY);
      bounds.maxX = Math.max(bounds.maxX, maxX);
      bounds.maxY = Math.max(bounds.maxY, maxY);
      return bounds;
    };
    bounds.includePoint = (x, y, half = 0) => bounds.include(
      x - half, y - half, x + half, y + half);
    bounds.includeCentered = (x, y, halfX, halfY = halfX) =>
      bounds.include(x - halfX, y - halfY, x + halfX, y + halfY);
    bounds.includeBox = (box, dx = 0, dy = 0) => bounds.include(
      box.minX + dx, box.minY + dy, box.maxX + dx, box.maxY + dy);
    bounds.union = (other) => {
      if (other && other.minX <= other.maxX) {
        bounds.include(other.minX, other.minY,
          other.maxX, other.maxY);
      }
      return bounds;
    };
    bounds.isEmpty = () => !(bounds.minX <= bounds.maxX);
    // The bounding box of the 180-degree rotation is the
    // rotation of the bounding box, so unioning this contains
    // every rotated primitive.
    bounds.rotated = (centerX, centerY) => createBounds().include(
      2 * centerX - bounds.maxX, 2 * centerY - bounds.maxY,
      2 * centerX - bounds.minX, 2 * centerY - bounds.minY);
    bounds.snapshot = () => ({
      minX: bounds.minX, minY: bounds.minY,
      maxX: bounds.maxX, maxY: bounds.maxY,
      centerX: (bounds.minX + bounds.maxX) / 2,
      centerY: (bounds.minY + bounds.maxY) / 2
    });
    return bounds;
  }

  function rotatedHalfExtents(halfX, halfY, rotation) {
    const angle = (rotation || 0) * RAD_PER_DEGREE;
    const cos = Math.abs(Math.cos(angle));
    const sin = Math.abs(Math.sin(angle));
    return {
      halfX: halfX * cos + halfY * sin,
      halfY: halfX * sin + halfY * cos
    };
  }

  function includeRotatedBox(bounds, cx, cy, box, rotation) {
    const angle = (rotation || 0) * RAD_PER_DEGREE;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    [[box.minX, box.minY], [box.maxX, box.minY],
      [box.minX, box.maxY], [box.maxX, box.maxY]]
      .forEach(([x, y]) => bounds.includePoint(
        cx + x * cos - y * sin, cy + x * sin + y * cos));
  }

  function includeChair(bounds, chart, seat) {
    const half = Core.chairSymbolSize(clampedSeatSize(chart)) / 2
      + CHART_STROKES.chair / 2;
    const extents = rotatedHalfExtents(half, half, seat.rotation);
    bounds.includeCentered(seat.x, seat.y,
      extents.halfX, extents.halfY);
  }

  function includeLabel(bounds, chart, seat, text) {
    if (!text) return;
    bounds.includeBox(
      labelBox(text, effectiveLabelFontSize(chart, seat.rowIndex)),
      seat.x, seat.y);
  }

  function includeStand(bounds, target) {
    const half = GEOMETRY.standHalf + CHART_STROKES.stand / 2;
    const extents = rotatedHalfExtents(half, half, target.rotation);
    bounds.includeCentered(target.x, target.y,
      extents.halfX, extents.halfY);
    // The × glyph sits on the stand role's baseline offset
    // inside the target's rotated group, in the editor,
    // print, and PDF alike.
    const glyph = measureTextMax(CHART_TEXT.stand, [
      textRoleFont(TEXT_ROLES.stand)
    ], TEXT_ROLES.stand.size);
    const baselineY = TEXT_ROLES.stand.baselineOffsetY;
    includeRotatedBox(bounds, target.x, target.y, {
      minX: -glyph.left, maxX: glyph.right,
      minY: baselineY - glyph.ascent,
      maxY: baselineY + glyph.descent
    }, target.rotation);
  }

  function includePodium(bounds, layout, { text = false, enabled = true } = {}) {
    bounds.includeCentered(layout.podium.x, layout.podium.y,
      GEOMETRY.podiumHalfWidth + CHART_STROKES.podium / 2,
      GEOMETRY.podiumHalfHeight + CHART_STROKES.podium / 2);
    if (!text) return;
    if (enabled) {
      const measured = measureTextMax(CHART_TEXT.podium, [
        textRoleFont(TEXT_ROLES.podium)
      ], TEXT_ROLES.podium.size);
      const baselineY = TEXT_ROLES.podium.baselineOffsetY
        + TEXT_ROLES.podium.baselineEm * TEXT_ROLES.podium.size;
      bounds.includeBox({
        minX: -measured.left, maxX: measured.right,
        minY: baselineY - measured.ascent,
        maxY: baselineY + measured.descent
      }, layout.podium.x, layout.podium.y);
    } else {
      CHART_TEXT.podiumDisabled.forEach((line, index) => {
        const role = TEXT_ROLES.podiumDisabled;
        const measured = measureText(line,
          textRoleFont(role), role.size);
        const baseline = role.firstBaselineOffsetY
          + index * role.lineHeight;
        bounds.includeBox({
          minX: -measured.left, maxX: measured.right,
          minY: baseline - measured.ascent,
          maxY: baseline + measured.descent
        }, layout.podium.x, layout.podium.y);
      });
    }
  }

  // Row-line paths. With wholeRows, each row contributes its
  // full extension past its end chairs whether those chairs
  // are hidden or not; without it, only the visible runs
  // print draws. Arc extrema occur at the endpoints or where
  // the tangent turns horizontal or vertical (theta 0 and
  // ±π/2 in podium-centered coordinates), so including those
  // candidates contains the whole arc.
  function includeRowLines(bounds, chart, layout, { wholeRows }) {
    layout.rows.forEach(({ seats, straight, radius }) => {
      if (!seats.length) return;
      let runs;
      if (wholeRows) {
        runs = [seats];
      } else {
        runs = [];
        let run = [];
        seats.forEach((seat) => {
          if (Core.getSlot(chart, seat.rowIndex,
            seat.columnIndex).hidden) {
            if (run.length) runs.push(run);
            run = [];
          } else {
            run.push(seat);
          }
        });
        if (run.length) runs.push(run);
      }
      runs.forEach((run) => {
        const first = run[0];
        const last = run[run.length - 1];
        if (!straight && radius) {
          const extend = GEOMETRY.rowLineExtension / radius;
          const from = first.theta - extend;
          const to = last.theta + extend;
          [from, to, 0, -Math.PI / 2, Math.PI / 2]
            .filter((theta) => theta >= from && theta <= to)
            .forEach((theta) => bounds.includePoint(
              layout.podium.x + radius * Math.sin(theta),
              layout.podium.y - radius * Math.cos(theta),
              CHART_STROKES.rowLine / 2));
        } else {
          run.forEach((seat) => bounds.includePoint(
            seat.x, seat.y, CHART_STROKES.rowLine / 2));
          [[first, -1], [last, 1]].forEach(([seat, sign]) => {
            const angle = (seat.rotation || 0) * RAD_PER_DEGREE;
            bounds.includePoint(
              seat.x + sign * GEOMETRY.rowLineExtension
                * Math.cos(angle),
              seat.y + sign * GEOMETRY.rowLineExtension
                * Math.sin(angle),
              CHART_STROKES.rowLine / 2);
          });
        }
      });
    });
  }

  // Canonical content is every primitive the chart geometry
  // can draw, visible or not: hidden chairs, whole-row
  // row-line extensions past hidden end chairs, and every
  // stand target (individual, shared, and podium) whether
  // stands are shown or not. The flip center therefore
  // depends only on row geometry and seat size, never on
  // visibility toggles, so hiding an end chair or toggling
  // stands cannot move it. Labels stay out of the center:
  // label assignment shifts when chairs hide and number
  // assignment reverses when flipped, so including labels
  // would move the center for exactly those toggles. The
  // frames below union measured label boxes separately,
  // which keeps labels contained without moving the center.
  function canonicalContentBounds(chart, layout) {
    const bounds = createBounds();
    layout.rows.forEach(({ seats }) => seats.forEach(
      (seat) => includeChair(bounds, chart, seat)));
    includeRowLines(bounds, chart, layout, { wholeRows: true });
    includePodium(bounds, layout);
    Core.standTargets(chart, layout).forEach(
      (target) => includeStand(bounds, target));
    includeStand(bounds, {
      x: layout.podium.x,
      y: layout.podium.y - GEOMETRY.podiumStandOffset,
      rotation: 0
    });
    return bounds.snapshot();
  }

  // The canonical layout is the unflipped geometry, with one
  // placement rule: a chart with no chairs at all puts its
  // podium at the frame center, where a lone podium reads as
  // intentional instead of parked at the bottom. Flipping
  // rotates the canonical content 180 degrees around the
  // center of its own bounding box, so the flipped content
  // occupies exactly the same boundaries as the unflipped
  // content. Framing always derives from the canonical
  // layout, which keeps it identical in both orientations.
  function canonicalLayout(chart) {
    const base = Core.geometry(chart.rows, chart.straightRows, false);
    const zero = totalChairCount(chart) === 0;
    const canonical = zero
      ? { ...base, podium: { x: Core.VIEWBOX.width / 2, y: Core.VIEWBOX.height / 2 } }
      : base;
    const bounds = canonicalContentBounds(chart, canonical);
    const canonicalFramed = { ...canonical, contentBounds: bounds };
    const framed = {
      ...canonicalFramed, canonical: canonicalFramed,
      contentBounds: bounds
    };
    // A zero chart's podium is already at the rotation
    // center; only its stand target mirrors, which
    // renderStands derives from the flip flag. The minimum
    // frame height absorbs that mirror, so the flipped stand
    // stays inside the same frame.
    if (!chart.flip || zero) return framed;
    const rotate = (point) => ({
      x: 2 * bounds.centerX - point.x,
      y: 2 * bounds.centerY - point.y
    });
    return {
      ...framed,
      podium: rotate(canonical.podium),
      rows: canonical.rows.map((row) => ({
        ...row,
        seats: row.seats.map((seat) => {
          const rotated = rotate(seat);
          const rotatedStand = rotate({ x: seat.standX, y: seat.standY });
          return {
            ...seat,
            x: rotated.x,
            y: rotated.y,
            standX: rotatedStand.x,
            standY: rotatedStand.y
          };
        })
      }))
    };
  }

  // Label text per seat in canonical orientation. Labels zip
  // onto visible chairs in stored order either way, so their
  // canonical boxes rotate with their chairs. Numbers are
  // view-relative and reverse when flipped, so every numbered
  // seat contributes the widest number's box at its row's
  // font size; that contains either orientation's numbering
  // at every seat.
  function canonicalLabelText(chart) {
    const assignments = Core.assignLabelsAndNumbers(
      { ...chart, flip: false });
    const numbers = [...new Set([...assignments.values()]
      .map((assignment) => assignment.number).filter(Boolean))];
    const widestByRow = new Map();
    return (seat) => {
      const assignment = assignments.get(seat.key);
      if (!assignment || assignment.hidden) return '';
      if (assignment.label) return assignment.label;
      if (!assignment.number) return '';
      if (!widestByRow.has(seat.rowIndex)) {
        const fontSize = effectiveLabelFontSize(chart, seat.rowIndex);
        widestByRow.set(seat.rowIndex, numbers.reduce((best, number) => {
          const box = labelBox(number, fontSize);
          const bestBox = labelBox(best, fontSize);
          return box.maxX - box.minX > bestBox.maxX - bestBox.minX
            ? number : best;
        }, numbers[0]));
      }
      return widestByRow.get(seat.rowIndex);
    };
  }

  function legendMetrics() {
    const measured = measureTextMax(CHART_TEXT.legend, [
      textRoleFont(TEXT_ROLES.legend)
    ], TEXT_ROLES.legend.size);
    return {
      ascent: measured.ascent,
      // Ink reach right of a start anchor, for the minimum
      // frame width that keeps the legend inside.
      startRight: measured.right + measured.width / 2,
      // The reserved band: legend ink height plus a gap
      // above it and a gap between it and the content.
      band: Math.ceil(measured.ascent + measured.descent
        + 2 * FRAME.legendGap)
    };
  }

  // Pad primitive bounds into a frame: FRAME.padding on the
  // sides and bottom, the legend band on top, expanded
  // symmetrically to the minimum size. The legend sits in
  // the band at the frame's top left, clear of the title
  // above the SVG and of the content below the band.
  function frameFromBounds(bounds, minWidth, minHeight) {
    const legend = legendMetrics();
    let x = bounds.minX - FRAME.padding;
    let y = bounds.minY - legend.band;
    let width = bounds.maxX - bounds.minX + 2 * FRAME.padding;
    let height = bounds.maxY - bounds.minY
      + legend.band + FRAME.padding;
    const leastWidth = Math.max(minWidth, Math.ceil(
      FRAME.legendInsetX + legend.startRight + FRAME.padding));
    if (width < leastWidth) {
      x -= (leastWidth - width) / 2;
      width = leastWidth;
    }
    if (height < minHeight) {
      y -= (minHeight - height) / 2;
      height = minHeight;
    }
    return {
      x, y, width, height,
      legend: {
        x: x + FRAME.legendInsetX,
        y: y + FRAME.legendGap + legend.ascent
      }
    };
  }

  function nominalFrame() {
    const legend = legendMetrics();
    return {
      x: 0, y: 0,
      width: Core.VIEWBOX.width, height: Core.VIEWBOX.height,
      legend: {
        x: FRAME.legendInsetX,
        y: FRAME.legendGap + legend.ascent
      }
    };
  }

  // The editor frame contains canonical content (hidden
  // chairs and off stands included, so toggling visibility
  // never resizes it) plus measured label boxes and podium
  // text, unioned with its own 180-degree rotation about the
  // content center. The content box is already symmetric
  // under that rotation; the union is what carries labels to
  // their flipped positions, so the frame is identical in
  // both orientations and contains both.
  function editorFrame(chart, layout) {
    const bounds = createBounds();
    bounds.union(layout.contentBounds);
    const labelText = canonicalLabelText(chart);
    layout.rows.forEach(({ seats }) => seats.forEach(
      (seat) => includeLabel(bounds, chart, seat, labelText(seat))));
    includePodium(bounds, layout,
      { text: true, enabled: chart.podiumEnabled });
    bounds.union(bounds.rotated(
      layout.contentBounds.centerX, layout.contentBounds.centerY));
    return frameFromBounds(bounds,
      FRAME.editorMinWidth, FRAME.editorMinHeight);
  }

  // The print frame contains only the printed subset —
  // visible chairs with their labels, visible row-line runs,
  // enabled stands, and the podium when it shows, matching
  // what print CSS and the PDF clone keep — unioned with its
  // rotation about the content center, so the frame is
  // identical in both orientations and contains the subset
  // either way even when hidden chairs or disabled stands
  // make the subset asymmetric. The legend band is reserved
  // exactly as in the editor.
  function printFrame(chart, layout) {
    if (totalChairCount(chart) === 0) return nominalFrame();
    const bounds = createBounds();
    const labelText = canonicalLabelText(chart);
    layout.rows.forEach(({ seats }) => seats.forEach((seat) => {
      if (Core.getSlot(chart, seat.rowIndex,
        seat.columnIndex).hidden) return;
      includeChair(bounds, chart, seat);
      includeLabel(bounds, chart, seat, labelText(seat));
    }));
    includeRowLines(bounds, chart, layout, { wholeRows: false });
    if (chart.showStands) {
      Core.standTargets(chart, layout)
        .filter((target) => target.enabled)
        .forEach((target) => includeStand(bounds, target));
      if (chart.podiumStand) {
        includeStand(bounds, {
          x: layout.podium.x,
          y: layout.podium.y - GEOMETRY.podiumStandOffset,
          rotation: 0
        });
      }
    }
    if (chart.podiumEnabled) {
      includePodium(bounds, layout, { text: true, enabled: true });
    }
    // Nothing prints (every chair hidden, podium and stands
    // off): fall back to the editor frame rather than an
    // empty one.
    if (bounds.isEmpty()) return editorFrame(chart, layout);
    bounds.union(bounds.rotated(
      layout.contentBounds.centerX, layout.contentBounds.centerY));
    return frameFromBounds(bounds,
      FRAME.printMinWidth, FRAME.printMinHeight);
  }

  function renderChart(chart) {
    if (!chart) return;
    const focusId = focusedChartElementId();
    const layout = canonicalLayout(chart);
    const assignments = Core.assignLabelsAndNumbers(chart);
    const frame = printMode
      ? printFrame(chart, layout.canonical)
      : editorFrame(chart, layout.canonical);
    elements.chartSvg.setAttribute(
      'viewBox',
      `${frame.x.toFixed(1)} ${frame.y.toFixed(1)} ${frame.width.toFixed(1)} ${frame.height.toFixed(1)}`
    );
    renderRowLines(chart, layout);
    renderStands(chart, layout, frame);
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
          const extendAngle = GEOMETRY.rowLineExtension / radius;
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
            const angle = (seat.rotation || 0) * RAD_PER_DEGREE;
            const direction = chart.flip ? -1 : 1;
            return {
              x: seat.x + sign * direction
                * GEOMETRY.rowLineExtension * Math.cos(angle),
              y: seat.y + sign * direction
                * GEOMETRY.rowLineExtension * Math.sin(angle)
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

  function renderStands(chart, layout, frame) {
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
      shared: target.kind === 'shared',
      label: target.label,
      onToggle: () => toggleStandTarget(target)
    }));

    // The podium stand is independent of whether the podium itself shows.
    stands.push(createStandTarget({
      focusId: 'stand:podium',
      x: layout.podium.x,
      y: layout.podium.y + (chart.flip ? 1 : -1)
        * GEOMETRY.podiumStandOffset,
      enabled: chart.podiumStand,
      label: 'Podium music stand',
      onToggle: togglePodiumStand
    }));

    const hasEnabledStand = targets.some((target) => target.enabled)
      || chart.podiumStand;
    const legend = svgElement('text', {
      class: `stand-legend${hasEnabledStand ? '' : ' no-enabled-stands'}`,
      'data-pdf-text-role': 'legend',
      x: frame.legend.x,
      // The legend is page furniture in the frame's reserved
      // top band, not chart content: it does not flip with
      // the chart, and the band keeps it clear of both the
      // title above the SVG and the content below it.
      y: frame.legend.y,
      fill: '#475569',
      'font-size': TEXT_ROLES.legend.size,
      'font-family': TEXT_FAMILY_STACKS[TEXT_ROLES.legend.family],
      'font-weight': TEXT_ROLES.legend.weight
    }, CHART_TEXT.legend);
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
      svgElement('rect', {
        x: -GEOMETRY.standHalf, y: -GEOMETRY.standHalf,
        width: GEOMETRY.standSize, height: GEOMETRY.standSize, rx: 0
      }),
      svgElement('text', {
        x: 0, y: TEXT_ROLES.stand.baselineOffsetY,
        'text-anchor': 'middle',
        'data-pdf-text-role': 'stand'
      }, CHART_TEXT.stand)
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
    const chairSize = Core.chairSymbolSize(clampedSeatSize(chart));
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
          // The same effective size the frame measured,
          // label-editor preview included.
          const fontSize = effectiveLabelFontSize(chart, seat.rowIndex);
          const text = svgElement('text', {
            'data-pdf-text-role': 'chair',
            x: 0,
            y: 0,
            fill: chart.colorLabels ? slot.color : '#000000',
            stroke: '#ffffff',
            'stroke-width': labelStrokeWidth(fontSize),
            'stroke-linejoin': 'round',
            'paint-order': 'stroke',
            transform: `rotate(${-seat.rotation})`,
            'font-size': fontSize,
            'text-anchor': 'middle'
          });
          const lines = displayText.split('%');
          lines.forEach((line, index) => {
            const tspan = svgElement('tspan', {
              x: 0,
              dy: index === 0
                ? `${TEXT_ROLES.chair.baselineEm - (lines.length - 1)
                  * TEXT_ROLES.chair.lineHeightEm / 2}em`
                : `${TEXT_ROLES.chair.lineHeightEm}em`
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
    // Keep the podium footprint consistent whether it is shown
    // or hidden: GEOMETRY's 3:2 rectangle, wider than deep.
    const width = GEOMETRY.podiumWidth;
    const height = GEOMETRY.podiumHeight;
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
        x: 0,
        y: TEXT_ROLES.podium.baselineOffsetY
          + TEXT_ROLES.podium.baselineEm * TEXT_ROLES.podium.size,
        'text-anchor': 'middle',
        'data-pdf-text-role': 'podium'
      }, CHART_TEXT.podium));
    } else {
      const text = svgElement('text', {
        x: 0, y: 0, 'text-anchor': 'middle',
        'data-pdf-text-role': 'podium'
      });
      CHART_TEXT.podiumDisabled.forEach((line, index) => {
        text.append(svgElement('tspan', {
          x: 0,
          dy: index === 0
            ? TEXT_ROLES.podiumDisabled.firstBaselineOffsetY
            : TEXT_ROLES.podiumDisabled.lineHeight
        }, line));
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
    }, target.kind === 'shared'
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
    if (counts.some((count) => !Number.isInteger(count)
      || count < 0 || count > LIMITS.maxChairsPerRow)) return null;
    return counts;
  }

  function applyRowCounts(options = {}) {
    const counts = readRowCounts();
    if (!counts) {
      showToast(`Chair counts must be whole numbers from 0 to ${LIMITS.maxChairsPerRow}.`);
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
    const row = chart.rows[rowIndex];
    if (chart.rows.length === 1) {
      // The last row stays (a chart always has a row), but its
      // chairs can all be removed: count goes to 0.
      const hasSlotState = Object.keys(chart.slots || {}).length > 0
        || Object.keys(chart.sharedStands || {}).length > 0;
      if (row.count === 0 && !row.labels.length && !hasSlotState) {
        showToast('This row already has no chairs.');
        return;
      }
      if (row.labels.length && !(await confirmAction(`Remove all chairs in row ${rowIndex + 1} and its ${row.labels.length} labels?`, { confirmLabel: 'Remove chairs' }))) return;
      commit((mutableChart) => {
        mutableChart.rows[rowIndex].count = 0;
        mutableChart.rows[rowIndex].labels = [];
        mutableChart.slots = {};
        mutableChart.sharedStands = {};
      }, 'All chairs removed.');
      return;
    }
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
    processPendingTabSync();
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

  const OBJECT_URL_REVOKE_MS = 1000;
  function download(filename, content, type) {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url),
      OBJECT_URL_REVOKE_MS);
  }

  function selectChart(chartId, { refreshShared = true } = {}) {
    catchUpTabSync();
    if (!state.charts.some((item) => item.id === chartId)) return;
    state.activeChartId = chartId;
    // The open chart is per-tab: other tabs keep showing
    // theirs. The record's activeChartId only remembers the
    // last chart opened anywhere, for a tab opening fresh.
    if (appMode === 'library' && library) {
      library.sharedActiveChartId = chartId;
    }
    resetMode();
    render();
    if (refreshShared && appMode === 'library'
      && library.entries.get(chartId)?.collab) {
      refreshSharedChart(chartId).catch(() => {});
    }
  }

  // Arrow keys move within each panel; Enter opens the chart
  // (switching libraries if needed), panel staying open,
  // like a click.
  // Tab reaches the row
  // actions, which reveal on focus as they do on hover.
  function panelArrowKeys(list, onMove) {
    list.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      const rows = list === elements.libraryList
        || list === elements.sharedLibraryArea
        ? [...document.querySelectorAll(
          '#library-list .library-file, #shared-library-area .library-file')]
        : [...list.querySelectorAll('.chart-file')];
      const current = rows.indexOf(document.activeElement);
      if (current === -1) return;
      event.preventDefault();
      const next = rows[Math.min(rows.length - 1, Math.max(0,
        current + (event.key === 'ArrowDown' ? 1 : -1)))];
      if (next) onMove(next);
    });
  }
  // The library list and Shared with me are one arrow-key
  // sequence, so the row landed on may live in the other
  // list: restore focus in whichever list holds the
  // selected row, or arrowing across the boundary would
  // leave focus on the row just left.
  const browseCollectionRow = (row) => {
    browsedLibraryCode = row.dataset.libraryCode;
    browsedChartId = null;
    renderLibraryPanel();
    focusSelectedRow(row.dataset.libraryCode === SHARED_BROWSED
      ? elements.sharedLibraryArea : elements.libraryList,
    '.library-file.selected');
  };
  panelArrowKeys(elements.libraryList, browseCollectionRow);
  panelArrowKeys(elements.sharedLibraryArea, browseCollectionRow);
  panelArrowKeys(elements.chartLibrary, (row) => {
    // Arrows move the focus/Duplicate/Delete target only;
    // Enter (like a click) opens the chart, panel open.
    browsedChartId = row.dataset.chartId;
    if (row.dataset.sharedId) browsedSharedId = row.dataset.sharedId;
    row.focus();
    if (browsedLibraryCode === SHARED_BROWSED) renderLibraryPanel();
    focusDataRow(elements.chartLibrary, 'chart-id', row.dataset.chartId);
  });
  elements.chartLibrary.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    const row = document.activeElement;
    if (row && row.dataset && row.dataset.chartId) {
      event.preventDefault();
      openBrowsedChart(row.dataset.chartId);
    }
  });
  const libraryRowEnter = (event) => {
    if (event.key !== 'Enter') return;
    const row = document.activeElement;
    if (row && row.dataset && row.dataset.libraryCode) {
      event.preventDefault();
      if (row.dataset.libraryCode === SHARED_BROWSED) {
        browsedLibraryCode = SHARED_BROWSED;
        const id = browsedSharedId || [...sharedEntries.keys()][0];
        if (id) openBrowsedChart(sharedChartId(id));
        return;
      }
      const record = libraries.get(row.dataset.libraryCode);
      if (!record) return;
      if (!browsedCharts(record).length) {
        // No Open for an empty library: Enter only browses
        // it, and New underneath is the way in.
        browsedLibraryCode = record.code;
        browsedChartId = null;
        renderLibraryPanel();
        focusSelectedRow(elements.libraryList,
          '.library-file.selected');
        return;
      }
      openBrowsedChart(tabSelection.charts[record.code]
        || record.payload.activeChartId
        || (record.payload.charts[0] && record.payload.charts[0].id));
    }
  };
  elements.libraryList.addEventListener('keydown', libraryRowEnter);
  elements.sharedLibraryArea.addEventListener('keydown', libraryRowEnter);

  function closeLibraryDialog() {
    closeDialog(elements.libraryDialog);
    if (!activeChart() && appMode === 'library') {
      elements.emptyNewChartButton.focus();
    }
  }

  elements.chartLibraryButton.addEventListener('click', () => {
    if (appMode === 'collab' && collabSession
      && sharedEntries.has(collabSession.id)) {
      browsedLibraryCode = SHARED_BROWSED;
      browsedSharedId = collabSession.id;
    } else if (appMode === 'library' && library) {
      browsedLibraryCode = library.code;
    } else if (!libraries.has(browsedLibraryCode)) {
      browsedLibraryCode = [...libraries.keys()][0] || null;
    }
    browsedChartId = state.activeChartId;
    render();
    openDialog(elements.libraryDialog);
    positionLibraryDialog();
    focusSelectedRow(elements.chartLibrary, '.chart-file.selected');
  });
  defineDialog(elements.libraryDialog, {
    closeButtons: [elements.libraryCloseButton],
    dismiss: closeLibraryDialog
  });
  elements.openAnotherLibraryButton.addEventListener('click', () => {
    closeLibraryDialog();
    openLoadLibraryDialog();
  });
  elements.createAnotherLibraryButton.addEventListener('click', () => {
    closeLibraryDialog();
    openSaveLibraryDialog();
  });
  elements.librarySignOutButton.addEventListener('click', () => {
    closeLibraryDialog();
    startSignOut();
  });
  // Signed out with a library open, the switcher header is
  // where Google shows; it explains itself before sending
  // the browser to the sign-in page.
  elements.librarySignInButton.addEventListener('click', () => {
    closeLibraryDialog();
    if (identityUser) return;
    showSignInError('');
    openDialog(elements.signInDialog);
    elements.signInCancelButton.focus();
  });
  defineDialog(elements.signInDialog, {
    closeButtons: [elements.signInCancelButton]
  });
  elements.signInContinueButton.addEventListener('click', () => {
    if (saveInFlight) {
      showSignInError('Wait for the save to finish, then sign in.');
      return;
    }
    startGoogleSignIn({ action: 'open' });
  });

  // Append a fresh unsaved, unshared chart to a library
  // record that is not on screen. Creation skips the undo
  // stack in every library, active or browsed: later edits
  // undo back to the creation state and stop there.
  function appendChartToRecord(record, chart) {
    if (!record.payload.charts.some((item) => item.id === chart.id)) {
      record.payload.charts.push({
        id: chart.id, data: Core.chartToBgrecoData(chart),
        collab: null, collabUpdatedAt: null, modifiedAt: nowIso()
      });
    }
    if (!record.payload.charts.some(
      (item) => item.id === record.payload.activeChartId)) {
      record.payload.activeChartId = chart.id;
    }
    if (!record.saved) record.saved = {};
    delete record.saved[chart.id];
    touchRecordModified(record, [chart.id]);
    writeLibraryCache();
  }

  // Immediate save on creation: Duplicate, Copy to another
  // library, Make your own copy, and import into a library
  // land the chart locally first (so it can be edited, or
  // deleted, while the save is in flight), then append it to
  // the destination's latest server payload through the
  // fetch-merge-retry helper. Other local unsaved charts are
  // not committed, and newer server charts a stale local
  // destination was missing are adopted, not overwritten.
  // New chart, and guest/dead-library merge on open or
  // sign-in, stay unsaved and do not come through here.
  const immediateSavesInFlight = new Map(); // code:chartId -> flight
  const immediateSaveChains = new Map(); // code -> promise chain
  const immediateSaveDeleted = new Map(); // code -> Set of chartIds
  function noteImmediateSaveDeletion(code, chartId) {
    const flight = immediateSavesInFlight.get(`${code}:${chartId}`);
    if (flight) flight.tombstone = true;
    if ([...immediateSavesInFlight.values()]
      .some((item) => item.code === code)) {
      if (!immediateSaveDeleted.has(code)) {
        immediateSaveDeleted.set(code, new Set());
      }
      immediateSaveDeleted.get(code).add(chartId);
    }
  }
  // A chart whose creation save is in flight here and which
  // another tab has just deleted (it was in the shared state
  // before, and is gone from the incoming record) stays
  // deleted: the save abandons or follows with a removal,
  // and adoption does not keep the local copy as dirty work.
  function noteCrossTabImmediateDeletion(code, previous, incoming) {
    if (!previous || !incoming) return;
    const beforeIds = new Set(((previous.payload || {}).charts || [])
      .map((item) => item.id));
    const incomingIds = new Set(((incoming.payload || {}).charts || [])
      .map((item) => item.id));
    for (const flight of immediateSavesInFlight.values()) {
      if (flight.code === code && beforeIds.has(flight.chartId)
        && !incomingIds.has(flight.chartId)) {
        noteImmediateSaveDeletion(code, flight.chartId);
      }
    }
  }
  function chartPresentInLibrary(code, chartId) {
    if (appMode === 'library' && library && library.code === code) {
      return state.charts.some((chart) => chart.id === chartId);
    }
    const record = libraries.get(code);
    return Boolean(record && (record.payload.charts || [])
      .some((item) => item.id === chartId));
  }
  // Adopt the server payload an immediate save just wrote
  // into the local destination, merging around local work:
  // the appended chart's baseline becomes the snapshot sent
  // (edits made during the flight stay unsaved on top of
  // it), clean charts follow the server, dirty charts keep
  // their local data and old baseline, local unsaved charts
  // the server does not have stay unsaved, and clean charts
  // the server no longer has were deleted elsewhere.
  function adoptImmediateSavePayload(code, serverPayload,
    updatedAt, snapshot, { alreadyOnServer = false } = {}) {
    syncActiveRecord();
    const record = libraries.get(code);
    if (!record) return;
    const deletedHere = immediateSaveDeleted.get(code) || new Set();
    const localItems = new Map((record.payload.charts || [])
      .map((item) => [item.id, item]));
    const serverItems = new Map((serverPayload.charts || [])
      .map((item) => [item.id, item]));
    const merged = [];
    const saved = {};
    let divergence = false;
    for (const item of serverPayload.charts || []) {
      if (deletedHere.has(item.id)) continue;
      const local = localItems.get(item.id);
      const serverChart = chartFromData(item.data, item.id);
      if (!serverChart) continue;
      if (item.id === snapshot.id) {
        const baseline = alreadyOnServer ? serverChart : snapshot;
        saved[item.id] = JSON.stringify(baseline);
        const localChart = local && chartFromData(local.data, local.id);
        merged.push(localChart
          && !sameChartData(localChart, snapshot)
          ? { ...item, data: local.data,
            modifiedAt: latestTimestamp(item.modifiedAt, local.modifiedAt) }
          : item);
        continue;
      }
      if (!local) {
        merged.push(item);
        saved[item.id] = JSON.stringify(serverChart);
        continue;
      }
      const localChart = chartFromData(local.data, local.id);
      const oldBaseline = record.saved && record.saved[item.id];
      const localClean = oldBaseline && localChart
        && sameChartData(localChart, JSON.parse(oldBaseline));
      if (localClean) {
        merged.push(item);
        saved[item.id] = JSON.stringify(serverChart);
      } else {
        // Dirty or never-saved here: keep the local data.
        // The baseline stays the old one, so revert still
        // means the last version this tab saved; a server
        // version that moved past that baseline is a
        // divergence the banner can offer to resolve.
        merged.push({ ...local,
          collab: item.collab || null,
          collabUpdatedAt: item.collabUpdatedAt || null,
          modifiedAt: latestTimestamp(local.modifiedAt, item.modifiedAt) });
        if (oldBaseline) {
          saved[item.id] = oldBaseline;
          if (!sameChartData(serverChart, JSON.parse(oldBaseline))) {
            divergence = true;
          }
        } else {
          saved[item.id] = JSON.stringify(serverChart);
          divergence = true;
        }
      }
    }
    for (const item of record.payload.charts || []) {
      if (serverItems.has(item.id) || deletedHere.has(item.id)) continue;
      const oldBaseline = record.saved && record.saved[item.id];
      const localChart = chartFromData(item.data, item.id);
      if (!oldBaseline) {
        merged.push(item); // unsaved here only; stays unsaved
      } else if (localChart
        && !sameChartData(localChart, JSON.parse(oldBaseline))) {
        merged.push({ ...item, collab: null, collabUpdatedAt: null });
        // Baseline goes: deleted on the server, dirty here,
        // so it reads unsaved and saving re-adds it.
      }
      // Clean and missing on the server: deleted elsewhere.
    }
    // Keep the local list order the user is looking at:
    // server order would move a just-saved copy ahead of a
    // never-saved chart it was created after. Charts only
    // the server knew about append in server order.
    const localOrder = new Map((record.payload.charts || [])
      .map((item, index) => [item.id, index]));
    const serverOrder = new Map((serverPayload.charts || [])
      .map((item, index) => [item.id, index]));
    merged.sort((a, b) => {
      const rank = (item) => localOrder.has(item.id)
        ? localOrder.get(item.id)
        : localOrder.size + (serverOrder.get(item.id) || 0);
      return rank(a) - rank(b);
    });
    const activeChartId = merged.some(
      (item) => item.id === record.payload.activeChartId)
      ? record.payload.activeChartId
      : merged.some((item) => item.id === serverPayload.activeChartId)
        ? serverPayload.activeChartId
        : (merged[0] && merged[0].id) || null;
    record.payload = {
      name: serverPayload.name || record.payload.name,
      modifiedAt: serverPayload.modifiedAt || nowIso(),
      activeChartId,
      charts: merged
    };
    record.saved = saved;
    record.baseUpdatedAt = updatedAt;
    record.modifiedAt = record.payload.modifiedAt;
    record.dead = false;
    record.deadReason = null;
    if (appMode === 'library' && library && library.code === code) {
      const previousActiveId = state.activeChartId;
      const charts = merged
        .map((item) => chartFromData(item.data, item.id))
        .filter(Boolean);
      library.name = record.payload.name || library.name;
      library.baseUpdatedAt = updatedAt;
      library.modifiedAt = record.modifiedAt;
      library.dead = false;
      library.deadReason = null;
      library.offline = false;
      library.changedElsewhere = divergence;
      library.entries = new Map(merged.map((item) => [item.id, {
        collab: item.collab || null,
        collabUpdatedAt: item.collabUpdatedAt || null,
        modifiedAt: item.modifiedAt || null
      }]));
      state = {
        activeChartId: charts.some((chart) => chart.id === previousActiveId)
          ? previousActiveId
          : charts.some((chart) => chart.id === snapshot.id)
            ? snapshot.id
            : (charts[0] && charts[0].id) || null,
        charts
      };
      savedCharts = new Map(Object.entries(saved)
        .filter(([id]) => charts.some((chart) => chart.id === id)));
      if (state.activeChartId !== previousActiveId) {
        library.sharedActiveChartId = state.activeChartId;
        resetMode();
      }
    }
    writeLibraryCache();
    render();
  }
  async function saveAppendedChart(code, snapshot,
    { setServerActive = false } = {}) {
    const key = `${code}:${snapshot.id}`;
    const flight = { code, chartId: snapshot.id, tombstone: false };
    immediateSavesInFlight.set(key, flight);
    const run = async () => {
      const record = libraries.get(code);
      if (!record || flight.tombstone
        || !chartPresentInLibrary(code, snapshot.id)) {
        return 'abandoned';
      }
      let alreadyOnServer = false;
      try {
        const result = await fetchMergePutLibrary(
          { code, baseUpdatedAt: record.baseUpdatedAt, dead: false },
          (payload) => {
            if (flight.tombstone
              || !chartPresentInLibrary(code, snapshot.id)) {
              return false;
            }
            if ((payload.charts || [])
              .some((item) => item.id === snapshot.id)) {
              // Another tab saved this same chart first; its
              // server version is the baseline, and any local
              // difference stays unsaved on top of it.
              alreadyOnServer = true;
              return false;
            }
            payload.charts = [...(payload.charts || []), {
              id: snapshot.id,
              data: Core.chartToBgrecoData(snapshot),
              collab: null, collabUpdatedAt: null,
              modifiedAt: nowIso()
            }];
            if (setServerActive
              || !payload.charts.some(
                (item) => item.id === payload.activeChartId)) {
              payload.activeChartId = snapshot.id;
            }
            return true;
          });
        if (!result.changed && !alreadyOnServer) return 'abandoned';
        if (flight.tombstone
          || !chartPresentInLibrary(code, snapshot.id)) {
          // Deleted while the save was in flight: follow the
          // append with a removal so the chart does not
          // resurrect here, in another tab, or on refresh.
          if (result.changed) {
            try {
              await fetchMergePutLibrary(
                { code, baseUpdatedAt: result.updatedAt, dead: false },
                (payload) => {
                  const before = (payload.charts || []).length;
                  payload.charts = (payload.charts || [])
                    .filter((item) => item.id !== snapshot.id);
                  if (!payload.charts.some(
                    (item) => item.id === payload.activeChartId)) {
                    payload.activeChartId =
                      (payload.charts[0] && payload.charts[0].id) || null;
                  }
                  return payload.charts.length !== before;
                });
            } catch (error) {
              console.warn('Could not finish deleting the chart on the server:', error);
              showToast('Chart deleted here, but it could not be deleted on the server yet.');
            }
          }
          return 'abandoned';
        }
        adoptImmediateSavePayload(code, result.payload,
          result.updatedAt, snapshot, { alreadyOnServer });
        return true;
      } catch (error) {
        console.warn('Immediate save of the new chart failed:', error);
        if (isGone(error)) {
          const current = libraries.get(code);
          if (current) {
            current.dead = true;
            current.deadReason = 'deleted';
          }
          if (appMode === 'library' && library
            && library.code === code) {
            library.dead = true;
            library.deadReason = 'deleted';
            library.changedElsewhere = false;
          }
          writeLibraryCache();
          render();
        }
        return false;
      }
    };
    // Serialize immediate saves per destination, so two
    // creations in the same library append in order instead
    // of racing each other's fetch-merge.
    const previous = immediateSaveChains.get(code) || Promise.resolve();
    const chained = previous.then(run, run);
    immediateSaveChains.set(code, chained);
    try {
      return await chained;
    } finally {
      immediateSavesInFlight.delete(key);
      if (immediateSaveChains.get(code) === chained) {
        immediateSaveChains.delete(code);
      }
      if (![...immediateSavesInFlight.values()]
        .some((item) => item.code === code)) {
        immediateSaveDeleted.delete(code);
      }
    }
  }
  // Land a created chart in a destination library, opening
  // it there when asked, and save it there immediately when
  // the operation is one of the immediate-save creations.
  // Returns true when the chart is saved in the destination
  // (or landed unsaved by design), false on the unsaved
  // fallback or when the chart was deleted in flight.
  async function landChartInLibrary(record, chart, {
    activate = false, viewChart = false, immediateSave = false,
    successMessage = null, failureMessage = null, message = null
  } = {}) {
    syncActiveState();
    const isActiveDestination = appMode === 'library' && library
      && library.code === record.code;
    if (isActiveDestination) {
      if (!state.charts.some((item) => item.id === chart.id)) {
        library.entries.set(chart.id, {
          collab: null, collabUpdatedAt: null, modifiedAt: nowIso()
        });
        replaceState({
          ...state,
          activeChartId: viewChart || !state.activeChartId
            ? chart.id : state.activeChartId,
          charts: [...state.charts, chart]
        }, null, { recordHistory: false });
      }
    } else {
      appendChartToRecord(record, chart);
      if (activate) activateRecord(record, chart.id);
      else render();
    }
    if (!immediateSave) {
      if (message) showToast(message);
      return true;
    }
    const current = libraries.get(record.code);
    if (!current || current.dead
      || (isActiveDestination && library.dead)) {
      // Dead destination: the chart stays as unsaved work
      // here, with its red dot, and the toast says so.
      if (failureMessage) showToast(failureMessage);
      renderLibraryPanel();
      return false;
    }
    const result = await saveAppendedChart(record.code, clone(chart), {
      setServerActive: activate || viewChart
    });
    if (result === 'abandoned') return false;
    if (result && successMessage) showToast(successMessage);
    if (!result && failureMessage) showToast(failureMessage);
    renderLibraryPanel();
    return result;
  }
  // The copy-dirty question, asked after any destination
  // picker and immediately for Duplicate. Cancel is
  // left-aligned and focused, so Enter cancels; the two
  // answers group on the right in one row.
  async function confirmCopyDirty(title, { shared = false } = {}) {
    const body = shared
      ? 'Do you want the copy to include your unsaved changes? Copying won’t save them to the shared chart. The original will stay unsaved either way.'
      : 'Do you want the copy to include your unsaved changes? The original will stay unsaved either way.';
    const choice = await confirmAction(body, {
      title, wide: true, cancelLabel: 'Cancel',
      altLabel: 'No, use last saved version',
      confirmLabel: 'Yes, include my changes'
    });
    return choice === true ? 'include'
      : choice === 'alt' ? 'saved' : null;
  }
  // The version of a source chart a copy should carry: a
  // clean source copies as it stands with no prompt, a
  // never-saved source has no last saved version so it also
  // copies as it stands, and a dirty source with a baseline
  // asks. Neither answer saves the original. Returns null
  // when the prompt is cancelled.
  async function copySourceChart(record, source, promptTitle,
    { shared = false } = {}) {
    const baseline = shared
      ? savedCharts.get(source.chart.id)
      : appMode === 'library' && library && record
        && library.code === record.code
        ? savedCharts.get(source.chart.id)
        : record && record.saved && record.saved[source.chart.id];
    if (!source.dirty || !baseline) return clone(source.chart);
    const choice = await confirmCopyDirty(promptTitle, { shared });
    if (!choice) return null;
    return choice === 'include'
      ? clone(source.chart) : clone(JSON.parse(baseline));
  }
  // Lowest free untitled name in the destination library,
  // so switcher rows stay distinguishable before renaming.
  function createUntitledChart(record) {
    const titles = browsedCharts(record)
      .map((entry) => entry.chart.title);
    return createChart(untitledChartTitle(titles),
      { untitled: true });
  }
  function browsedSource(record) {
    return browsedCharts(record)
      .find((entry) => entry.chart.id === browsedChartId);
  }
  function untitledChartTitle(titles) {
    if (!titles.includes('Untitled Chart')) return 'Untitled Chart';
    let suffix = 2;
    while (titles.includes(`Untitled Chart ${suffix}`)) suffix += 1;
    return `Untitled Chart ${suffix}`;
  }
  // New/Duplicate act on the browsed library. In a
  // non-active library they edit its record without
  // switching; New then opens the chart it made.
  async function addChartToBrowsed(chart, options = {}) {
    const record = browsedRecord();
    if (!record) return false;
    browsedChartId = chart.id;
    const landed = await landChartInLibrary(record, chart, {
      viewChart: true, ...options
    });
    // Do not reclaim the browsed target here: an immediate
    // save may still have been in flight while the user
    // created or selected another chart, and that newer
    // selection is where Duplicate/Delete should act.
    renderLibraryPanel();
    return landed;
  }
  elements.newChartButton.addEventListener('click', async () => {
    const record = browsedRecord();
    if (!record) return;
    const chart = createUntitledChart(record);
    await addChartToBrowsed(chart, { message: 'New chart created.' });
    openBrowsedChart(chart.id);
    elements.chartTitle.focus();
    elements.chartTitle.select();
  });
  elements.emptyNewChartButton.addEventListener('click', async () => {
    if (appMode !== 'library' || !library || activeChart()) return;
    syncActiveRecord();
    const record = libraries.get(library.code);
    if (!record) return;
    const chart = createUntitledChart(record);
    browsedLibraryCode = record.code;
    browsedChartId = chart.id;
    await landChartInLibrary(record, chart, {
      viewChart: true, message: 'New chart created.'
    });
    elements.chartTitle.focus();
    elements.chartTitle.select();
  });
  elements.emptyImportButton.addEventListener('click',
    () => elements.importButton.click());
  elements.emptyImportUrlButton.addEventListener('click',
    () => elements.importBgrecoUrlButton.click());

  elements.duplicateChartButton.addEventListener('click', async () => {
    const record = browsedRecord();
    const source = browsedSource(record);
    if (!source) { showToast('Select a chart first.'); return; }
    const version = await copySourceChart(record, source,
      `Duplicate “${source.chart.title || 'Untitled chart'}”?`);
    if (!version) return;
    const chart = version;
    chart.id = makeId('chart');
    chart.title = `${chart.title || 'Untitled chart'} copy`;
    const name = record.payload.name || 'My charts';
    const isCurrent = appMode === 'library' && library
      && library.code === record.code;
    await addChartToBrowsed(chart, {
      immediateSave: true,
      successMessage: isCurrent
        ? 'Chart duplicated and saved.'
        : `Chart duplicated in “${name}” and saved.`,
      failureMessage: isCurrent
        ? 'Chart duplicated, but it couldn’t be saved yet.'
        : `Chart duplicated in “${name}”, but it couldn’t be saved yet.`
    });
  });

  // Copy to another library: the browsed chart lands in a
  // chosen other library — or a newly created one — under
  // the same title, since a different library has no name
  // collision, without any sharing link the source chart
  // has, and saved there immediately. A dirty source asks
  // whether the copy includes the unsaved changes, after
  // the picker; cancelling either adds nothing. Copying
  // into an existing library leaves the source library and
  // the current view as they are, switcher open; creating
  // the destination finishes through the create flow, which
  // opens the new library with the copy as its sole chart,
  // as Make your own copy does.
  elements.copyToLibraryButton.addEventListener('click', async () => {
    const record = browsedRecord();
    const source = browsedSource(record);
    if (!source) { showToast('Select a chart first.'); return; }
    const sourceTitle = source.chart.title || 'Untitled chart';
    const choice = await chooseDestination({
      title: 'Copy to another library',
      text: `Copy “${sourceTitle}” to:`,
      hint: 'The copy will be saved in that library, without any sharing link.',
      confirmLabel: 'Copy',
      excludeCode: record.code,
      closeSwitcher: false
    });
    if (!choice) return;
    const destination = choice === CREATE_DESTINATION
      ? null : libraries.get(choice);
    if (choice !== CREATE_DESTINATION
      && (!destination || destination.code === record.code)) {
      showToast('That library is no longer in this browser.');
      return;
    }
    const destinationName = destination
      ? destination.payload.name || 'My charts' : null;
    const version = await copySourceChart(record, source,
      destination
        ? `Copy “${sourceTitle}” to “${destinationName}”?`
        : `Copy “${sourceTitle}” to a new library?`);
    if (!version) return;
    const chart = version;
    chart.id = makeId('chart');
    if (!destination) {
      if (elements.libraryDialog.open) closeLibraryDialog();
      setPendingLibraryChart({ chart, kind: 'copy' });
      openSaveLibraryDialog();
      return;
    }
    await landChartInLibrary(destination, chart, {
      immediateSave: true,
      successMessage: `Copied to “${destinationName}” and saved there.`,
      failureMessage: `Copied to “${destinationName}”, but it couldn’t be saved yet.`
    });
    renderLibraryPanel();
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
        collabUpdatedAt: item.collabUpdatedAt || null,
        modifiedAt: item.modifiedAt || null
      });
    }
    const payloadObject = {
      name: record.payload.name,
      modifiedAt: nowIso(),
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
      if (isGone(error)) {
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
    record.modifiedAt = payloadObject.modifiedAt;
    if (record.payload) record.payload.modifiedAt = payloadObject.modifiedAt;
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
    const source = browsedSource(record);
    if (!source) { showToast('Select a chart first.'); return; }
    const chart = source.chart;
    const isLastChart = browsedCharts(record).length === 1;
    const collab = record.dead ? source.collab
      : await latestCollabFor(record.code, chart.id, source.collab);
    const sharedNote = collab
      ? ' This breaks its sharing link for everyone.' : '';
    const lastNote = isLastChart
      ? ` This is the last chart, so “${record.payload.name || 'My charts'}” will be empty.`
      : '';
    const undoNote = collab
      ? ' Undo restores the chart, but not its sharing link.'
      : ' This can be undone.';
    if (!(await confirmAction(`Delete “${chart.title}”?${sharedNote}${lastNote}${undoNote}`,
      { confirmLabel: 'Delete' }))) return;
    // A creation save for this chart may still be in flight;
    // the deletion wins and the save must not resurrect it.
    noteImmediateSaveDeletion(record.code, chart.id);

    if (appMode !== 'library' || !library || record.code !== library.code) {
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
      const before = recordState(record);
      record.payload.charts = record.payload.charts.filter((item) => item.id !== chart.id);
      if (record.saved) delete record.saved[chart.id];
      // Deleting the last chart leaves the library empty;
      // no fresh chart is synthesized to fill it.
      if (!record.payload.charts.some((item) => item.id === record.payload.activeChartId)) {
        record.payload.activeChartId =
          (record.payload.charts[0] && record.payload.charts[0].id) || null;
      }
      record.history = sanitizeHistory(record.history, { deep: false });
      // Undo lands on the deleted chart if it was the open
      // one; otherwise it stays where the user is. From the
      // empty library, undo is reachable and restores it.
      const beforeView = before.activeChartId === chart.id
        ? chart.id : record.payload.activeChartId;
      transact({ ...before, activeChartId: beforeView },
        recordState(record), record.history);
      touchRecordModified(record, []);
      browsedChartId = record.payload.activeChartId;
      writeLibraryCache();
      render();
      showToast('Chart deleted.');
      return;
    }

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
    }
    library.entries.delete(chart.id);

    const deletedIndex = state.charts.findIndex((item) => item.id === chart.id);
    const charts = state.charts.filter((item) => item.id !== chart.id);
    // Deleting the last chart leaves the library empty on
    // screen as well as on the server; undo restores it.
    const nextChart = chart.id === state.activeChartId
      ? charts[Math.min(deletedIndex, charts.length - 1)]
      : charts.find((item) => item.id === state.activeChartId) || charts[0];
    savedCharts.delete(chart.id);
    browsedChartId = nextChart ? nextChart.id : null;
    replaceState({
      ...state,
      activeChartId: nextChart ? nextChart.id : null,
      charts
    }, 'Chart deleted.');
    touchLibraryModified([]);
    writeLibraryCache();
    if (isLastChart) {
      // Show the empty state (and land focus on New chart)
      // instead of leaving the switcher over it.
      closeLibraryDialog();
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
    transact(snapshot.state, state);
    const history = historyStacks[historyStackKey(state.activeChartId)];
    elements.undoButton.disabled = !(history && history.undo.length);
    elements.redoButton.disabled = !(history && history.redo.length);
    updateSaveUi(); // write/broadcast the new history entry
  }

  elements.chartTitle.addEventListener('focus', beginTextEdit);
  elements.chartTitle.addEventListener('change', finishTextEdit);
  elements.chartTitle.addEventListener('input', () => {
    const chart = activeChart();
    if (!chart) return;
    chart.title = elements.chartTitle.value;
    touchLibraryModified([chart.id]);
    updateSaveUi();
    renderHeader(chart);
    const selectedRow = elements.chartLibrary.querySelector('.chart-file.selected .chart-file-name');
    if (selectedRow) {
      selectedRow.replaceWith(nameWithUnsavedDot(
        chart.title || 'Untitled chart', chartDirty(chart)));
    }
    updateDocumentTitle(chart);
  });

  elements.chartNotes.addEventListener('focus', beginTextEdit);
  elements.chartNotes.addEventListener('change', finishTextEdit);
  elements.chartNotes.addEventListener('input', () => {
    const chart = activeChart();
    if (!chart) return;
    chart.notes = elements.chartNotes.value;
    touchLibraryModified([chart.id]);
    elements.printedNotes.textContent = chart.notes;
    elements.notesCard.classList.toggle('notes-empty', chart.notes.trim() === '');
    updateSaveUi();
  });

  elements.addRowButton.addEventListener('click', () => {
    if (!activeChart() || !applyRowCounts({ quiet: true })) return;
    if (activeChart().rows.length >= LIMITS.maxRows) return;
    commit((chart) => {
      chart.rows.push({ count: 0, labels: [], labelSize: LIMITS.defaultLabelSize });
    }, `Row ${activeChart().rows.length + 1} added at the back.`);
  });

  const steppers = [
    [elements.straightMinus, (chart) => { chart.straightRows = Math.max(0, chart.straightRows - 1); }],
    [elements.straightPlus, (chart) => { chart.straightRows = Math.min(chart.rows.length, chart.straightRows + 1); }],
    [elements.seatSizeMinus, (chart) => {
      chart.seatSize = Math.max(LIMITS.minSeatSize, chart.seatSize - 10);
    }],
    [elements.seatSizePlus, (chart) => {
      chart.seatSize = Math.min(LIMITS.maxSeatSize, chart.seatSize + 10);
    }]
  ];
  steppers.forEach(([button, step]) => {
    button.addEventListener('click', () => commit(step));
  });

  // Numbering transitions between enum values. Turning
  // numbers back on lands on continuous: the enum has no
  // dormant restart/letters state to restore, by design.
  const numberingCheckboxes = [
    [elements.showNumbers, (chart) => {
      chart.numbering = elements.showNumbers.checked
        ? NUMBERING.continuous : NUMBERING.none;
    }],
    [elements.restartNumbers, (chart) => {
      chart.numbering = elements.restartNumbers.checked
        ? NUMBERING.restart : NUMBERING.continuous;
    }],
    [elements.rowLetters, (chart) => {
      chart.numbering = elements.rowLetters.checked
        ? NUMBERING.letters : NUMBERING.restart;
    }]
  ];
  numberingCheckboxes.forEach(([input, apply]) => {
    input.addEventListener('change', () => commit(apply));
  });
  const checkboxes = [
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
    processPendingTabSync();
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
      labelPreviewSize = Math.min(LIMITS.maxLabelSize, Math.max(
        LIMITS.minLabelSize,
        (labelPreviewSize || LIMITS.defaultLabelSize) + delta));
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
    if (!activeChart() || totalChairCount(activeChart()) === 0) return;
    if (mode === 'labels') {
      showToast('Finish or cancel label editing before printing.');
      return;
    }
    window.print();
  }
  elements.printButton.addEventListener('click', printChart);

  // Print and Download PDF consume PRINT_SPEC and
  // TEXT_ROLES from the top of this file. Baseline offsets
  // in the title and notes roles place PDF text where
  // print's line boxes put it: half the leading excess plus
  // the face's ascent fraction. Text outside WinAnsi is
  // the one family exception: the PDF embeds DejaVu Sans
  // at the same weights and sizes, while editor and print
  // fall back to system glyphs.
  // Download PDF: vendored jsPDF + svg2pdf.js (src/vendor/,
  // MIT; see LICENSE-*.txt there), loaded lazily on first use
  // so the editor itself stays light. They render the print
  // view of the chart SVG as true vectors. Standard PDF fonts
  // cover WinAnsi; text outside WinAnsi switches the whole
  // document to embedded DejaVu (also vendored, fetched only
  // then), which covers Hebrew/Greek/Cyrillic/Arabic etc.
  // Scripts DejaVu lacks (e.g. CJK) still cannot render.
  let pdfLibrariesPromise = null;
  function loadVendorScript(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.onload = resolve;
      script.onerror = () => reject(new Error(`Could not load ${src}`));
      document.head.append(script);
    });
  }
  function ensurePdfLibraries() {
    if (!pdfLibrariesPromise) {
      pdfLibrariesPromise = (async () => {
        if (!window.jspdf?.jsPDF) await loadVendorScript('vendor/jspdf.umd.min.js');
        // svg2pdf.js patches jsPDF's prototype with doc.svg().
        await loadVendorScript('vendor/svg2pdf.umd.min.js');
        // RTL shaping/reordering for PDF text (see
        // vendor/bidi-visual-order.js).
        if (!window.bidiVisualOrder) {
          await loadVendorScript('vendor/bidi.min.js');
          await loadVendorScript('vendor/arabic-reshaper.js');
          await loadVendorScript('vendor/bidi-visual-order.js');
        }
        if (!window.jspdf?.jsPDF) throw new Error('jsPDF did not load');
      })().catch((error) => { pdfLibrariesPromise = null; throw error; });
    }
    return pdfLibrariesPromise;
  }

  const PDF_WINANSI_EXTRA = new Set([
    0x20ac, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021,
    0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x017d, 0x2018,
    0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc,
    0x2122, 0x0161, 0x203a, 0x0153, 0x017e, 0x0178
  ]);
  function pdfNeedsEmbeddedFont(text) {
    for (const char of String(text)) {
      const code = char.codePointAt(0);
      if (code > 0xff && !PDF_WINANSI_EXTRA.has(code)) return true;
    }
    return false;
  }
  // jsPDF/svg2pdf.js draw text left-to-right with no bidi
  // shaping, so RTL runs are converted to visual order (and
  // Arabic shaped) first. Display is correct; PDF text
  // extraction of RTL runs returns that visual order.
  const pdfBidiFix = (text) => window.bidiVisualOrder(text);
  const BASE64_CHUNK_BYTES = 0x8000;
  async function pdfEmbedFonts(doc) {
    const fonts = [
      ['DejaVuSans.ttf', 'DejaVuSans', 'normal'],
      ['DejaVuSans-Bold.ttf', 'DejaVuSans', 'bold']
    ];
    for (const [file, family, style] of fonts) {
      const response = await fetch(`vendor/${file}`);
      if (!response.ok) throw new Error(`Could not load vendor/${file}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      let binary = '';
      for (let i = 0; i < bytes.length;
        i += BASE64_CHUNK_BYTES) {
        binary += String.fromCharCode(
          ...bytes.subarray(i, i + BASE64_CHUNK_BYTES));
      }
      doc.addFileToVFS(file, btoa(binary));
      doc.addFont(file, family, style);
    }
  }

  // Clone the print-view SVG and make it self-describing for
  // svg2pdf.js: drop what print CSS hides, inline the computed
  // presentation styles, and name PDF fonts explicitly.
  function pdfChartSvgClone(embedded) {
    const original = elements.chartSvg;
    const clone = original.cloneNode(true);
    const originals = [original, ...original.querySelectorAll('*')];
    const clones = [clone, ...clone.querySelectorAll('*')];
    const props = ['fill', 'stroke', 'stroke-width', 'stroke-linecap',
      'stroke-linejoin', 'opacity', 'font-family', 'font-size', 'font-weight',
      'text-anchor', 'paint-order'];
    clones.forEach((element, index) => {
      const style = getComputedStyle(originals[index]);
      props.forEach((prop) => {
        let value = style.getPropertyValue(prop);
        // svg2pdf.js parses hex colors reliably; computed
        // styles come back as rgb().
        const rgb = value.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)/);
        if (rgb) {
          value = `#${bytesToHex(rgb.slice(1).map(Number))}`;
        }
        if (value) element.setAttribute(prop, value);
      });
      element.removeAttribute('tabindex');
      element.removeAttribute('role');
      element.removeAttribute('aria-label');
      element.removeAttribute('data-focus-id');
    });
    clone.querySelectorAll('title, desc').forEach((el) => el.remove());
    // What @media print hides, from the one selector list
    // in PRINT_SPEC, so the clone drops exactly what print
    // CSS hides.
    clone.querySelectorAll(PRINT_SPEC.hiddenSelectors.join(', '))
      .forEach((el) => el.remove());
    // Print fades the row lines; the clone is made from the
    // screen rendering, where they are opaque, so the spec
    // opacity is stamped here to match.
    clone.querySelectorAll('.row-line').forEach((el) => {
      el.setAttribute('opacity', String(PRINT_SPEC.rowLineOpacity));
    });
    clone.querySelectorAll('*').forEach((el) => el.removeAttribute('class'));
    // Every chart text element carries its semantic role from
    // creation; PDF fonts follow the role in TEXT_ROLES,
    // never the screen font stack or the literal text.
    // Weight is set on the text and its tspans alike, since
    // svg2pdf.js reads the tspans.
    clone.querySelectorAll('text').forEach((text) => {
      // Baselines need no translation for svg2pdf.js: chart
      // text carries explicit baseline offsets (see
      // TEXT_ROLES), which every renderer, svg2pdf.js
      // included, reads as plain coordinates.
      const role = TEXT_ROLES[text.getAttribute('data-pdf-text-role')]
        || TEXT_ROLES.chair;
      const pdfFamily = embedded ? 'DejaVuSans'
        : TEXT_FAMILY_PDF[role.family];
      text.removeAttribute('data-pdf-text-role');
      [text, ...text.querySelectorAll('*')].forEach((el) => {
        el.setAttribute('font-family', pdfFamily);
        el.setAttribute('font-weight', String(role.weight));
      });
      // svg2pdf.js ignores paint-order, so the white label halo
      // would paint over the fill. Duplicate it underneath and
      // drop the stroke from the top copy instead.
      const halo = text.getAttribute('stroke');
      if (halo && halo !== 'none') {
        const under = text.cloneNode(true);
        under.setAttribute('fill', halo);
        under.querySelectorAll('*').forEach((el) => {
          el.setAttribute('fill', halo);
          el.setAttribute('stroke', halo);
        });
        text.before(under);
        [text, ...text.querySelectorAll('*')].forEach((el) => {
          el.removeAttribute('stroke');
          el.removeAttribute('stroke-width');
          el.removeAttribute('paint-order');
        });
      }
    });
    if (embedded) {
      clone.querySelectorAll('text').forEach((text) => {
        text.childNodes.forEach((node) => {
          if (node.nodeType === 3) node.textContent = pdfBidiFix(node.textContent);
          node.childNodes?.forEach((child) => {
            if (child.nodeType === 3) child.textContent = pdfBidiFix(child.textContent);
          });
        });
      });
    }
    clone.removeAttribute('id');
    clone.removeAttribute('class');
    clone.setAttribute('xmlns', SVG_NS);
    return clone;
  }

  // Lay the page out as print does, in PRINT_SPEC points:
  // title lines, then the chart as one unbreakable block
  // (content width, height capped, centered when the cap
  // narrows it), then notes lines filling the rest of the
  // page and continuing on following pages. The chart never
  // shrinks to make room for notes, and notes never jump
  // whole to the next page; a block that cannot fit the
  // remaining page starts the next one, with the margin
  // above it truncated at the break, as CSS fragmentation
  // truncates it. Baseline offsets are half the leading
  // excess plus the spec ascent fraction, matching where
  // print's line boxes place the baseline.
  async function buildChartPdf(chart) {
    await ensurePdfLibraries();
    const { jsPDF } = window.jspdf;
    const spec = PRINT_SPEC;
    const pageWidth = spec.pageWidthPt;
    const pageHeight = spec.pageHeightPt;
    const margin = spec.marginPt;
    const contentWidth = pageWidth - margin * 2;
    const contentBottom = pageHeight - margin;
    const viewBox = elements.chartSvg.getAttribute('viewBox')
      .split(/\s+/).map(Number);
    const [, , vbWidth, vbHeight] = viewBox;
    // Print collapses the title's whitespace and wraps it;
    // an empty title leaves only its bottom margin above
    // the chart, as the empty heading does in print.
    const title = (chart.title || '').replace(/\s+/g, ' ').trim();
    const embedded = pdfNeedsEmbeddedFont(
      `${title}\n${chart.notes}\n${elements.chartSvg.textContent}`);
    const doc = new jsPDF({
      orientation: 'landscape', unit: 'pt',
      format: [pageWidth, pageHeight], compress: true
    });
    if (embedded) await pdfEmbedFonts(doc);
    const faceFor = (role) => ({
      family: embedded ? 'DejaVuSans' : TEXT_FAMILY_PDF[role.family],
      style: Number(role.weight) >= 600 ? 'bold' : 'normal'
    });
    const titleFace = faceFor(TEXT_ROLES.title);
    const notesFace = faceFor(TEXT_ROLES.notes);
    doc.setProperties({ title: title || 'Orchestra seating chart' });

    doc.setFont(titleFace.family, titleFace.style);
    doc.setFontSize(spec.titleSizePt);
    const titleLines = title
      ? doc.splitTextToSize(title, contentWidth) : [];
    doc.setFont(notesFace.family, notesFace.style);
    doc.setFontSize(spec.notesSizePt);
    const noteLines = chart.notes.trim()
      ? doc.splitTextToSize(chart.notes, contentWidth) : [];

    const scale = Math.min(contentWidth / vbWidth,
      spec.chartMaxHeightPt / vbHeight);
    const chartWidth = vbWidth * scale;
    const chartHeight = vbHeight * scale;
    const chartLeft = (pageWidth - chartWidth) / 2;

    let cursor = margin;
    const newPage = () => {
      doc.addPage([pageWidth, pageHeight], 'landscape');
      cursor = margin;
    };
    const baseline = (lineTop, sizePt, leadingPt, baselineEm) =>
      lineTop + (leadingPt - sizePt) / 2 + baselineEm * sizePt;

    doc.setFont(titleFace.family, titleFace.style);
    doc.setFontSize(spec.titleSizePt);
    titleLines.forEach((line) => {
      if (cursor + spec.titleLeadingPt > contentBottom
        && cursor > margin) newPage();
      doc.text(pdfBidiFix(line), pageWidth / 2,
        baseline(cursor, spec.titleSizePt,
          spec.titleLeadingPt, spec.titleBaselineEm),
        { align: 'center', isInputVisual: true, isOutputVisual: true });
      cursor += spec.titleLeadingPt;
    });
    cursor += spec.titleMarginBottomPt;

    if (cursor + chartHeight > contentBottom && cursor > margin) {
      newPage();
    }
    const chartTop = cursor;
    const clone = pdfChartSvgClone(embedded);
    clone.setAttribute('width', String(chartWidth));
    clone.setAttribute('height', String(chartHeight));
    clone.style.position = 'absolute';
    clone.style.left = '-10000px';
    clone.style.top = '0';
    document.body.append(clone);
    // svg2pdf.js calls doc.text without bidi options; jsPDF's
    // defaults would re-transform the visual-order label text.
    const originalText = doc.text.bind(doc);
    doc.text = (text, x, y, options) => originalText(text, x, y,
      { ...options, isInputVisual: true, isOutputVisual: true });
    try {
      await doc.svg(clone, {
        x: chartLeft, y: chartTop, width: chartWidth, height: chartHeight
      });
    } finally {
      doc.text = originalText;
      clone.remove();
    }
    cursor = chartTop + chartHeight;

    if (noteLines.length) {
      let notesTop = cursor + spec.notesMarginTopPt;
      if (notesTop + spec.notesLeadingPt > contentBottom
        && cursor > margin) {
        newPage();
        notesTop = cursor;
      }
      doc.setFont(notesFace.family, notesFace.style);
      doc.setFontSize(spec.notesSizePt);
      noteLines.forEach((line) => {
        if (notesTop + spec.notesLeadingPt > contentBottom) {
          newPage();
          notesTop = cursor;
          doc.setFont(notesFace.family, notesFace.style);
          doc.setFontSize(spec.notesSizePt);
        }
        if (line) {
          const y = baseline(notesTop, spec.notesSizePt,
            spec.notesLeadingPt, spec.notesBaselineEm);
          // jsPDF emits RTL text in visual order; anchor such
          // lines at the right margin so they read correctly,
          // as print's bidi layout right-aligns them.
          const rtl = /^[\s\d.,:;!?()[\]{}'"\u201c\u201d\u2018\u2019-]*[\u0590-\u08ff]/.test(line);
          if (rtl) {
            doc.text(pdfBidiFix(line), pageWidth - margin, y,
              { align: 'right', isInputVisual: true, isOutputVisual: true });
          } else {
            doc.text(pdfBidiFix(line), margin, y,
              { isInputVisual: true, isOutputVisual: true });
          }
        }
        notesTop += spec.notesLeadingPt;
      });
    }
    return doc.output('blob');
  }
  async function downloadPdf() {
    if (!activeChart() || totalChairCount(activeChart()) === 0) return;
    if (mode === 'labels') {
      showToast('Finish or cancel label editing before downloading a PDF.');
      return;
    }
    const chart = activeChart();
    try {
      // Render the print view (hidden chairs omitted by the
      // clone, print viewBox) for the duration of the build.
      printMode = true;
      renderChart(chart);
      const pdf = await buildChartPdf(chart);
      download(`${slugify(chart.title)}.pdf`, pdf, 'application/pdf');
      showToast('PDF downloaded.');
    } catch (error) {
      console.warn('PDF download failed:', error);
      showToast('Could not create the PDF in this browser. Print… still works.');
    } finally {
      printMode = false;
      renderChart(activeChart());
    }
  }
  elements.downloadPdfButton.addEventListener('click', downloadPdf);

  function exportDialogText() {
    const quoted = (label) => `“${label}”`;
    const link = document.createElement('a');
    link.href = 'https://www.bgreco.net/band/';
    link.textContent = 'bgreco.net/band';
    link.target = '_blank';
    link.rel = 'noopener';
    return [
      'Save the chart as a plain-text (.txt) data file to your computer. '
      + 'Reopen it later with ', quoted('Load data file…'), ' or on ', link,
      '. Treat it as private if it contains student names.'
    ];
  }

  elements.exportButton.addEventListener('click', () => {
    const chart = activeChart();
    if (!chart || totalChairCount(chart) === 0) return;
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

  // The preferred destination for an import from a shared
  // chart: the owner's library for an own link, otherwise the
  // library this tab last had open, otherwise any known
  // library. With several libraries known it is only the
  // picker's preselected radio; with exactly one it is the
  // destination. Null when no library exists yet.
  function importDestinationRecord() {
    if (appMode === 'collab' && collabSession) {
      const owner = findOwnerLibrary(collabSession.id, collabSession.key);
      if (owner) {
        const record = libraries.get(owner.record.code) || owner.record;
        libraries.set(record.code, record);
        return record;
      }
    }
    return libraries.get(tabSelection.code)
      || (browsedLibraryCode && browsedLibraryCode !== SHARED_BROWSED
        ? libraries.get(browsedLibraryCode) : null)
      || [...libraries.values()][0]
      || null;
  }

  // Confirm loading over a shared chart. Unsaved shared
  // changes prompt save-or-discard; saving happens now, but
  // discarding is only reported back ('discard') so the caller
  // can execute it once the destination is certain — cancelling
  // a later dialog must not lose the unsaved work. Returns
  // 'proceed', 'discard', or null to abort.
  async function confirmSharedImport(loadText, { alreadyConfirmed = false } = {}) {
    const current = activeChart();
    if (!isDirty()) {
      if (alreadyConfirmed) return 'proceed';
      return (await confirmAction(loadText, { confirmLabel: 'Load' }))
        ? 'proceed' : null;
    }
    const choice = await confirmAction(
      `${loadText} You have unsaved changes to “${current.title || 'Untitled chart'}”. Save them before switching, or discard them?`,
      { confirmLabel: 'Save first', altLabel: 'Discard changes' }
    );
    if (!choice) return null;
    if (choice === true) {
      await saveCollabChart();
      return isDirty() ? null : 'proceed'; // save failed or was declined
    }
    return 'discard';
  }

  // Library mode adds the loaded chart and saves it there
  // immediately; a guest session holds one chart, so loading
  // replaces it. Creation skips the undo stack either way.
  // From a shared chart, loading switches to the imported
  // chart — it never overwrites the shared one: with several
  // libraries known a picker chooses the destination, with
  // one library the import lands and saves there, and with
  // no library it becomes the guest chart. The picker comes
  // before the save-or-discard prompt, so cancelling it leaves
  // unsaved shared work exactly as it was. A snapshot link
  // follows the same destination rule because arrival by
  // link has no open library supplying the destination;
  // file and bgreco imports from an open library land there
  // directly.
  async function addImportedBgrecoChart(bgrecoChart,
    { snapshotLink = false } = {}) {
    // The chart behind a startup share link has resolved; the
    // confirmation belongs over the real destination, not the
    // loading state.
    elements.startupLoading.hidden = true;
    const chart = normalizeChart({ ...bgrecoChart, id: makeId('chart') });
    if (snapshotLink && libraries.size >= 2) {
      const preferred = library ? library.code : tabSelection.code;
      const choice = await chooseDestination({
        title: 'Load chart',
        text: `Load “${bgrecoChart.title}” as a new chart in:`,
        hint: 'It will be saved in the library you choose and open there.',
        confirmLabel: 'Load',
        preferredCode: preferred
      });
      if (!choice) return false;
      if (choice === CREATE_DESTINATION) {
        setPendingLibraryChart({ chart, kind: 'import' });
        openSaveLibraryDialog();
        return true;
      }
      const destination = libraries.get(choice) || null;
      if (!destination) {
        showToast('That library is no longer in this browser.');
        return false;
      }
      syncActiveRecord();
      browsedLibraryCode = destination.code;
      browsedChartId = chart.id;
      const destinationName = destination.payload.name || 'My charts';
      await landChartInLibrary(destination, chart, {
        activate: true, viewChart: true, immediateSave: true,
        successMessage: `Chart added and saved in “${destinationName}”.`,
        failureMessage: `Chart added to “${destinationName}”, but it couldn’t be saved yet.`
      });
      return true;
    }
    if (appMode === 'collab') {
      if (saveInFlight) {
        showToast('Wait for the save to finish, then load the chart.');
        return false;
      }
      const current = activeChart();
      let destination = null;
      let alreadyConfirmed = false;
      if (libraries.size >= 2) {
        const preferred = importDestinationRecord();
        const choice = await chooseDestination({
          title: 'Load chart',
          text: `Load “${bgrecoChart.title}” as a new chart in:`,
          hint: 'It will be saved in the library you choose and open there. The chart you are viewing stays as it is.',
          confirmLabel: 'Load',
          preferredCode: preferred && preferred.code
        });
        if (!choice) return false;
        alreadyConfirmed = true;
        if (choice === CREATE_DESTINATION) {
          const verdict = await confirmSharedImport(
            `Load “${bgrecoChart.title}” as a new chart in a new library?`,
            { alreadyConfirmed });
          if (!verdict) return false;
          // The create dialog finishes the import; a chosen
          // discard waits until the library actually exists,
          // so cancelling that dialog keeps the unsaved work.
          setPendingLibraryChart({
            chart,
            kind: 'import',
            discardCollabId: verdict === 'discard'
              ? collabSession.id : null
          });
          openSaveLibraryDialog();
          return true;
        }
        destination = libraries.get(choice) || null;
        if (!destination) {
          showToast('That library is no longer in this browser.');
          return false;
        }
      } else {
        destination = importDestinationRecord();
      }
      const loadText = destination
        ? `Load “${bgrecoChart.title}” as a new chart in “${destination.payload.name || 'My charts'}”?`
        : `Load “${bgrecoChart.title}”? It will replace “${current.title || 'Untitled chart'}” in this session.`;
      const verdict = await confirmSharedImport(loadText,
        { alreadyConfirmed });
      if (!verdict) return false;
      if (verdict === 'discard') {
        await revertActiveChart({ confirm: false, quiet: true });
      }
      const pending = capturePendingShared();
      if (destination) {
        const destinationName = destination.payload.name || 'My charts';
        await landChartInLibrary(destination, chart, {
          activate: true, viewChart: true, immediateSave: true,
          successMessage: `Chart added and saved in “${destinationName}”.`,
          failureMessage: `Chart added to “${destinationName}”, but it couldn’t be saved yet.`
        });
        if (pending) await addPendingShared(pending);
        return true;
      }
      // No library yet: out of collaboration mode with the
      // imported chart as a fresh unsaved guest chart. A
      // pending shared chart is held, so opening or creating
      // a library later still adds it to Shared with me.
      heldPendingShared = pending;
      syncActiveSharedEntry();
      writeSharedCollection();
      clearCollabSession();
      resetToGuestSession(
        { activeChartId: chart.id, charts: [chart] },
        new Map(), { clearBrowsedShared: true });
      tabSelection.sharedId = null;
      render();
      showToast('Chart loaded.');
      return true;
    }
    if (appMode === 'guest') {
      const current = activeChart();
      const warning = isDirty()
        ? `Load “${bgrecoChart.title}”? It will replace “${current.title || 'Untitled chart'}”, which has unsaved changes.`
        : `Load “${bgrecoChart.title}”? It will replace “${current.title || 'Untitled chart'}” in this guest session.`;
      if (!(await confirmAction(warning, { confirmLabel: 'Load' }))) return false;
      replaceState({ activeChartId: chart.id, charts: [chart] },
        'Chart loaded.', { recordHistory: false });
      return true;
    }
    const destinationName = library && library.name ? library.name : 'your library';
    const destination = library && library.name ? ` in “${library.name}”` : ' in your library';
    if (!(await confirmAction(`Load “${bgrecoChart.title}” as a new chart${destination}?`, { confirmLabel: 'Load' }))) return false;
    syncActiveRecord();
    const record = libraries.get(library.code);
    if (!record) return false;
    browsedLibraryCode = record.code;
    browsedChartId = chart.id;
    await landChartInLibrary(record, chart, {
      viewChart: true, immediateSave: true,
      successMessage: `Chart added and saved in “${destinationName}”.`,
      failureMessage: `Chart added to “${destinationName}”, but it couldn’t be saved yet.`
    });
    return true;
  }

  function bytesToHex(bytes) {
    return [...bytes]
      .map((byte) => byte.toString(16).padStart(2, '0')).join('');
  }
  function importAesKey(bytes) {
    return crypto.subtle.importKey(
      'raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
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
  const AES_GCM_IV_BYTES = 12;
  async function encryptPayload(key, plain) {
    const { payload, compressed } = await gzipBytes(plain);
    const iv = crypto.getRandomValues(
      new Uint8Array(AES_GCM_IV_BYTES));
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
    const bytes = TEXT_ENCODER.encode(sharePayload(chart));
    const { payload, compressed } = await gzipBytes(bytes);
    return `${compressed ? 'g' : 'u'}${bytesToBase64Url(payload)}`;
  }

  async function decodeShareChart(value) {
    const bytes = base64UrlToBytes(value.slice(1));
    if (value.startsWith('g')) {
      if (typeof DecompressionStream !== 'function') {
        throw new Error('This browser cannot decompress share links.');
      }
      return TEXT_DECODER.decode(await gunzipBytes(bytes));
    }
    if (value.startsWith('u')) return TEXT_DECODER.decode(bytes);
    throw new Error('Unknown share-link format.');
  }

  function activeCollabEntry() {
    if (appMode !== 'library') return null;
    return library.entries.get(state.activeChartId)?.collab || null;
  }
  function collabLink(collab) {
    return pageUrl() + Core.formatLinkFragment(
      { kind: Core.LINK_KIND.collab, id: collab.id, key: collab.key });
  }

  // Snapshot: the link is in the dialog as soon as it opens; there
  // is no Generate step and nothing is saved online. With a saved
  // baseline (library/collaboration), unsaved changes prompt
  // save-first, as collaboration links do; a guest chart has no
  // saved version, so the snapshot carries the chart as it stands.
  async function openSnapshotDialog() {
    const chart = activeChart();
    if (!chart || totalChairCount(chart) === 0) return;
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
    resetCopyButtons(elements.snapshotDialog);
    elements.snapshotNote.textContent = '';
    elements.snapshotInput.value = '';
    openDialog(elements.snapshotDialog);
    try {
      elements.snapshotInput.value = pageUrl()
        + Core.formatLinkFragment({ kind: Core.LINK_KIND.snapshot,
          data: await encodeShareChart(source) });
      elements.snapshotInput.focus();
      elements.snapshotInput.select();
    } catch (error) {
      console.warn('Snapshot link failed:', error);
      elements.snapshotNote.textContent = 'Could not create a snapshot link in this browser.';
    }
  }
  elements.saveLinkButton.addEventListener('click', openSnapshotDialog);
  defineDialog(elements.snapshotDialog, {
    closeButtons: [elements.snapshotCloseButton]
  });
  elements.snapshotCopy.addEventListener('click', () => copyLink(elements.snapshotInput, elements.snapshotCopy));

  // Collaboration: nothing is created on the server until Generate.
  // An already-shared chart shows its link and Stop sharing instead.
  // A collaborator (in collab mode) gets the same dialog in
  // its read-only form: the link, selected, with Copy, and
  // no Generate or Stop sharing -- those are the owner's.
  function showCollabLink(link, collaborator = false) {
    elements.collabInput.value = link || '';
    elements.collabRow.hidden = !link;
    elements.collabGenerate.hidden = Boolean(link) || collaborator;
    if (!link) elements.collabGenerate.disabled = false;
    elements.collabStopButton.hidden = collaborator
      || !activeCollabEntry();
  }
  function openCollabDialog() {
    resetCopyButtons(elements.collabDialog);
    elements.collabNote.textContent = '';
    const collaborator = appMode === 'collab' && Boolean(collabSession);
    elements.collabDialogTitle.textContent = collaborator
      ? 'Sharing link' : 'Share access';
    elements.collabHint.textContent = collaborator
      ? 'Everyone with the link can edit.'
      : 'Anyone with this link can edit the live chart. '
        + 'Changes are saved in your library and visible to '
        + 'everyone with the link.';
    const existing = activeCollabEntry();
    showCollabLink(collaborator
      ? collabLink(collabSession)
      : existing ? collabLink(existing) : '', collaborator);
    openDialog(elements.collabDialog);
    if (collaborator) {
      elements.collabInput.focus();
      elements.collabInput.select();
    }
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
  defineDialog(elements.collabDialog, {
    closeButtons: [elements.collabCloseButton]
  });
  elements.collabCopy.addEventListener('click', () => copyLink(elements.collabInput, elements.collabCopy));

  // Startup link resolution (and every store request) gets a
  // deadline, so a hung connection falls through to the existing
  // offline/dead-link handling instead of a blank loading state.
  const FETCH_TIMEOUT_MS = 10000;
  const FETCH_MERGE_MAX_ATTEMPTS = 3;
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

  async function importChartFromShareLink(hash = window.location.hash) {
    const link = Core.classifyLink(hash, { hashOnly: true });
    if (link.kind !== Core.LINK_KIND.snapshot) return;
    try {
      const text = await decodeShareChart(link.data);
      const sharedChart = chartFromShareText(text);
      if (!sharedChart) throw new Error('Share link did not contain a chart.');
      await addImportedBgrecoChart(sharedChart, { snapshotLink: true });
      window.history.replaceState(null, '', pageUrl());
    } catch (error) {
      console.error(error);
      showToast('That share link could not be read.');
    }
  }

  elements.importButton.addEventListener('click', () => {
    showFileDialog({
      title: 'Load data file',
      text: appMode === 'guest' || (appMode === 'collab' && !importDestinationRecord())
        ? 'Select a saved chart from your computer. It will replace the chart in this session.'
        : 'Select a saved chart from your computer. It will be added and saved as a new chart.',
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
    elements.urlImportInstructions.textContent =
      appMode === 'guest' || (appMode === 'collab' && !importDestinationRecord())
        ? 'Paste a bgreco.net chart URL. The chart is fetched from bgreco.net and replaces the chart in this session.'
        : 'Paste a bgreco.net chart URL. The chart is fetched from bgreco.net and saved in your library as a new chart.';
    mode = 'url';
    elements.urlImportError.hidden = true;
    elements.urlImportError.textContent = '';
    render();
    elements.bgrecoUrlInput.focus();
    elements.bgrecoUrlInput.select();
  });

  defineDialog(elements.urlDialog, {
    closeButtons: [elements.urlCancelButton],
    dismiss: closeUrlImporter
  });
  elements.urlDialog.addEventListener('close', () => {
    if (mode === 'url') { mode = 'main'; render(); }
  });
  elements.bgrecoUrlInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      elements.urlImportButton.click();
    }
  });

  elements.urlImportButton.addEventListener('click', async () => {
    const classified = Core.classifyLink(elements.bgrecoUrlInput.value);
    const parsed = classified.kind === Core.LINK_KIND.bgreco
      ? classified : null;
    if (!parsed) {
      showUrlImportError(`That is not a bgreco chart URL with a ${Core.LINK_FORMAT.bgrecoIdLength}-character chart ID.`);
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
          const response = await fetchWithTimeout(parsed.url);
          if (!response.ok) throw new Error(`bgreco.net returned ${response.status}`);
          html = await response.text();
        } catch (directError) {
          // Optional Netlify deployment: a same-origin function can fetch
          // bgreco.net server-side, avoiding browser CORS restrictions.
          const proxy = await fetchWithTimeout(`/.netlify/functions/bgreco-chart?url=${encodeURIComponent(parsed.url)}`);
          if (proxy.status === 429) {
            throw statusError(429, 'rate limited');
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
        ? RATE_LIMIT_MESSAGE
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
    return jsonResponseData(response, (status) => status === 429
      ? RATE_LIMIT_MESSAGE
      : `Store server returned ${status}`);
  }

  // A 429 gets its own wording wherever a server action fails;
  // other failures keep the action-specific message.
  function serverErrorMessage(error, fallback) {
    return error && error.status === 429
      ? RATE_LIMIT_MESSAGE
      : fallback;
  }

  // A 413 from the account function means the remembering
  // storage itself is full: retrying unchanged will not help,
  // so it never shares wording with a transient failure.
  function accountCapacityMessage(error, capacityMessage, fallback) {
    if (error && error.status === 413) return capacityMessage;
    return serverErrorMessage(error, fallback);
  }

  function randomCode() {
    // A library code is 32 random bytes (see Core.LINK_FORMAT):
    // it is both the link secret and the encryption key.
    return bytesToBase64Url(crypto.getRandomValues(
      new Uint8Array(Core.LINK_FORMAT.libraryCodeBytes)));
  }

  // The named library-code question storage validators and
  // the open dialog ask, answered by the classifier. A
  // pasted collaboration or snapshot
  // link is not a library code, however its characters
  // happen to strip down.
  function parseLibraryCode(value) {
    const link = Core.classifyLink(value);
    return link.kind === Core.LINK_KIND.library ? link.code : null;
  }

  function validCollabRef(value) {
    return Boolean(value)
      && Core.LINK_PATTERNS.collabId.test(value.id || '')
      && Core.LINK_PATTERNS.collabKey.test(value.key || '');
  }

  async function libraryIdAndKey(code) {
    const secret = base64UrlToBytes(code);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', secret));
    const id = bytesToHex(
      digest.slice(0, Core.LINK_FORMAT.libraryIdHexLength / 2));
    const key = await importAesKey(secret);
    return { id, key };
  }

  function pageUrl() {
    return window.location.origin + window.location.pathname;
  }

  function libraryLink(code) {
    return pageUrl() + Core.formatLinkFragment(
      { kind: Core.LINK_KIND.library, code });
  }

  async function sha256Hex(text) {
    const digest = new Uint8Array(
      await crypto.subtle.digest('SHA-256', TEXT_ENCODER.encode(text))
    );
    return bytesToHex(digest);
  }

  // ---- Guest session storage ----
  // Session storage is the truth; a local-storage mirror exists only
  // so a crash can recover. A clean close (pagehide) deletes the
  // mirror, so nothing guest remains on the device.
  function guestSnapshot() {
    return JSON.stringify({
      activeChartId: state.activeChartId,
      charts: state.charts,
      saved: Object.fromEntries(savedCharts),
      history: historyStacks,
      pendingShared: heldPendingShared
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
  function persistCollabSession({ broadcast = true } = {}) {
    if (!collabSession || collabSession.dead) return;
    try {
      window.sessionStorage.setItem(COLLAB_SESSION_KEY, JSON.stringify({
        id: collabSession.id,
        key: collabSession.key,
        baseUpdatedAt: collabSession.baseUpdatedAt,
        chart: activeChart(),
        saved: savedCharts.get(state.activeChartId) || null,
        history: historyStacks,
        pendingShared: Boolean(collabSession.pendingShared)
      }));
      if (broadcast) broadcastCollabSession();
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
      if (!validCollabRef(parsed)) return null;
      const chart = normalizeChart(parsed.chart);
      if (!chart) return null;
      // A collaboration chart's identity is its link ID:
      // the chart object carries shared-<id> in every tab.
      // A stored session whose chart carries any other ID
      // canonicalizes chart and baseline here, and history
      // rekeys on activate.
      chart.id = sharedChartId(parsed.id);
      const storedSaved = typeof parsed.saved === 'string'
        ? parsed.saved : null;
      const saved = storedSaved
        ? baselineWithId(storedSaved, chart.id) : null;
      return {
        id: parsed.id,
        key: parsed.key,
        baseUpdatedAt: parsed.baseUpdatedAt || null,
        chart,
        saved,
        history: parsed.history || null,
        pendingShared: Boolean(parsed.pendingShared)
      };
    } catch { return null; }
  }

  function restoreGuestSnapshot(text) {
    const parsed = JSON.parse(text);
    if (!parsed || !Array.isArray(parsed.charts) || !parsed.charts.length) return false;
    const charts = parsed.charts.map((chart) => normalizeChart(chart))
      .filter(Boolean);
    if (!charts.length) return false;
    // One guest chart: keep the active one if the stored
    // session somehow holds several.
    const chart = charts.find((item) => item.id === parsed.activeChartId) || charts[0];
    state = { activeChartId: chart.id, charts: [chart] };
    savedCharts = new Map(Object.entries(parsed.saved || {})
      .filter(([id]) => id === chart.id));
    restoreHistory(parsed.history);
    const pending = parsed.pendingShared;
    heldPendingShared = validCollabRef(pending)
      && normalizeChart(pending.chart)
      ? pending : null;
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


  // ---- Shared with me ----
  // Other people's collaboration links, collected in one
  // pseudo-library that always sits last in the switcher. It
  // is deliberately not a library record: there is no library
  // code, no server library object, and no Edit/Share/New/
  // Duplicate/Delete, because the charts belong to their
  // owners. Each entry keeps its link, cached chart, saved
  // baseline, and undo history, so unsaved work survives
  // switching exactly as it does between library charts.
  // Remembering is collection-wide: in this browser (local
  // storage), this tab only (session storage plus broadcast
  // to tabs already open), or with Google (the account
  // function stores the links, server-trusted like library
  // codes). Removing an entry only forgets the link here and
  // in the account; a removal tombstone stops another signed-in
  // device resurrecting it. It never stops sharing or deletes
  // the owner's chart.
  const SHARED_BROWSED = '__shared__';
  const sharedChartId = (id) => `shared-${id}`;
  function cloneWithId(chart, id) {
    const copy = clone(chart);
    copy.id = id;
    return copy;
  }
  // A saved baseline is chart JSON text; rekeying it to a
  // different chart identity rewrites only its id field.
  // Unparseable text falls back as the caller specifies.
  function baselineWithId(saved, id, fallback = saved) {
    try {
      const parsed = JSON.parse(saved);
      parsed.id = id;
      return JSON.stringify(parsed);
    } catch { return fallback; }
  }
  function syncActiveState() {
    syncActiveRecord();
    syncActiveSharedEntry();
  }
  // Dirtiness of this entry copy, judged from its own chart
  // and baseline — never from the screen, which may be
  // showing a different state of the same chart in this tab
  // while another tab's unsaved edit sits in the entry.
  function sharedEntryDirty(entry) {
    return dirtyAgainstBaseline(entry && entry.chart,
      entry && entry.saved, { noChartDirty: false });
  }
  function sharedCollectionDirty() {
    syncActiveSharedEntry();
    return [...sharedEntries.values()].some(sharedEntryDirty);
  }
  function otherSharedUnsaved() {
    syncActiveSharedEntry();
    return [...sharedEntries.values()].some((entry) =>
      !(appMode === 'collab' && collabSession
        && collabSession.id === entry.id) && sharedEntryDirty(entry));
  }
  function syncActiveSharedEntry() {
    if (appMode !== 'collab' || !collabSession) return null;
    const entry = sharedEntries.get(collabSession.id);
    if (!entry) return null;
    // An entry newer than the last state this tab synced is
    // another tab's work this screen has not adopted yet;
    // syncing the stale screen over it would read as an
    // intentional revert in the collection merge.
    if (entry.chart && entry.updatedAt
      && collabSession.syncedEntryAt
      && entry.updatedAt > collabSession.syncedEntryAt) {
      const screen = cloneWithId(activeChart(),
        sharedChartId(entry.id));
      if (!sameChartData(screen, entry.chart)) return entry;
    }
    const chart = cloneWithId(activeChart(),
      sharedChartId(entry.id));
    entry.chart = chart;
    entry.title = chart.title || 'Untitled chart';
    entry.key = collabSession.key;
    entry.baseUpdatedAt = collabSession.baseUpdatedAt || null;
    entry.dead = Boolean(collabSession.dead);
    const saved = savedCharts.get(state.activeChartId) || null;
    entry.saved = saved ? baselineWithId(saved, chart.id) : null;
    entry.history = clone(historyStacks);
    // History stacks are keyed by this tab's chart id; the
    // collection keys them by the stable shared id.
    if (state.activeChartId !== chart.id
      && entry.history[state.activeChartId]) {
      entry.history = rekeyHistory(entry.history, chart.id);
    }
    collabSession.syncedEntryAt = entry.updatedAt || null;
    return entry;
  }
  function touchSharedModified(when = nowIso()) {
    if (appMode !== 'collab' || !collabSession) return;
    const entry = syncActiveSharedEntry();
    if (entry) {
      entry.modifiedAt = when;
      entry.updatedAt = when;
      collabSession.syncedEntryAt = when;
    }
  }
  function serializeSharedEntry(entry) {
    return {
      id: entry.id, key: entry.key,
      title: entry.title || 'Untitled chart',
      chart: entry.chart ? clone(entry.chart) : null,
      saved: entry.saved || null,
      baseUpdatedAt: entry.baseUpdatedAt || null,
      modifiedAt: entry.modifiedAt || null,
      updatedAt: entry.updatedAt || entry.modifiedAt || null,
      dead: Boolean(entry.dead),
      history: entry.history ? clone(entry.history) : {}
    };
  }
  function parseSharedEntry(raw) {
    if (!validCollabRef(raw)) return null;
    let chart = raw.chart ? normalizeChart(raw.chart) : null;
    if (chart) chart.id = sharedChartId(raw.id);
    const storedSaved = typeof raw.saved === 'string'
      ? raw.saved : null;
    const saved = storedSaved
      ? baselineWithId(storedSaved, sharedChartId(raw.id), null)
      : null;
    return {
      id: raw.id, key: raw.key,
      title: String(raw.title || (chart && chart.title)
        || 'Untitled chart').slice(0, LIMITS.maxTitleLength),
      chart, saved,
      baseUpdatedAt: validTimestamp(raw.baseUpdatedAt),
      modifiedAt: validTimestamp(raw.modifiedAt),
      updatedAt: validTimestamp(raw.updatedAt)
        || validTimestamp(raw.modifiedAt),
      dead: Boolean(raw.dead),
      history: sanitizeHistory(raw.history, { deep: false })
    };
  }
  function serializeSharedCollection({ syncActive = true } = {}) {
    // Merge-internal serializes pass syncActive: false: the
    // merged entry may be another tab's later clean copy, and
    // syncing this tab's stale on-screen chart into it would
    // resurrect discarded work under the clean copy's newer
    // timestamp.
    if (syncActive) syncActiveSharedEntry();
    return {
      version: 1,
      keep: Boolean(sharedKeep),
      entries: [...sharedEntries.values()].map(serializeSharedEntry),
      removed: [...sharedRemoved.values()].map((entry) => ({
        id: entry.id, key: entry.key, title: entry.title,
        removedAt: entry.removedAt, updatedAt: entry.removedAt
      }))
    };
  }
  function parseSharedCollection(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const entries = new Map();
    for (const item of Array.isArray(raw.entries) ? raw.entries : []) {
      const entry = parseSharedEntry(item);
      if (entry) entries.set(entry.id, entry);
    }
    const removed = new Map();
    for (const item of Array.isArray(raw.removed) ? raw.removed : []) {
      if (validCollabRef(item)
        && validTimestamp(item.removedAt)) {
        removed.set(item.id, {
          id: item.id, key: item.key,
          title: String(item.title || 'Untitled chart').slice(0, LIMITS.maxTitleLength),
          removedAt: item.removedAt
        });
      }
    }
    return { keep: Boolean(raw.keep), entries, removed };
  }
  function readStoredSharedCollection() {
    let local = null;
    let session = null;
    try {
      const text = window.localStorage.getItem(SHARED_CACHE_KEY);
      if (text) local = parseSharedCollection(JSON.parse(text));
    } catch { /* unreadable: treat as empty */ }
    try {
      const text = window.sessionStorage.getItem(SHARED_CACHE_KEY);
      if (text) session = parseSharedCollection(JSON.parse(text));
    } catch { /* unreadable: treat as empty */ }
    if (local && session) {
      // A remembered collection wins over a stale session
      // copy, as with library records.
      return { collection: local, source: 'local' };
    }
    if (local) return { collection: local, source: 'local' };
    if (session) return { collection: session, source: 'session' };
    return { collection: null, source: null };
  }
  function sharedStateTime(entry) {
    return latestTimestamp(entry && entry.updatedAt,
      entry && entry.removedAt, entry && entry.modifiedAt) || '';
  }
  // Three-way merge per entry, like the libraries cache: a
  // stale tab writing on every edit must not clobber an
  // addition, removal, remember toggle, or unsaved shared
  // chart from another tab.
  function mergeSharedCollections(base, ours, stored) {
    const baseEntries = base ? base.entries : new Map();
    const baseRemoved = base ? base.removed : new Map();
    const entries = new Map();
    const removed = new Map();
    const ids = new Set([
      ...baseEntries.keys(), ...ours.entries.keys(),
      ...(stored ? stored.entries.keys() : []),
      ...baseRemoved.keys(), ...ours.removed.keys(),
      ...(stored ? stored.removed.keys() : [])
    ]);
    const entryText = (entry) => entry
      ? JSON.stringify(serializeSharedEntry(entry)) : null;
    const removedText = (entry) => entry
      ? JSON.stringify(entry) : null;
    for (const id of ids) {
      const b = baseEntries.get(id);
      const o = ours.entries.get(id);
      const s = stored ? stored.entries.get(id) : null;
      const br = baseRemoved.get(id);
      const orr = ours.removed.get(id);
      const sr = stored ? stored.removed.get(id) : null;
      let entry = null;
      let tombstone = null;
      const pick = threeWay(entryText(b), entryText(o), entryText(s));
      if (pick !== undefined) {
        entry = pick === entryText(o) ? o : s;
        // A copy older than the base is a stale write or a
        // delayed event, not a change: it must not undo the
        // state both tabs had already agreed on.
        if (b && entry && sharedStateTime(entry) < sharedStateTime(b)) {
          entry = entry === o ? s : o;
        }
      } else if (!o) entry = s;
      else if (!s) entry = o;
      else if (sharedEntryDirty(s) && !sharedEntryDirty(o)) {
        // Unsaved work wins, unless the clean copy is later:
        // a save or discard in another tab must not be undone
        // by this tab's older dirty copy.
        entry = sharedStateTime(o) > sharedStateTime(s) ? o : s;
      } else if (!sharedEntryDirty(s) && sharedEntryDirty(o)) {
        entry = sharedStateTime(s) > sharedStateTime(o) ? s : o;
      } else {
        // Both copies changed the same way (history stacks
        // differ per tab even when the chart does not): the
        // later copy wins, and a tie goes to the stored copy
        // so adoption converges instead of each tab rewriting
        // its own version and waking the other forever.
        entry = sharedStateTime(s) >= sharedStateTime(o) ? s : o;
      }
      const removedPick = threeWay(
        removedText(br), removedText(orr), removedText(sr));
      if (removedPick !== undefined) {
        tombstone = removedPick === removedText(orr) ? orr : sr;
      } else {
        tombstone = [orr, sr].filter(Boolean)
          .sort((a, b2) => sharedStateTime(a)
            .localeCompare(sharedStateTime(b2))).pop() || null;
      }
      if (entry && tombstone) {
        // The later state wins, except unsaved work here is
        // never silently dropped by a removal elsewhere.
        if (sharedStateTime(tombstone) >= sharedStateTime(entry)
          && !sharedEntryDirty(entry)) {
          entry = null;
        } else {
          tombstone = null;
          if (sharedStateTime(entry) <= sharedStateTime(tombstone || {})) {
            entry.updatedAt = nowIso();
          }
        }
      }
      if (entry) entries.set(id, entry);
      if (tombstone) removed.set(id, tombstone);
    }
    const keepPick = threeWay(
      base ? base.keep : undefined, ours.keep,
      stored ? stored.keep : undefined);
    return {
      keep: keepPick !== undefined ? keepPick : ours.keep,
      entries, removed
    };
  }
  let lastSharedBroadcast = null;
  function broadcastSharedCollection(collection) {
    if (!tabSyncChannel) return;
    const text = JSON.stringify(collection);
    if (text === lastSharedBroadcast) return;
    lastSharedBroadcast = text;
    try {
      tabSyncChannel.postMessage({ kind: 'shared-collection', collection });
    } catch { /* ignore */ }
  }
  function persistSharedCollection(collection) {
    try {
      if (!collection.entries.length && !collection.removed.length) {
        window.localStorage.removeItem(SHARED_CACHE_KEY);
        window.sessionStorage.removeItem(SHARED_CACHE_KEY);
      } else {
        const storage = collection.keep
          ? window.localStorage : window.sessionStorage;
        const other = collection.keep
          ? window.sessionStorage : window.localStorage;
        const text = JSON.stringify(collection);
        // Writing identical text would still wake other tabs
        // in some browsers; cross-tab adoption renders, which
        // writes, which must not wake this tab's peers again.
        if (storage.getItem(SHARED_CACHE_KEY) !== text) {
          storage.setItem(SHARED_CACHE_KEY, text);
        }
        if (other.getItem(SHARED_CACHE_KEY) !== null) {
          other.removeItem(SHARED_CACHE_KEY);
        }
      }
    } catch (error) {
      console.warn('Could not keep Shared with me in this browser.', error);
    }
  }
  function writeSharedCollection({ broadcast = true } = {}) {
    if (!storageReady) return;
    const ours = parseSharedCollection(serializeSharedCollection());
    const stored = readStoredSharedCollection().collection;
    const merged = mergeSharedCollections(sharedCacheBase, ours, stored);
    sharedEntries = merged.entries;
    sharedRemoved = merged.removed;
    sharedKeep = merged.keep;
    const collection = serializeSharedCollection({ syncActive: false });
    sharedCacheBase = parseSharedCollection(collection);
    persistSharedCollection(collection);
    // Session-only collections reach tabs already open over
    // the channel, which persists nothing; remembered ones
    // arrive by storage event. Broadcasting both is harmless
    // (the merge is idempotent) and covers the keep toggle.
    if (broadcast) broadcastSharedCollection(collection);
  }
  function loadSharedCache() {
    const { collection } = readStoredSharedCollection();
    if (!collection) return;
    sharedEntries = collection.entries;
    sharedRemoved = collection.removed;
    sharedKeep = collection.keep;
    sharedCacheBase = parseSharedCollection(
      serializeSharedCollection());
  }
  function forgetSharedCollection({ broadcast = true } = {}) {
    sharedEntries = new Map();
    sharedRemoved = new Map();
    sharedKeep = false;
    sharedCacheBase = null;
    browsedSharedId = null;
    if (browsedLibraryCode === SHARED_BROWSED) {
      browsedLibraryCode = library ? library.code : null;
    }
    persistSharedCollection(
      { version: 1, keep: false, entries: [], removed: [] });
    if (broadcast) {
      broadcastSharedCollection(
        { version: 1, keep: false, entries: [], removed: [] });
    }
  }
  function activeSharedSnapshot() {
    const id = appMode === 'collab' && collabSession
      ? collabSession.id : null;
    const entry = id ? sharedEntries.get(id) : null;
    return {
      id, wasPresent: Boolean(entry),
      dirty: entry ? sharedEntryDirty(entry) || isDirty() : false
    };
  }
  // One removal-elsewhere rule for every source (another
  // tab, the Google account): a clean open chart leaves, a
  // dirty one stays as pending work rather than vanishing.
  function reconcileActiveSharedRemoval(snapshot, where) {
    if (!snapshot.id || !snapshot.wasPresent
      || sharedEntries.has(snapshot.id)
      || appMode !== 'collab' || !collabSession
      || collabSession.id !== snapshot.id) return false;
    if (snapshot.dirty) {
      collabSession.pendingShared = true;
      persistCollabSession();
      showToast(`This shared chart was removed from Shared with me ${where}. Your unsaved changes here are kept.`);
      render();
    } else {
      showToast(`This shared chart was removed from Shared with me ${where}.`);
      leaveSharedChart();
    }
    return true;
  }
  // A shared chart whose owner library is known on this
  // device is not "shared with me" at all: it is the user's
  // own chart. Drop it from the collection (with a tombstone,
  // so the account forgets it too) whenever that library
  // arrives after the link was saved.
  function pruneOwnSharedEntries() {
    let changed = false;
    for (const entry of [...sharedEntries.values()]) {
      if (findOwnerLibrary(entry.id, entry.key)) {
        sharedEntries.delete(entry.id);
        sharedRemoved.set(entry.id, {
          id: entry.id, key: entry.key, title: entry.title,
          removedAt: nowIso()
        });
        changed = true;
      }
    }
    if (changed) writeSharedCollection();
    return changed;
  }
  function accountSharedPayload() {
    syncActiveSharedEntry();
    return [
      ...[...sharedEntries.values()].map((entry) => ({
        id: entry.id, key: entry.key, title: entry.title,
        updatedAt: entry.updatedAt || entry.modifiedAt || nowIso()
      })),
      ...[...sharedRemoved.values()].map((entry) => ({
        id: entry.id, key: entry.key, title: entry.title,
        updatedAt: entry.removedAt, removedAt: entry.removedAt
      }))
    ];
  }
  // Merge the account's remembered sharing links with this
  // browser's. A removal tombstone beats an older live copy;
  // unsaved work here beats a tombstone from another device
  // (it is re-uploaded live rather than silently dropped).
  // Entries new to this browser fetch their chart now, so the
  // switcher can show a real title; a dead link stays listed
  // as no longer working instead of disappearing.
  async function mergeAccountShared(accountShared) {
    accountSharedEntries = Array.isArray(accountShared)
      ? accountShared : [];
    const active = activeSharedSnapshot();
    pruneOwnSharedEntries();
    let changed = false;
    for (const item of accountSharedEntries) {
      if (!validCollabRef(item)) continue;
      const local = sharedEntries.get(item.id);
      const localRemoved = sharedRemoved.get(item.id);
      if (item.removedAt) {
        if (local && sharedEntryDirty(local)) {
          local.updatedAt = nowIso();
          changed = true;
          continue;
        }
        if (local
          && sharedStateTime(item) >= sharedStateTime(local)) {
          sharedEntries.delete(item.id);
          changed = true;
        }
        if (!localRemoved
          || item.removedAt > localRemoved.removedAt) {
          sharedRemoved.set(item.id, {
            id: item.id, key: item.key,
            title: String(item.title || 'Untitled chart')
              .slice(0, LIMITS.maxTitleLength),
            removedAt: item.removedAt
          });
          changed = true;
        }
        continue;
      }
      if (localRemoved
        && sharedStateTime(localRemoved) >= sharedStateTime(item)) {
        continue; // removed here after that copy was saved
      }
      if (localRemoved) {
        sharedRemoved.delete(item.id);
        changed = true;
      }
      if (findOwnerLibrary(item.id, item.key)) {
        sharedRemoved.set(item.id, {
          id: item.id, key: item.key,
          title: item.title || 'Untitled chart',
          removedAt: nowIso()
        });
        changed = true;
        continue;
      }
      if (local) {
        if (item.title && item.title !== local.title
          && !sharedEntryDirty(local)) {
          local.title = item.title;
          changed = true;
        }
        continue;
      }
      const entry = {
        id: item.id, key: item.key,
        title: item.title || 'Untitled chart',
        chart: null, saved: null, baseUpdatedAt: null,
        modifiedAt: validTimestamp(item.updatedAt),
        updatedAt: validTimestamp(item.updatedAt) || nowIso(),
        dead: false, history: {}
      };
      try {
        const { payload, chart } = await fetchCollabChart(
          item.id, item.key);
        if (chart) {
          entry.chart = chart;
          entry.title = chart.title || entry.title;
          entry.saved = JSON.stringify(chart);
          entry.baseUpdatedAt = payload.updatedAt;
          entry.modifiedAt = payload.updatedAt;
        }
      } catch (error) {
        if (isGone(error)) {
          entry.dead = true;
        } else {
          console.warn('Could not fetch a shared chart:', error);
        }
      }
      sharedEntries.set(item.id, entry);
      changed = true;
    }
    if (sharedEntries.size) sharedKeep = true;
    const payload = accountSharedPayload();
    if (payload.length || changed) {
      const data = await accountRequest('POST', { shared: payload });
      if (data && Array.isArray(data.shared)) {
        accountSharedEntries = data.shared;
      }
    }
    writeSharedCollection();
    reconcileActiveSharedRemoval(active, 'on another device');
    return changed;
  }
  let queuedSharedPopup = null;
  function showRememberSharedPopup(entry) {
    if (document.querySelector('dialog[open]')) {
      queuedSharedPopup = entry;
      return;
    }
    elements.rememberSharedText.replaceChildren(
      `You opened “${entry.title}” from its collaboration link. It has been added to `,
      (() => {
        const strong = document.createElement('strong');
        strong.textContent = 'Shared with me';
        return strong;
      })(),
      '. Remember it in this browser so it is here next time?');
    elements.rememberSharedCheckbox.checked = true;
    openDialog(elements.rememberSharedDialog);
    elements.rememberSharedDoneButton.focus();
  }
  function showSharedAddedNotice(entry) {
    elements.sharedAddedText.textContent =
      `“${entry.title}” was added to Shared with me in your Google account.`;
    openDialog(elements.sharedAddedDialog);
    elements.sharedAddedDoneButton.focus();
  }
  // One way into the collection, whether the chart is on
  // screen now or was held pending while a guest had no
  // library: build the entry the same way, then settle
  // remembering the same way. Signed in it is added to the
  // account (with a notice on a direct open); signed out it
  // is added under the collection's existing remember
  // choice, asking the must-answer question only when the
  // collection is first created.
  function makeSharedEntry({ id, key, chart, saved = null,
    history = null, baseUpdatedAt = null, dead = false }) {
    const copy = cloneWithId(chart, sharedChartId(id));
    const baseline = saved
      ? baselineWithId(saved, copy.id, null) : null;
    return {
      id, key, title: copy.title || 'Untitled chart',
      chart: copy, saved: baseline,
      baseUpdatedAt: baseUpdatedAt || null,
      modifiedAt: baseUpdatedAt || nowIso(),
      updatedAt: nowIso(), dead: Boolean(dead),
      history: rekeyHistory(history, copy.id)
    };
  }
  function capturePendingShared() {
    if (appMode === 'guest' && heldPendingShared) {
      return clone(heldPendingShared);
    }
    if (appMode !== 'collab' || !collabSession
      || !collabSession.pendingShared) return null;
    return {
      id: collabSession.id, key: collabSession.key,
      baseUpdatedAt: collabSession.baseUpdatedAt,
      chart: clone(activeChart()),
      saved: savedCharts.get(state.activeChartId) || null,
      history: clone(historyStacks),
      dead: Boolean(collabSession.dead)
    };
  }
  async function settleSharedEntry(entry, { direct = false } = {}) {
    const knownCollection = sharedEntries.size > 0
      || sharedRemoved.size > 0;
    const existing = sharedEntries.get(entry.id);
    const wasInAccount = accountSharedEntries.some((item) =>
      item.id === entry.id && !item.removedAt);
    if (!existing) {
      sharedEntries.set(entry.id, entry);
      sharedRemoved.delete(entry.id);
    }
    const settled = sharedEntries.get(entry.id);
    syncActiveSharedEntry();
    settled.updatedAt = nowIso();
    browsedSharedId = settled.id;
    if (identityUser) {
      sharedKeep = true;
      writeSharedCollection();
      render();
      try {
        await mergeAccountShared(accountSharedEntries);
      } catch (error) {
        console.warn('Could not remember the shared chart with Google:', error);
        if (direct) {
          showToast(accountCapacityMessage(error,
            `Added “${settled.title}” to Shared with me, but Google remembering storage is full, so Google could not remember it. Remove remembered libraries or shared charts you no longer need, then try again.`,
            `Added “${settled.title}” to Shared with me, but Google could not remember it yet.`));
        }
        return settled;
      }
      render();
      if (direct && !wasInAccount
        && sharedEntries.has(settled.id)) {
        showSharedAddedNotice(settled);
      }
      return settled;
    }
    if (!knownCollection) sharedKeep = false;
    writeSharedCollection();
    render();
    if (!knownCollection) showRememberSharedPopup(settled);
    else if (direct && !existing) {
      showToast(`Added “${settled.title}” to Shared with me.`);
    }
    return settled;
  }
  // A guest shared chart held pending until a library
  // exists: add it in the background, without yanking the
  // user off the library they just opened or created.
  async function addPendingShared(pending) {
    if (!pending) return;
    if (heldPendingShared && heldPendingShared.id === pending.id) {
      heldPendingShared = null;
    }
    if (findOwnerLibrary(pending.id, pending.key)) return;
    await settleSharedEntry(makeSharedEntry(pending));
  }
  // Settle the collaboration chart on screen into Shared
  // with me, or leave it pending: a guest with no library
  // gets no collection until a library exists, at which
  // point this runs again and the chart is added.
  async function settleCurrentCollabShared({ direct = false } = {}) {
    if (appMode !== 'collab' || !collabSession) return false;
    const owner = findOwnerLibrary(collabSession.id, collabSession.key);
    if (collabSession.ownerChartId || owner) {
      collabSession.ownerChartId = owner?.chartId
        || collabSession.ownerChartId;
      pruneOwnSharedEntries();
      render();
      return false;
    }
    if (!libraries.size && !identityUser) {
      collabSession.pendingShared = true;
      persistCollabSession();
      render();
      return false;
    }
    collabSession.pendingShared = false;
    await settleSharedEntry(makeSharedEntry({
      id: collabSession.id, key: collabSession.key,
      chart: activeChart(),
      saved: savedCharts.get(state.activeChartId) || null,
      history: historyStacks,
      baseUpdatedAt: collabSession.baseUpdatedAt,
      dead: collabSession.dead
    }), { direct });
    return true;
  }
  // Fetching a collaboration chart always lands it under
  // its stable shared-<id> identity unless a caller names
  // a different document (the owner's library chart is a
  // separate document with its own ID).
  async function fetchCollabChart(id, key,
    chartId = sharedChartId(id)) {
    const payload = await storeRequest('collab', id, 'GET');
    const chart = await chartFromCollabPayload(payload, key, chartId);
    if (!chart) throw new Error('Collaboration link did not contain a chart.');
    return { payload, chart };
  }
  // One way to put a collaboration chart on screen, whether
  // it came from the collection, a direct link, or a stored
  // session: same session shape, baseline, history, and
  // browsed state every time.
  function activateCollabChart({ id, key, chart, saved = null,
    history = null, baseUpdatedAt = null, dead = false,
    pendingShared = false }) {
    syncActiveState();
    if (appMode === 'library') writeLibraryCache();
    appMode = 'collab';
    library = null;
    collabSession = {
      id, key, baseUpdatedAt: baseUpdatedAt || null,
      ownerChartId: findOwnerLibrary(id, key)?.chartId || null,
      dead: Boolean(dead), pendingShared: Boolean(pendingShared)
    };
    state = { activeChartId: chart.id, charts: [chart] };
    savedCharts = new Map(saved ? [[chart.id, saved]] : []);
    historyStacks = rekeyHistory(history, chart.id);
    browsedSharedId = id;
    browsedChartId = chart.id;
    if (sharedEntries.has(id)) browsedLibraryCode = SHARED_BROWSED;
    tabSelection.sharedId = id;
    noteTabSelection();
    resetMode();
    persistCollabSession();
    render();
  }
  async function refreshSharedEntry(entry) {
    let payload;
    let fetchedChart;
    try {
      ({ payload, chart: fetchedChart } = await fetchCollabChart(
        entry.id, entry.key));
    } catch (error) {
      if (isGone(error)) {
        entry.dead = true;
        if (appMode === 'collab' && collabSession
          && collabSession.id === entry.id) {
          collabSession.dead = true;
          clearCollabSession();
        }
        writeSharedCollection();
        render();
        return false;
      }
      throw error;
    }
    entry.dead = false;
    if (payload.updatedAt && payload.updatedAt !== entry.baseUpdatedAt) {
      const chart = fetchedChart;
      if (chart) {
        if (sharedEntryDirty(entry)
          || (appMode === 'collab' && collabSession
            && collabSession.id === entry.id && isDirty())) {
          showToast('A newer version of this shared chart was saved. Revert or save your changes to see it.');
        } else {
          entry.chart = chart;
          entry.title = chart.title || 'Untitled chart';
          entry.saved = JSON.stringify(chart);
          entry.baseUpdatedAt = payload.updatedAt;
          entry.modifiedAt = payload.updatedAt;
          entry.updatedAt = nowIso();
          if (appMode === 'collab' && collabSession
            && collabSession.id === entry.id) {
            activateCollabChart({
              id: entry.id, key: entry.key, chart: clone(chart),
              saved: JSON.stringify(chart), history: historyStacks,
              baseUpdatedAt: payload.updatedAt
            });
          }
          showToast('Updated from collaboration link.');
        }
      }
    }
    writeSharedCollection();
    render();
    return true;
  }
  // Open a saved shared chart, preserving whatever is on
  // screen (a library, another shared chart, or a guest
  // chart) exactly as switching libraries does.
  async function openSharedEntry(id, { refresh = true } = {}) {
    catchUpTabSync();
    const entry = sharedEntries.get(id);
    if (!entry) return false;
    if (saveInFlight) {
      showToast('Wait for the save to finish, then switch charts.');
      return false;
    }
    if (!entry.chart) {
      try {
        if (!await refreshSharedEntry(entry) || !entry.chart) {
          showToast('That sharing link no longer works.');
          renderLibraryPanel();
          return false;
        }
      } catch (error) {
        showToast(serverErrorMessage(error,
          'Could not open that shared chart. Check your connection.'));
        return false;
      }
    }
    const chart = cloneWithId(entry.chart, sharedChartId(entry.id));
    activateCollabChart({
      id: entry.id, key: entry.key, chart,
      saved: entry.saved, history: entry.history,
      baseUpdatedAt: entry.baseUpdatedAt, dead: entry.dead
    });
    writeSharedCollection();
    if (refresh && !entry.dead) {
      refreshSharedEntry(entry).catch((error) =>
        console.warn('Could not re-check the shared chart:', error));
    }
    return true;
  }
  // Land in a guest session: no active library or
  // collaboration session, the given state (a fresh
  // template chart by default) with its baselines, no
  // browsed target, no history, main mode. Callers keep
  // their own storage clearing, cache writes, and render
  // in their own order around this.
  function resetToGuestSession(nextState = null,
    nextSaved = null, { clearBrowsedShared = false } = {}) {
    library = null;
    collabSession = null;
    appMode = 'guest';
    state = nextState || defaultState();
    savedCharts = nextSaved || savedMap(state.charts);
    browsedLibraryCode = null;
    if (clearBrowsedShared) browsedSharedId = null;
    browsedChartId = null;
    clearHistory();
    resetMode();
  }
  // Leave the shared chart on screen for a library, another
  // shared chart, or a fresh guest session.
  function leaveSharedChart() {
    syncActiveSharedEntry();
    writeSharedCollection();
    const nextShared = [...sharedEntries.values()]
      .find((entry) => entry.chart
        && (!collabSession || entry.id !== collabSession.id));
    if (nextShared) {
      openSharedEntry(nextShared.id, { refresh: false });
      return;
    }
    const record = [...libraries.values()][0];
    if (record) {
      activateRecord(record);
      return;
    }
    clearCollabSession();
    clearGuestStorage();
    clearTabSelection();
    resetToGuestSession(null, null, { clearBrowsedShared: true });
    render();
  }
  // One destination picker for every chart that lands in a
  // chosen library: Make your own copy and importing while a
  // shared chart is open, and Copy to another library in the
  // switcher. It lists the known libraries (minus an excluded
  // source library) plus, where offered, Create new library…,
  // and resolves to a library code, CREATE_DESTINATION, or
  // null when cancelled. Cancelling changes nothing.
  const CREATE_DESTINATION = '__create__';
  function destinationRadio(value, labelText, checked) {
    const label = document.createElement('label');
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'destination-library';
    radio.value = value;
    radio.checked = checked;
    label.append(radio, document.createTextNode(labelText));
    return label;
  }
  let destinationChoice = null; // { resolve, closeSwitcher } while open
  function settleDestinationChoice(value) {
    if (!destinationChoice) return;
    const { resolve } = destinationChoice;
    destinationChoice = null;
    closeDialog(elements.destinationDialog);
    resolve(value);
  }
  function chooseDestination({ title, text, hint, confirmLabel,
    preferredCode, excludeCode = null, includeCreate = true,
    closeSwitcher = true }) {
    settleDestinationChoice(null);
    elements.destinationTitle.textContent = title;
    elements.destinationText.textContent = text;
    elements.destinationHint.textContent = hint;
    elements.destinationConfirmButton.textContent = confirmLabel;
    const list = elements.destinationList;
    list.replaceChildren();
    const records = [...libraries.values()]
      .filter((record) => record.code !== excludeCode);
    const preferred = records.some((record) =>
      record.code === preferredCode)
      ? preferredCode
      : records[0] && records[0].code;
    for (const record of records) {
      list.append(destinationRadio(record.code,
        record.payload.name || 'My charts',
        record.code === preferred));
    }
    if (includeCreate) {
      list.append(destinationRadio(CREATE_DESTINATION,
        'Create new library…', !records.length));
    }
    showDestinationError('');
    resetCopyButtons(elements.destinationDialog);
    return new Promise((resolve) => {
      destinationChoice = { resolve, closeSwitcher };
      openDialog(elements.destinationDialog);
      elements.destinationConfirmButton.focus();
    });
  }
  const showDestinationError = errorShower(elements.destinationError);
  const showRemoveSharedError = errorShower(elements.removeSharedError);
  elements.destinationConfirmButton.addEventListener('click', () => {
    const selected = elements.destinationList
      .querySelector('input[name="destination-library"]:checked');
    if (!selected) {
      showDestinationError('Choose a library first.');
      return;
    }
    if (destinationChoice && destinationChoice.closeSwitcher
      && elements.libraryDialog.open) closeLibraryDialog();
    settleDestinationChoice(selected.value);
  });
  defineDialog(elements.destinationDialog, {
    closeButtons: [elements.destinationCloseButton,
      elements.destinationCancelButton],
    dismiss: () => settleDestinationChoice(null),
    escape: 'dismiss'
  });

  // A chart waiting for the create-library dialog to finish
  // its destination: a make-copy copy, or an import that chose
  // Create new library…. It survives that dialog and a Google
  // redirect (via session storage); cancelling the create
  // dialog drops it, leaving everything as it was. An import
  // may carry a chosen discard of the shared chart's unsaved
  // changes, executed only once the new library exists.
  let pendingLibraryChart = null;
  function setPendingLibraryChart(pending) {
    pendingLibraryChart = pending;
    try {
      window.sessionStorage.setItem(PENDING_LIBRARY_CHART_KEY,
        JSON.stringify(pending));
    } catch { /* pending chart stays in memory for this tab */ }
  }
  function clearPendingLibraryChart() {
    pendingLibraryChart = null;
    try {
      window.sessionStorage.removeItem(PENDING_LIBRARY_CHART_KEY);
    } catch { /* ignore */ }
  }
  function takePendingLibraryChart() {
    const pending = pendingLibraryChart;
    let text = null;
    try {
      text = window.sessionStorage.getItem(
        PENDING_LIBRARY_CHART_KEY);
    } catch { /* in-memory copy only */ }
    clearPendingLibraryChart();
    if (pending && pending.chart) return pending;
    try {
      const parsed = text ? JSON.parse(text) : null;
      if (!parsed || !parsed.chart) return null;
      return { ...parsed, chart: normalizeChart(parsed.chart) };
    } catch { return null; }
  }
  // Execute an import's deferred discard: revert the shared
  // chart on screen, or its Shared with me entry when the
  // create flow has already switched away from it.
  async function discardPendingCollabChanges(pending) {
    if (!pending || !pending.discardCollabId) return;
    if (appMode === 'collab' && collabSession
      && collabSession.id === pending.discardCollabId) {
      if (isDirty()) {
        await revertActiveChart({ confirm: false, quiet: true });
      }
      return;
    }
    const entry = sharedEntries.get(pending.discardCollabId);
    if (!entry || !entry.saved || !sharedEntryDirty(entry)) return;
    try {
      entry.chart = JSON.parse(entry.saved);
    } catch { return; }
    entry.title = entry.chart.title || 'Untitled chart';
    const stack = historyStackFor(entry.history || {},
      sharedChartId(entry.id));
    stack.undo = [];
    stack.redo = [];
    stack.rev = (stack.rev || 0) + 1;
    entry.history = { [sharedChartId(entry.id)]: stack };
    entry.updatedAt = nowIso();
    writeSharedCollection();
    render();
  }
  // Finish a pending chart into a just-created library.
  // The chart was the sole chart in the library's initial
  // creation payload, already saved there, so finishing is
  // only the deferred discard and the toast.
  async function finishPendingLibraryChart(code,
    pending = takePendingLibraryChart(), name = null) {
    if (!pending) return;
    await discardPendingCollabChanges(pending);
    const record = libraries.get(code);
    const libraryName = name
      || (record && record.payload.name) || 'My charts';
    showToast(pending.kind === 'import'
      ? `Chart added and saved in “${libraryName}”.`
      : `Copy saved to “${libraryName}”.`);
  }

  // Make your own copy: the copy lands in a chosen library
  // (or a new one, as its sole chart) and saves there
  // immediately, opening there. A dirty shared source asks
  // whether the copy includes the unsaved changes, after
  // the picker; neither answer saves or publishes anything
  // to the shared chart, and the shared entry stays as it
  // was. Cancelling the picker or the question copies
  // nothing.
  async function openMakeCopyDialog() {
    if (appMode !== 'collab' || !activeChart()) return;
    const source = { chart: activeChart(), dirty: isDirty() };
    const sourceTitle = source.chart.title || 'Untitled chart';
    const records = [...libraries.values()];
    const preferred = browsedLibraryCode && browsedLibraryCode !== SHARED_BROWSED
      ? browsedLibraryCode
      : library ? library.code
        : records[0] && records[0].code;
    const choice = await chooseDestination({
      title: 'Make your own copy',
      text: `Copy “${sourceTitle}” to:`,
      hint: 'The copy will not be connected to the shared chart. It will be saved in the library you choose.',
      confirmLabel: 'Make copy',
      preferredCode: preferred
    });
    if (!choice) return;
    const record = choice === CREATE_DESTINATION
      ? null : libraries.get(choice);
    if (choice !== CREATE_DESTINATION && !record) {
      showToast('That library is no longer in this browser.');
      return;
    }
    const destinationName = record
      ? record.payload.name || 'My charts' : null;
    const version = await copySourceChart(null, source,
      record
        ? `Make your own copy of “${sourceTitle}” in “${destinationName}”?`
        : `Make your own copy of “${sourceTitle}” in a new library?`,
      { shared: true });
    if (!version) return;
    const copy = version;
    copy.id = makeId('chart');
    copy.title = `${copy.title || 'Untitled chart'} copy`;
    if (!record) {
      setPendingLibraryChart({ chart: copy, kind: 'copy' });
      openSaveLibraryDialog();
      return;
    }
    browsedLibraryCode = record.code;
    browsedChartId = copy.id;
    await landChartInLibrary(record, copy, {
      activate: true, viewChart: true, immediateSave: true,
      successMessage: `Copy saved to “${destinationName}”.`,
      failureMessage: `Copy added to “${destinationName}”, but it couldn’t be saved yet.`
    });
  }
  // Remove from Shared with me: forget the link here and in
  // the Google account. The owner's chart and link are
  // untouched, and the dialog says so first, in bold.
  let removeSharedTarget = null;
  let removeSharedBusy = false;
  function openRemoveSharedDialog(entry) {
    if (!entry) return;
    syncActiveSharedEntry();
    removeSharedTarget = sharedEntries.get(entry.id) || entry;
    resetCopyButtons(elements.removeSharedDialog);
    showRemoveSharedError('');
    const dirty = sharedEntryDirty(removeSharedTarget);
    const strong = document.createElement('strong');
    strong.textContent =
      'This does not stop sharing or delete the owner’s chart.';
    elements.removeSharedText.replaceChildren(
      strong,
      ' Anyone with its link will still have the same access. '
      + 'Copy it if you may want it again.'
      + (dirty
        ? ' Unsaved changes to this chart here will be lost.'
        : ''));
    elements.removeSharedLinkInput.value =
      collabLink(removeSharedTarget);
    openDialog(elements.removeSharedDialog);
    elements.removeSharedCancelButton.focus();
  }
  defineDialog(elements.removeSharedDialog, {
    closeButtons: [elements.removeSharedCloseButton,
      elements.removeSharedCancelButton],
    busyWhen: () => removeSharedBusy
    // Esc is 'native': it can close this dialog
    // mid-removal, unlike the other busy dialogs.
  });
  elements.removeSharedCopyButton.addEventListener('click', () =>
    copyLink(elements.removeSharedLinkInput,
      elements.removeSharedCopyButton));
  elements.removeSharedConfirmButton.addEventListener('click', async () => {
    if (removeSharedBusy || !removeSharedTarget) return;
    const entry = removeSharedTarget;
    const wasActive = appMode === 'collab' && collabSession
      && collabSession.id === entry.id;
    removeSharedBusy = true;
    elements.removeSharedConfirmButton.disabled = true;
    showRemoveSharedError('');
    const tombstone = {
      id: entry.id, key: entry.key, title: entry.title,
      removedAt: nowIso()
    };
    try {
      if (identityUser && identitySession) {
        accountRemovalInFlight = (async () => {
          if (accountSyncInFlight) {
            await accountSyncInFlight.catch(() => {});
          }
          const data = await accountRequest('POST', {
            shared: [{
              ...tombstone, updatedAt: tombstone.removedAt
            }]
          });
          if (data && Array.isArray(data.shared)) {
            accountSharedEntries = data.shared;
          }
        })();
        await accountRemovalInFlight;
      }
    } catch (error) {
      console.warn('Remove shared chart from Google account failed:', error);
      showRemoveSharedError(
        'Could not remove it from your Google account. Check your connection and try again.');
      return;
    } finally {
      accountRemovalInFlight = null;
      removeSharedBusy = false;
      elements.removeSharedConfirmButton.disabled = false;
    }
    sharedEntries.delete(entry.id);
    sharedRemoved.set(entry.id, tombstone);
    if (browsedSharedId === entry.id) browsedSharedId = null;
    closeDialog(elements.removeSharedDialog);
    removeSharedTarget = null;
    writeSharedCollection();
    if (wasActive) {
      if (elements.libraryDialog.open) closeLibraryDialog();
      leaveSharedChart();
    } else {
      render();
      renderLibraryPanel();
    }
    showToast(`Removed “${entry.title}” from Shared with me.`);
  });
  defineDialog(elements.rememberSharedDialog, {
    escape: 'must-answer', backdrop: false
  });
  elements.rememberSharedDoneButton.addEventListener('click', () => {
    sharedKeep = elements.rememberSharedCheckbox.checked;
    writeSharedCollection();
    closeDialog(elements.rememberSharedDialog);
    render();
  });
  defineDialog(elements.sharedAddedDialog, {
    closeButtons: [elements.sharedAddedCloseButton,
      elements.sharedAddedDoneButton]
  });
  elements.sharedRemoveButton.addEventListener('click', () => {
    const entry = sharedEntries.get(browsedSharedId);
    if (entry) openRemoveSharedDialog(entry);
  });
  // Adopt a Shared with me collection from another tab
  // (storage event when remembered, broadcast when
  // session-only). Additions, removals, the remember toggle,
  // and unsaved work mirror; the open chart is per-tab, so a
  // removal elsewhere only moves this tab when it is showing
  // that chart cleanly — dirty work here is kept.
  let pendingSharedSync = null;
  function processSharedSync(incoming) {
    if (!storageReady) return;
    if (tabSyncBusy()) {
      pendingSharedSync = incoming;
      return;
    }
    const parsed = parseSharedCollection(incoming);
    if (!parsed) return;
    const active = activeSharedSnapshot();
    const ours = parseSharedCollection(serializeSharedCollection());
    const merged = mergeSharedCollections(sharedCacheBase, ours, parsed);
    sharedEntries = merged.entries;
    sharedRemoved = merged.removed;
    sharedKeep = merged.keep;
    const collection = serializeSharedCollection({ syncActive: false });
    sharedCacheBase = parseSharedCollection(collection);
    persistSharedCollection(collection);
    if (reconcileActiveSharedRemoval(active, 'in another tab')) return;
    adoptMergedActiveSharedEntry(ours);
    // A guest tab joins a collection that arrives with a
    // library, without being yanked off its chart.
    render();
  }

  // When the merge chose another tab's copy of the shared
  // chart this tab is showing (a discard there, say), the
  // screen adopts it too. Leaving the stale chart on screen
  // would let the next entry sync resurrect it under the
  // adopted copy's newer timestamp.
  function adoptMergedActiveSharedEntry(ours) {
    if (appMode !== 'collab' || !collabSession || collabSession.dead) return;
    const entry = sharedEntries.get(collabSession.id);
    if (!entry || !entry.chart) return;
    const ourEntry = ours.entries.get(collabSession.id);
    if (ourEntry && JSON.stringify(ourEntry) === JSON.stringify(entry)) return;
    const chart = cloneWithId(entry.chart, state.activeChartId);
    const baseline = entry.saved
      ? baselineWithId(entry.saved, chart.id) : null;
    if (sameChartData(activeChart(), chart)
      && (savedCharts.get(state.activeChartId) || null)
        === baseline) return;
    state = { activeChartId: chart.id, charts: [chart] };
    savedCharts = new Map(baseline ? [[chart.id, baseline]] : []);
    historyStacks = rekeyHistory(entry.history, chart.id);
    collabSession.baseUpdatedAt = entry.baseUpdatedAt || null;
    collabSession.syncedEntryAt = entry.updatedAt || null;
    collabSession.otherTabConflict = false;
    resetMode();
    // No broadcast: the tab this state came from already has
    // it, and echoing it back would flip the origin tracking
    // the collab mirror uses to judge later states.
    persistCollabSession({ broadcast: false });
  }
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
        collabUpdatedAt: entry.collabUpdatedAt || null,
        modifiedAt: entry.modifiedAt || null
      });
    }
    const activeChartId = charts.some((chart) => chart.id === state.activeChartId)
      ? state.activeChartId
      : (charts[0] && charts[0].id) || null;
    return {
      name: library.name, activeChartId, charts,
      modifiedAt: library.modifiedAt || library.baseUpdatedAt || null
    };
  }

  // The device cache holds every chart as it stands, unsaved
  // edits included, plus the saved baselines — unlike the server
  // payload, which only carries saved versions. That is what
  // lets unsaved library work survive a reload or a detour
  // through a collaboration link, still marked unsaved.
  function libraryCachePayload() {
    return {
      name: library.name,
      modifiedAt: library.modifiedAt || null,
      activeChartId: state.charts.some(
        (chart) => chart.id === library.sharedActiveChartId)
        ? library.sharedActiveChartId : state.activeChartId,
      charts: state.charts.map((chart) => {
        const entry = library.entries.get(chart.id) || {};
        return {
          id: chart.id,
          data: Core.chartToBgrecoData(chart),
          collab: entry.collab || null,
          collabUpdatedAt: entry.collabUpdatedAt || null,
          modifiedAt: entry.modifiedAt || null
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
      modifiedAt: library.modifiedAt || null,
      payload: libraryCachePayload(),
      saved: Object.fromEntries(savedCharts),
      dead: Boolean(library.dead),
      deadReason: library.deadReason || null,
      // History rides in the record so it syncs atomically
      // with the contents it describes, and survives reload
      // with the rest of the device cache. It is device-only:
      // the server payload never carries it.
      history: historyStacks
    });
  }
  // Multi-tab cache merge. Every tab holds the whole libraries
  // map in memory and writes on every edit, so a stale tab must
  // not clobber what another tab wrote since: a library created,
  // remembered/unremembered, deleted, or left with unsaved edits
  // there. cacheBase is each record as this tab last read or
  // wrote it; writing three-way merges ours / stored / base per
  // library, and per chart inside a library both tabs changed.
  // Codes this tab deleted are tombstoned so a
  // late async write cannot resurrect them.
  let cacheBase = new Map();
  const cacheTombstones = new Set();
  // Deletions another tab must be able to tell apart from
  // unremembering: code -> { keep }. Remembered
  // deletions ride in the local cache file (storage event);
  // session-only deletions go over the broadcast channel,
  // which persists nothing. The channel also carries
  // session-only library records and collaboration charts
  // between tabs that already have them open — session
  // storage itself never crosses tabs, and writing either to
  // local storage would outlive the tab, which their model
  // forbids. Guest tabs get neither: two guest tabs are two
  // independent sessions by design.
  const cacheDeleted = new Map();
  const broadcastDeleted = new Set();
  const lastBroadcastRecords = new Map();
  let lastCollabBroadcast = null;
  const tabSyncChannel = (() => {
    try { return new BroadcastChannel(TAB_SYNC_CHANNEL); }
    catch { return null; }
  })();
  function noteCacheDeletion(code, keep, reason = 'deleted') {
    cacheTombstones.add(code);
    cacheDeleted.set(code, {
      keep: Boolean(keep), reason: normalizeDeadReason(reason)
    });
  }
  const recordJson = (record) => (record ? JSON.stringify(record) : null);
  function snapshotCacheBase() {
    return new Map([...libraries].map(
      ([code, record]) => [code, recordJson(record)]));
  }
  // 64-bit FNV-1a hash of shared-state text.
  function syncHash(text) {
    let hash = 0xcbf29ce484222325n;
    const value = text || '';
    for (let i = 0; i < value.length; i += 1) {
      hash ^= BigInt(value.charCodeAt(i));
      hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
    }
    return hash.toString(16).padStart(16, '0');
  }
  // Canonical content hash of a library record: tabs hold the
  // same state in slightly different record text (chart data
  // round-trips), so basedOn/history comparisons use content,
  // not text.
  // Keys are whole record JSON texts, so the cache is
  // cleared wholesale past a small bound rather than
  // retaining every record version a session has seen.
  const CONTENT_HASH_CACHE_MAX_ENTRIES = 50;
  const contentHashCache = new Map();
  function recordContentHash(record) {
    if (!record) return syncHash('');
    const text = recordJson(record);
    const cached = contentHashCache.get(text);
    if (cached) return cached;
    const hash = syncHash(JSON.stringify([
      record.payload.name, record.baseUpdatedAt, Boolean(record.keep),
      (record.payload.charts || []).map((item) => {
        const chart = itemChart(item);
        return [item.id, chart ? canonicalChart(chart) : null,
          item.collab ? item.collab.id : null, item.collabUpdatedAt || null];
      }),
      Object.entries(record.saved || {}).sort(),
      // History is shared state too: a history-only write
      // (finishing a title edit) must not read as an echo.
      Object.entries(record.history || {}).sort()
        .map(([id, stack]) => [id, stack.undo, stack.redo])
    ]));
    if (contentHashCache.size > CONTENT_HASH_CACHE_MAX_ENTRIES) {
      contentHashCache.clear();
    }
    contentHashCache.set(text, hash);
    return hash;
  }
  function readStoredCacheFiles() {
    const records = new Map();
    const deleted = new Map();
    const activeCodes = { local: null, session: null };
    let sync = null;
    // Session first, local second: a remembered record wins
    // over a stale session copy of the same library, or the
    // merge below would unremember it again.
    for (const [storage, which] of [[window.sessionStorage, 'session'], [window.localStorage, 'local']]) {
      try {
        const text = storage.getItem(LIBRARIES_CACHE_KEY);
        if (!text) continue;
        const file = JSON.parse(text);
        for (const record of file.libraries || []) {
          if (validRecord(record)) {
            if (record.history !== undefined) {
              record.history = sanitizeHistory(record.history, { deep: false });
            }
            records.set(record.code, record);
          }
        }
        if (file.activeCode) activeCodes[which] = file.activeCode;
        if (file.sync && parseLibraryCode(file.sync.code)) sync = file.sync;
        for (const entry of file.deleted || []) {
          if (entry && parseLibraryCode(entry.code)) {
            deleted.set(entry.code, {
              keep: which === 'local',
              reason: normalizeDeadReason(entry.reason)
            });
          }
        }
      } catch { /* unreadable file: treat as empty */ }
    }
    return { records, activeCodes, deleted, sync };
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
      // Three-way like the other scalars: a base only one
      // tab advanced (its own save/delete) is adopted, or
      // the next refresh would treat that tab's own server
      // version as newer elsewhere. Both advanced: the
      // older base is the safe one, so saving prompts about
      // the newer online version instead of overwriting it.
      baseUpdatedAt: (() => {
        const pick = threeWay(
          base && base.baseUpdatedAt, ours.baseUpdatedAt,
          stored.baseUpdatedAt);
        return pick !== undefined ? pick
          : [ours.baseUpdatedAt, stored.baseUpdatedAt]
            .filter(Boolean).sort()[0] || null;
      })(),
      modifiedAt: latestTimestamp(ours.modifiedAt, stored.modifiedAt,
        ours.payload.modifiedAt, stored.payload.modifiedAt),
      payload: {
        name: scalar((r) => r.payload.name),
        modifiedAt: latestTimestamp(ours.payload.modifiedAt,
          stored.payload.modifiedAt, ours.modifiedAt, stored.modifiedAt),
        activeChartId: charts.some((c) => c.id === activeChartId)
          ? activeChartId : (charts[0] && charts[0].id) || null,
        charts
      },
      saved,
      dead: Boolean(ours.dead || stored.dead),
      deadReason: ours.deadReason || stored.deadReason || null,
      history: mergeHistoryStacks(
        base && base.history, ours.history, stored.history)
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
    // Deletion tombstones merge like records, so a stale tab's
    // write cannot erase the news that a library is gone (or
    // resurrect it as remembered: a preserved dirty copy is
    // session-only, and the tombstone stays beside it).
    for (const [code, entry] of stored.deleted) {
      if (!cacheDeleted.has(code)) cacheDeleted.set(code, entry);
    }
    // A live remembered record supersedes its old deletion
    // tombstone (the library was removed or deleted, then
    // reopened from its link). Without this, the cache file
    // would carry both and another tab would delete the
    // reopened library again. A preserved dirty copy is
    // session-only, so its tombstone stays beside it.
    for (const record of merged.values()) {
      if (record.keep && !record.dead) {
        cacheDeleted.delete(record.code);
        cacheTombstones.delete(record.code);
      }
    }
    const deletedFor = (keep) => [...cacheDeleted]
      .filter(([, entry]) => entry.keep === keep)
      .slice(-DELETED_LIBRARY_TOMBSTONE_MAX)
      .map(([code, entry]) => ({
        code, reason: normalizeDeadReason(entry.reason)
      }));
    // The active record's write says which shared state it was
    // based on, stable while the record is unchanged, so the
    // receiving tab can tell a continuation of its own state
    // (adopt) from a divergent race (keep its work).
    let activeSync = null;
    if (activeCode && merged.has(activeCode)) {
      const recordHash = recordContentHash(merged.get(activeCode));
      const prior = lastSyncBase.get(activeCode);
      const lastShared = lastIncomingRecords.get(activeCode)
        ? JSON.parse(lastIncomingRecords.get(activeCode)) : null;
      const localChange = recordContentHash(libraries.get(activeCode))
        !== recordContentHash(lastShared);
      if (!localChange
        && recordJson(merged.get(activeCode))
          === recordJson(stored.records.get(activeCode))) {
        // Writing back what storage already holds (adopting
        // another tab's change): keep its sync field, so the
        // file stays identical and no echo event fires. A
        // local change that lands on the stored state (a
        // revert to it) is genuine and based on the last
        // shared state, below.
        activeSync = stored.sync && stored.sync.code === activeCode
          ? stored.sync
          : { code: activeCode, basedOn: recordHash }; // self-based echo
        if (activeSync && (!prior || prior.recordHash !== recordHash)) {
          lastSyncBase.set(activeCode,
            { recordHash, basedOn: activeSync.basedOn });
        }
      } else {
        if (!prior || prior.recordHash !== recordHash) {
          lastSyncBase.set(activeCode, {
            recordHash,
            basedOn: recordContentHash(lastIncomingRecords.get(activeCode)
              ? JSON.parse(lastIncomingRecords.get(activeCode)) : null)
          });
        }
        activeSync = { code: activeCode, basedOn: lastSyncBase.get(activeCode).basedOn };
      }
    }
    const files = [
      [window.localStorage, localRecords, localActive, deletedFor(true)],
      [window.sessionStorage, sessionRecords, sessionActive, deletedFor(false)]
    ];
    for (const [storage, records, fileActiveCode, deleted] of files) {
      try {
        if (!records.length && !fileActiveCode && !deleted.length) {
          if (storage.getItem(LIBRARIES_CACHE_KEY) !== null) {
            storage.removeItem(LIBRARIES_CACHE_KEY);
          }
        } else {
          const text = JSON.stringify({
            version: 2, activeCode: fileActiveCode, libraries: records, deleted,
            sync: activeSync && records.some((r) => r.code === activeSync.code)
              ? activeSync : null
          });
          // Writing identical text would still wake other tabs
          // in some browsers; cross-tab adoption renders, which
          // writes, which must not wake this tab's peers again.
          if (storage.getItem(LIBRARIES_CACHE_KEY) !== text) {
            storage.setItem(LIBRARIES_CACHE_KEY, text);
          }
        }
      } catch (error) {
        console.warn('Could not cache libraries on this device.', error);
      }
    }
    if (activeCode && merged.has(activeCode)) {
      lastOwnRecordHash.set(activeCode,
        recordContentHash(merged.get(activeCode)));
    }
    broadcastSessionRecords(merged, activeSync);
    // Our own write is shared state too: without this, the
    // other tab continuing our unsaved edit would look like
    // both tabs edited. Not while adoption is deferred,
    // though — a queued incoming change must still be judged
    // against the state before our deferred edits.
    if (activeCode && merged.has(activeCode) && !tabSyncBusy() && !pendingTabSync
      && recordJson(merged.get(activeCode)) === recordJson(libraries.get(activeCode))) {
      const previousShared = lastIncomingRecords.get(activeCode)
        ? JSON.parse(lastIncomingRecords.get(activeCode)) : null;
      if (recordContentHash(previousShared)
        !== recordContentHash(merged.get(activeCode))) {
        sharedOrigin.set(activeCode, 'own');
      }
      lastIncomingRecords.set(activeCode, recordJson(merged.get(activeCode)));
      noteSharedRecord(activeCode, recordJson(merged.get(activeCode)));
    }
  }
  function broadcastSessionRecords(merged, activeSync = null) {
    if (!tabSyncChannel) return;
    for (const record of merged.values()) {
      if (record.keep) continue; // remembered: storage event carries it
      const text = recordJson(record);
      if (lastBroadcastRecords.get(record.code) === text) continue;
      lastBroadcastRecords.set(record.code, text);
      try {
        tabSyncChannel.postMessage({
          kind: 'record', record,
          basedOn: activeSync && activeSync.code === record.code
            ? activeSync.basedOn : null
        });
      } catch { /* ignore */ }
    }
    for (const [code, entry] of cacheDeleted) {
      if (entry.keep || broadcastDeleted.has(code)) continue;
      broadcastDeleted.add(code);
      try {
        tabSyncChannel.postMessage({
          kind: 'deleted', code, reason: normalizeDeadReason(entry.reason)
        });
      } catch { /* ignore */ }
    }
  }
  // Hash of a collaboration state, chart id excluded: each
  // tab keys the shared chart by its own id.
  function collabStateHash(chart, saved, baseUpdatedAt, history = null) {
    const copy = chart ? clone(chart) : null;
    const chartId = copy && copy.id;
    if (copy) delete copy.id;
    let savedCopy = null;
    try { savedCopy = saved ? JSON.parse(saved) : null; } catch { savedCopy = null; }
    if (savedCopy) delete savedCopy.id;
    const historyText = history
      ? JSON.stringify(history).split(chartId || '\0').join('') : null;
    return syncHash(JSON.stringify(
      [copy, savedCopy, baseUpdatedAt || null, historyText]));
  }
  function broadcastCollabSession() {
    if (!tabSyncChannel || !collabSession || collabSession.dead) return;
    const chart = activeChart();
    const saved = savedCharts.get(state.activeChartId) || null;
    const stateHash = collabStateHash(
      chart, saved, collabSession.baseUpdatedAt, historyStacks);
    if (!lastCollabSyncBase || lastCollabSyncBase.stateHash !== stateHash) {
      lastCollabSyncBase = {
        stateHash,
        basedOn: lastIncomingCollab
          ? collabStateHash(lastIncomingCollab.chart, lastIncomingCollab.saved,
            lastIncomingCollab.baseUpdatedAt, lastIncomingCollab.history)
          : syncHash('')
      };
    }
    const message = {
      kind: 'collab',
      id: collabSession.id,
      baseUpdatedAt: collabSession.baseUpdatedAt,
      chart,
      saved,
      // Clone: lastIncomingCollab keeps this message as the
      // shared state, and a live reference would let the next
      // history entry mutate that shared state too, making
      // the broadcast look like an echo of itself.
      history: clone(historyStacks),
      basedOn: lastCollabSyncBase.basedOn
    };
    const text = JSON.stringify(message);
    if (text === lastCollabBroadcast) return;
    // Adopted state is already shared; rebroadcasting it
    // would only echo.
    if (lastIncomingCollab && stateHash === collabStateHash(
      lastIncomingCollab.chart, lastIncomingCollab.saved,
      lastIncomingCollab.baseUpdatedAt, lastIncomingCollab.history)) return;
    lastCollabBroadcast = text;
    // Our own broadcast is shared state (see writeLibraryCache).
    if (!tabSyncBusy() && !pendingCollabSync) {
      lastIncomingCollab = message;
      collabSharedOrigin = 'own';
      sharedCollabHistory.add(stateHash);
      if (sharedCollabHistory.size > SHARED_HISTORY_MAX_ENTRIES) {
        sharedCollabHistory.delete(sharedCollabHistory.values().next().value);
      }
    }
    try { tabSyncChannel.postMessage(message); } catch { /* ignore */ }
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
  // ---- Cross-tab sync ----
  // Remembered libraries live in local storage, so another
  // tab's write arrives here as a storage event — no network,
  // works offline. Session-only libraries and collaboration
  // charts arrive over the broadcast channel instead (above).
  // Semantics: unsaved edits mirror live, so tabs showing the
  // same chart hold identical contents and editing in either
  // continues the same state — saves, reverts, and renames
  // adopt live too. The open chart and library are per-tab:
  // switching either in one tab never drags another along
  // (two tabs on different charts of one library is a
  // deliberate setup); edits to a chart sync to any tab
  // viewing it, and edits elsewhere update that library's
  // state and unsaved dots without changing the view. The
  // only divergence left is a change not based on the state
  // this tab shows — a simultaneous race, or an edit made
  // here while adoption was deferred (dialog, save, label/
  // color editing): this tab keeps its work, shows a banner,
  // and its baseline/server base stay put so saving still
  // prompts instead of silently overwriting. Deleting the
  // active library elsewhere leaves a clean tab for another
  // library/guest, and turns a dirty tab's copy dead (charts
  // kept, mergeable into a new library).
  function tabSyncBusy() {
    return saveInFlight || confirmResolver || fileDialogAction
      || mode === 'labels' || mode === 'colors';
  }
  function processPendingTabSync() {
    if (!storageReady || tabSyncBusy()) return;
    if (pendingTabSync) {
      const pending = pendingTabSync;
      pendingTabSync = null;
      processTabSync(pending.records, pending.deleted,
        { ...pending.options, syncBases: pending.syncBases });
    }
    if (pendingCollabSync) {
      const pending = pendingCollabSync;
      pendingCollabSync = null;
      processCollabSync(pending);
    }
    if (pendingSharedSync) {
      const pending = pendingSharedSync;
      pendingSharedSync = null;
      processSharedSync(pending);
    }
    if (pendingIdentityAdoption) {
      pendingIdentityAdoption = false;
      adoptIdentitySessionFromStorage(undefined, { forceSync: true });
    }
    if (pendingRemoteSignOut) {
      pendingRemoteSignOut = false;
      adoptRemoteSignOut(undefined, { force: true });
    }
  }
  function queueTabSync(records, deleted, options) {
    if (!pendingTabSync) {
      pendingTabSync = {
        records: new Map(), deleted: new Map(), syncBases: new Map(), options
      };
    }
    for (const [code, record] of records) pendingTabSync.records.set(code, record);
    for (const [code, entry] of deleted) pendingTabSync.deleted.set(code, entry);
    for (const [code, basedOn] of options.syncBases || []) {
      // A later echo of the queued record must not replace
      // the genuine change's basedOn with its self-based one.
      const queued = pendingTabSync.records.get(code);
      if (pendingTabSync.syncBases.has(code) && queued
        && basedOn === recordContentHash(queued)) continue;
      pendingTabSync.syncBases.set(code, basedOn);
    }
    if (options.fullLocal) pendingTabSync.options = options;
    if (!tabSyncToastShown && storageReady) {
      tabSyncToastShown = true;
      showToast('Changed in another tab — it will show here when you finish what you are doing.');
    }
  }
  function capturePanelFocus() {
    const active = document.activeElement;
    if (!active || !elements.libraryDialog.contains(active)) return null;
    const row = active.closest('[data-library-code], [data-chart-id]');
    return {
      libraryCode: row && row.dataset.libraryCode,
      chartId: row && row.dataset.chartId,
      remember: active.classList.contains('library-remember-checkbox')
    };
  }
  function restorePanelFocus(focus) {
    if (!focus || !elements.libraryDialog.open) return;
    let target = null;
    if (focus.libraryCode) {
      const row = dataRow(elements.libraryList,
        'library-code', focus.libraryCode);
      target = focus.remember && row
        ? row.querySelector('.library-remember-checkbox') : row;
    } else if (focus.chartId) {
      target = dataRow(elements.chartLibrary,
        'chart-id', focus.chartId);
    }
    if (target) target.focus({ preventScroll: true });
  }
  function refreshManageDialog() {
    if (elements.manageLibraryDialog.open && manageLibraryCode) {
      const record = libraries.get(manageLibraryCode);
      if (!record) {
        closeDialog(elements.manageLibraryDialog);
        closeDialog(elements.shareLibraryDialog);
      } else {
        // While renaming, keep the user's typed text; the
        // displayed name still tracks the record.
        showManageName(record.payload.name || 'My charts');
      }
    }
    if (elements.shareLibraryDialog.open && shareLibraryCode) {
      const record = libraries.get(shareLibraryCode);
      if (!record) closeDialog(elements.shareLibraryDialog);
      else fillShareLibraryDialog(record);
    }
  }
  const recordItems = (record) => new Map(
    ((record && record.payload.charts) || []).map((item) => [item.id, item]));
  function itemChart(item) {
    return item ? chartFromData(item.data, item.id) : null;
  }
  function sameChartData(a, b) {
    return Boolean(a && b) && canonicalChart(a) === canonicalChart(b);
  }

  function processTabSync(incoming, incomingDeleted,
    { fullLocal = false, onlyKnown = false, syncBases = new Map(),
      activeCode: incomingActiveCode = null } = {}) {
    if (!storageReady || tabSyncBusy()) {
      queueTabSync(incoming, incomingDeleted,
        { fullLocal, onlyKnown, syncBases, activeCode: incomingActiveCode });
      return;
    }
    syncActiveRecord();
    const focus = capturePanelFocus();
    const activeCode = appMode === 'library' && library ? library.code : null;
    // A live remembered record in the same write supersedes
    // an old deletion tombstone for it (reopened from its
    // link after removal/deletion).
    for (const [code, record] of incoming) {
      if (record.keep && !record.dead) {
        incomingDeleted.delete(code);
        cacheDeleted.delete(code);
        cacheTombstones.delete(code);
      }
    }
    let changed = false;
    const newlyKnown = [];
    let toast = null;
    let toastMetaPending = null;

    // Deletions of non-active libraries first; the active one
    // is handled with its record below.
    for (const [code, entry] of incomingDeleted) {
      if (code === activeCode) continue;
      const ours = libraries.get(code);
      if (!ours) continue;
      cacheTombstones.add(code);
      cacheDeleted.set(code, entry);
      if (recordDirty(ours) && !ours.dead) {
        ours.dead = true;
        ours.deadReason = normalizeDeadReason(entry.reason);
        ours.keep = false;
        toast = `${deadReasonText(ours.deadReason)} Unsaved work here is kept; open a new library to merge it in.`;
      } else {
        libraries.delete(code);
        cacheBase.delete(code);
        lastIncomingRecords.delete(code);
        if (browsedLibraryCode === code) browsedLibraryCode = activeCode;
      }
      changed = true;
    }

    // Non-active records: adopt, merging around any unsaved
    // work this tab holds in that library.
    for (const [code, record] of incoming) {
      if (code === activeCode || !validRecord(record)) continue;
      if (onlyKnown && !libraries.has(code)) continue;
      const ours = libraries.get(code);
      if (!ours && record.keep && !record.dead) newlyKnown.push(code);
      if (ours && recordJson(ours) === recordJson(record)) continue;
      // Already processed this exact record: writing our merged
      // copy back must not make the tabs bounce it forever.
      if (lastIncomingRecords.get(code) === recordJson(record)) continue;
      const previousText = lastIncomingRecords.get(code);
      const previous = previousText ? JSON.parse(previousText) : null;
      noteCrossTabImmediateDeletion(code, previous, record);
      if (ours && previous && recordJson(ours) !== previousText) {
        const deletedHere = immediateSaveDeleted.get(code);
        if (deletedHere && deletedHere.size) {
          ours.payload.charts = (ours.payload.charts || [])
            .filter((item) => !deletedHere.has(item.id));
          for (const id of deletedHere) {
            if (ours.saved) delete ours.saved[id];
          }
        }
        libraries.set(code, mergeCacheRecords(previous, ours, record));
      } else {
        libraries.set(code, record);
      }
      cacheBase.set(code, recordJson(record));
      lastIncomingRecords.set(code, recordJson(record));
      changed = true;
    }
    // A remembered library missing from the local file was
    // unremembered or deleted elsewhere.
    if (fullLocal) {
      for (const [code, ours] of [...libraries]) {
        if (code === activeCode || !ours.keep || incoming.has(code)
          || incomingDeleted.has(code)) continue;
        if (recordDirty(ours)) {
          ours.keep = false; // keep the work, session-only
        } else {
          libraries.delete(code);
          cacheBase.delete(code);
          lastIncomingRecords.delete(code);
          if (browsedLibraryCode === code) browsedLibraryCode = activeCode;
        }
        changed = true;
      }
    }

    if (activeCode) {
      const deletion = incomingDeleted.get(activeCode);
      const record = incoming.get(activeCode);
      if (deletion) {
        cacheTombstones.add(activeCode);
        cacheDeleted.set(activeCode, deletion);
        if (anyDirty()) {
          library.dead = true;
          library.deadReason = normalizeDeadReason(deletion.reason);
          library.keep = false;
          library.changedElsewhere = false;
          library.otherTabConflict = false;
          toast = `${deadReasonText(library.deadReason, { active: true })} Your unsaved changes are kept here; open a new library to merge them in.`;
          changed = true;
        } else {
          libraries.delete(activeCode);
          lastIncomingRecords.delete(activeCode);
          if (elements.libraryDialog.open) closeDialog(elements.libraryDialog);
          closeDialog(elements.manageLibraryDialog);
          closeDialog(elements.shareLibraryDialog);
          leaveActiveLibrary();
          showToast(deadReasonText(deletion.reason, { active: true }));
          return;
        }
      } else if (!record) {
        if (fullLocal && library.keep) {
          library.keep = false;
          toast = `“${library.name}” will not be remembered in this browser.`;
          toastMetaPending = { rememberCode: activeCode, keep: false };
          changed = true;
        }
      } else if (validRecord(record)
        && recordJson(record) !== recordJson(libraries.get(activeCode))) {
        changed = adoptActiveRecord(record, syncBases.get(activeCode)) || changed;
        if (library.otherTabConflict && !toast) {
          toast = 'This chart changed in another tab. Your unsaved changes here are kept.';
        }
      }
    } else if (appMode === 'collab' && collabSession) {
      // Keep the owner-library detection honest if sharing or
      // the library changed in another tab.
      const ownerId = findOwnerLibrary(collabSession.id, collabSession.key)?.chartId || null;
      if (ownerId !== collabSession.ownerChartId) {
        collabSession.ownerChartId = ownerId;
        changed = true;
      }
    }

    // A guest tab joins a remembered library that newly
    // arrives from another tab — opened from its magic link
    // there, created there, or adopted by a sign-in there —
    // merging its guest chart in unsaved, signed in or not:
    // the library is remembered in this browser, so a fresh
    // tab would open it, and this tab showing no switcher
    // would just be stale. Only newly known libraries pull a
    // guest tab in; a guest tab that already knew its
    // libraries is a deliberate guest session (a snapshot
    // copy, say) and stays guest signed out. Session-only
    // libraries never arrive here as remembered records, so
    // they stay in their own tab. Signed in is the exception
    // to already-known: signed in should not mean guest mode
    // in any tab, so a known library opens even when the
    // arriving record changed nothing.
    if (appMode === 'guest' && !guestLibraryOpenInFlight) {
      const preferred = newlyKnown.includes(incomingActiveCode)
        ? incomingActiveCode : newlyKnown[0];
      const record = preferred
        ? libraries.get(preferred)
        : identityUser
          ? [...libraries.values()].find((item) => item.keep && !item.dead)
          : null;
      if (record && !record.dead) {
        guestLibraryOpenInFlight = true;
        openLibrary(record.code, { keep: true })
          .catch((error) => console.warn(
            'Could not open the library from another tab:', error))
          .finally(() => { guestLibraryOpenInFlight = false; });
        return;
      }
    }
    if (!changed) return;
    tabSyncToastShown = false;
    writeLibraryCache();
    render();
    refreshManageDialog();
    restorePanelFocus(focus);
    if (toast) {
      showToast(toast, toastMetaPending);
    } else if (toastMeta && toastMeta.rememberCode
      && elements.toast.classList.contains('visible')) {
      // A remember toast still on screen must not keep stating
      // the opposite of what another tab just changed it to.
      const record = libraries.get(toastMeta.rememberCode);
      const keep = record ? Boolean(record.keep)
        : (library && library.code === toastMeta.rememberCode
          ? Boolean(library.keep) : null);
      if (keep !== null && keep !== toastMeta.keep) {
        const name = (record && record.payload.name)
          || (library && library.name) || 'My charts';
        showToast(keep
          ? `“${name}” will be remembered in this browser.`
          : `“${name}” will not be remembered in this browser.`,
        { rememberCode: toastMeta.rememberCode, keep });
      }
    }
  }

  // Adopt another tab's version of the active library, chart
  // by chart. Returns whether anything visibly changed.
  function adoptActiveRecord(record, basedOn = null) {
    const previousText = lastIncomingRecords.get(library.code);
    if (previousText === recordJson(record)) return false;
    // A tab writing back a record it just adopted bases the
    // write on that record itself. Such an echo can arrive
    // after a newer write here and must not revert it. The
    // same holds for any superseded shared state arriving
    // late, unless it is based on the current state (a
    // genuine revert to that state).
    if (basedOn && basedOn === recordContentHash(record)) return false;
    if ((!basedOn
        || (basedOn !== recordContentHash(libraries.get(library.code))
          && basedOn !== lastOwnRecordHash.get(library.code)))
      && sharedRecordHistory.get(library.code)?.has(recordContentHash(record))) {
      return false;
    }
    // A stale session-only echo (the other tab converting to
    // unremembered, then this tab remembering again) must not
    // downgrade a library local storage currently remembers.
    if (!record.keep && library.keep) {
      const stored = readStoredCacheFiles().records.get(library.code);
      if (stored && stored.keep) return false;
    }
    const previous = previousText ? JSON.parse(previousText) : null;
    noteCrossTabImmediateDeletion(library.code, previous, record);
    // Divergent: the other tab's change was not based on the
    // state this tab shows (race, or we edited while adoption
    // was deferred). Only then can contents differ at all.
    const divergent = Boolean(basedOn)
      && basedOn !== recordContentHash(libraries.get(library.code));
    const previousItems = recordItems(previous);
    const incomingItems = recordItems(record);
    const currentById = new Map(state.charts.map((chart) => [chart.id, chart]));
    const charts = [];
    const newSaved = new Map();
    const entries = new Map();
    let conflict = false;
    let nonActiveConflict = false;
    let adoptedActive = false;
    const ids = [...incomingItems.keys(),
      ...[...currentById.keys()].filter((id) => !incomingItems.has(id))];
    for (const id of ids) {
      const item = incomingItems.get(id);
      const current = currentById.get(id);
      const previousItem = previousItems.get(id);
      if (item && !current) {
        const chart = itemChart(item);
        if (!chart) continue;
        charts.push(chart);
        if (record.saved && record.saved[id]) newSaved.set(id, record.saved[id]);
        entries.set(id, {
          collab: item.collab || null,
          collabUpdatedAt: item.collabUpdatedAt || null,
          modifiedAt: item.modifiedAt || null
        });
        continue;
      }
      if (!item && current) {
        if (previousItem && !chartDirty(current)) {
          continue; // deleted elsewhere, clean here: drop it
        }
        const flight = immediateSavesInFlight
          .get(`${library.code}:${id}`);
        if (previousItem && flight && flight.tombstone) {
          continue; // deleted elsewhere during its creation save
        }
        // Locally new, or deleted elsewhere while dirty here:
        // keep the work. A deleted chart's baseline goes, so
        // it reads unsaved and saving re-adds it.
        charts.push(current);
        if (!previousItem && savedCharts.has(id)) {
          newSaved.set(id, savedCharts.get(id));
        }
        if (previousItem && id === state.activeChartId) conflict = true;
        entries.set(id, previousItem
          ? { collab: null, collabUpdatedAt: null, modifiedAt: null }
          : library.entries.get(id) || { collab: null, collabUpdatedAt: null, modifiedAt: null });
        continue;
      }
      if (!item || !current) continue;
      const incomingChart = itemChart(item);
      if (!incomingChart) { charts.push(current); continue; }
      const previousChart = itemChart(previousItem);
      // A record based on an older server version than ours is
      // a stale snapshot for any chart it holds clean: the
      // other tab reverting its conflicted edit must not undo
      // a save made here. Its genuinely dirty charts still
      // mirror, against our baseline.
      const staleBase = record.baseUpdatedAt && library.baseUpdatedAt
        && record.baseUpdatedAt < library.baseUpdatedAt;
      const incomingBaseline = record.saved && record.saved[id]
        ? JSON.parse(record.saved[id]) : null;
      const incomingCleanStale = staleBase && incomingBaseline
        && sameChartData(incomingChart, incomingBaseline)
        && savedCharts.get(id) !== (record.saved && record.saved[id]);
      const incomingChanged = !incomingCleanStale && (!previousItem
        || !sameChartData(incomingChart, previousChart)
        || (record.saved && record.saved[id]) !== (previous.saved && previous.saved[id])
        || recordJson(item.collab) !== recordJson(previousItem.collab));
      const locallyChanged = previousItem
        ? !sameChartData(current, previousChart)
        : chartDirty(current);
      if (incomingChanged && chartDirty(current)
        && (locallyChanged
          || (divergent && sharedOrigin.get(library.code) === 'own'))
        && !sameChartData(current, incomingChart)) {
        // Divergent edits to this chart: keep ours, keep the
        // old baseline (revert/save semantics unchanged),
        // adopt only the collaboration metadata.
        charts.push(current);
        if (savedCharts.has(id)) newSaved.set(id, savedCharts.get(id));
        entries.set(id, {
          collab: item.collab || null,
          collabUpdatedAt: item.collabUpdatedAt || null,
          modifiedAt: item.modifiedAt || null
        });
        if (id === state.activeChartId) conflict = true;
        else nonActiveConflict = true;
        continue;
      }
      if (incomingChanged) {
        charts.push(incomingChart);
        if (staleBase && savedCharts.has(id)) newSaved.set(id, savedCharts.get(id));
        else if (record.saved && record.saved[id]) newSaved.set(id, record.saved[id]);
        if (id === state.activeChartId
          && !sameChartData(current, incomingChart)) adoptedActive = true;
      } else {
        charts.push(current);
        if (savedCharts.has(id)) newSaved.set(id, savedCharts.get(id));
      }
      entries.set(id, staleBase && library.entries.get(id)
        ? library.entries.get(id)
        : {
          collab: item.collab || null,
          collabUpdatedAt: item.collabUpdatedAt || null,
          modifiedAt: item.modifiedAt || null
        });
    }
    // Zero charts is valid: a clean tab viewing the chart
    // another tab deleted down to empty goes empty, while a
    // dirty tab kept its copy above as unsaved work.
    library.name = record.payload.name || library.name;
    library.keep = Boolean(record.keep);
    library.dead = Boolean(record.dead);
    library.deadReason = record.deadReason || null;
    library.modifiedAt = latestTimestamp(library.modifiedAt,
      record.modifiedAt, record.payload.modifiedAt, record.baseUpdatedAt);
    if (!conflict && !nonActiveConflict) {
      // No chart is in dispute, so the other tab's server base
      // is ours too; a later save must not prompt about a
      // version this tab has already adopted.
      if (!library.baseUpdatedAt
        || (record.baseUpdatedAt && record.baseUpdatedAt >= library.baseUpdatedAt)) {
        library.baseUpdatedAt = record.baseUpdatedAt;
        library.changedElsewhere = false;
      }
    }
    library.otherTabConflict = conflict;
    // The open chart is per-tab: a switch in the other tab
    // does not move this one. Only if this tab's chart is
    // gone (deleted elsewhere, clean here) does the view
    // fall back, to the other tab's chart if it still exists.
    let activeChartId = state.activeChartId;
    const incomingActive = record.payload.activeChartId;
    if (charts.some((chart) => chart.id === incomingActive)) {
      library.sharedActiveChartId = incomingActive;
    }
    if (!charts.some((chart) => chart.id === activeChartId)) {
      activeChartId = charts.some((chart) => chart.id === incomingActive)
        ? incomingActive : (charts[0] && charts[0].id) || null;
      library.sharedActiveChartId = activeChartId;
      adoptedActive = true;
    }
    state = { activeChartId, charts };
    savedCharts = newSaved;
    library.entries = entries;
    if (!conflict && !nonActiveConflict && record.history !== undefined) {
      restoreHistory(record.history);
    }
    if (adoptedActive) {
      resetMode();
      browsedChartId = activeChartId;
    }
    lastIncomingRecords.set(library.code, recordJson(record));
    noteSharedRecord(library.code, recordJson(record));
    sharedOrigin.set(library.code, 'other');
    cacheBase.set(library.code, recordJson(record));
    return true;
  }

  function processCollabSync(message) {
    if (!storageReady || tabSyncBusy()) {
      const echoChart = normalizeChart(message.chart);
      if (echoChart) echoChart.id = state.activeChartId;
      const isEcho = message.basedOn && echoChart
        && message.basedOn === collabStateHash(
          echoChart, message.saved, message.baseUpdatedAt);
      if (!(pendingCollabSync && isEcho)) pendingCollabSync = message;
      return;
    }
    if (appMode !== 'collab' || !collabSession || collabSession.dead
      || message.id !== collabSession.id) return;
    if (lastIncomingCollab
      && JSON.stringify(lastIncomingCollab) === JSON.stringify(message)) return;
    const incomingChart = normalizeChart(message.chart);
    if (!incomingChart) return;
    incomingChart.id = state.activeChartId;
    // The baseline carries the other tab's chart id; re-key it
    // to this tab's, or the chart would read dirty forever.
    let incomingSaved = null;
    try {
      const parsedSaved = message.saved ? JSON.parse(message.saved) : null;
      if (parsedSaved) {
        parsedSaved.id = state.activeChartId;
        incomingSaved = JSON.stringify(parsedSaved);
      }
    } catch { incomingSaved = null; }
    const current = activeChart();
    const previousChart = lastIncomingCollab
      ? normalizeChart(lastIncomingCollab.chart) : null;
    if (previousChart) previousChart.id = state.activeChartId;
    const locallyChanged = previousChart
      ? !sameChartData(current, previousChart)
      : isDirty();
    // Echo of a state the sender had just adopted, or a
    // superseded state arriving late: ignore, unless based
    // on the current state (a genuine revert).
    const incomingHistory = message.history !== undefined
      ? rekeyHistory(message.history, state.activeChartId) : null;
    const incomingHash = collabStateHash(
      incomingChart, incomingSaved, message.baseUpdatedAt, incomingHistory);
    if (message.basedOn && message.basedOn === incomingHash
      && !sameChartData(current, incomingChart)) return;
    if ((!message.basedOn
        || message.basedOn !== collabStateHash(
          current, savedCharts.get(current.id) || null,
          collabSession.baseUpdatedAt, historyStacks))
      && sharedCollabHistory.has(incomingHash)
      && !sameChartData(current, incomingChart)) return;
    const divergent = Boolean(message.basedOn)
      && message.basedOn !== collabStateHash(
        current, savedCharts.get(current.id) || null,
        collabSession.baseUpdatedAt, historyStacks);
    lastIncomingCollab = message;
    collabSharedOrigin = 'other';
    sharedCollabHistory.add(incomingHash);
    if (sameChartData(current, incomingChart)) {
      // Contents already match; history may still differ
      // (the other tab finished a title edit, say).
      if (incomingHistory && !(divergent && locallyChanged)) {
        historyStacks = incomingHistory;
      }
      if (!isDirty() || incomingSaved === JSON.stringify(current)) {
        collabSession.baseUpdatedAt = message.baseUpdatedAt;
        if (incomingSaved) savedCharts.set(current.id, incomingSaved);
        collabSession.otherTabConflict = false;
        persistCollabSession();
      }
      render();
      return;
    }
    if ((!locallyChanged
        && !(divergent && collabSharedOrigin === 'own')) || !isDirty()) {
      state = { activeChartId: incomingChart.id, charts: [incomingChart] };
      savedCharts = new Map(incomingSaved ? [[incomingChart.id, incomingSaved]] : []);
      collabSession.baseUpdatedAt = message.baseUpdatedAt;
      collabSession.otherTabConflict = false;
      if (incomingHistory) historyStacks = incomingHistory;
      resetMode();
      lastCollabBroadcast = JSON.stringify(message);
      persistCollabSession();
      render();
      return;
    }
    if (!collabSession.otherTabConflict) {
      showToast('This chart changed in another tab. Your unsaved changes here are kept.');
    }
    collabSession.otherTabConflict = true;
    render();
  }

  window.addEventListener('storage', (event) => {
    if (event.storageArea !== window.localStorage) return;
    // Sign-in state is browser-wide, like the libraries
    // cache: signing in or out in one tab mirrors here.
    if (event.key === IDENTITY_SESSION_KEY) {
      adoptIdentitySessionFromStorage(event.newValue);
      return;
    }
    if (event.key === IDENTITY_SIGNOUT_KEY) {
      adoptRemoteSignOut(event.newValue);
      return;
    }
    if (event.key === SHARED_CACHE_KEY) {
      try {
        processSharedSync(event.newValue
          ? JSON.parse(event.newValue)
          : { version: 1, keep: false, entries: [], removed: [] });
      } catch { /* unreadable */ }
      return;
    }
    // The guest mirror also lives in local storage and must
    // not sync: guest charts are independent sessions.
    if (event.key !== LIBRARIES_CACHE_KEY) return;
    const records = new Map();
    const deleted = new Map();
    const syncBases = new Map();
    let incomingActiveCode = null;
    try {
      const file = event.newValue ? JSON.parse(event.newValue) : null;
      if (file && parseLibraryCode(file.activeCode || '')) {
        incomingActiveCode = file.activeCode;
      }
      for (const record of (file && file.libraries) || []) {
        if (validRecord(record) && record.keep) records.set(record.code, record);
      }
      for (const entry of (file && file.deleted) || []) {
        if (entry && parseLibraryCode(entry.code)) {
          deleted.set(entry.code, {
            keep: true, reason: normalizeDeadReason(entry.reason)
          });
        }
      }
      if (file && file.sync && parseLibraryCode(file.sync.code)
        && typeof file.sync.basedOn === 'string') {
        syncBases.set(file.sync.code, file.sync.basedOn);
      }
    } catch { return; }
    processTabSync(records, deleted, {
      fullLocal: true, syncBases, activeCode: incomingActiveCode
    });
  });
  if (tabSyncChannel) {
    tabSyncChannel.onmessage = (event) => {
      const message = event.data || {};
      if (message.kind === 'record' && validRecord(message.record)) {
        processTabSync(new Map([[message.record.code, message.record]]),
          new Map(), {
            onlyKnown: true,
            syncBases: new Map(message.basedOn
              ? [[message.record.code, message.basedOn]] : [])
          });
      } else if (message.kind === 'deleted' && parseLibraryCode(message.code)) {
        processTabSync(new Map(), new Map([[message.code, {
            keep: false, reason: normalizeDeadReason(message.reason)
          }]]),
          { onlyKnown: true });
      } else if (message.kind === 'collab') {
        processCollabSync(message);
      } else if (message.kind === 'shared-collection') {
        processSharedSync(message.collection);
      }
    };
  }
  // A background tab may miss or sit on storage/broadcast
  // delivery, then get edited the moment it is switched back
  // to — based on a stale view. On return, re-read the
  // remembered-libraries file synchronously and adopt before
  // the user can act; if an input event somehow beats the
  // visibility/focus handlers, catch up in the capture phase
  // and swallow that first interaction if the chart changed
  // under it. Session-only libraries and collaboration
  // charts have no shared store to re-read (by design), so
  // they rely on broadcast delivery, which queues for hidden
  // tabs rather than dropping.
  let tabAway = false;
  function catchUpTabSync() {
    if (!storageReady) return false;
    adoptIdentitySessionFromStorage();
    const beforeChart = appMode === 'library' && library
      ? activeChart() : null;
    const before = beforeChart ? canonicalChart(beforeChart) : null;
    let file = null;
    try {
      const text = window.localStorage.getItem(LIBRARIES_CACHE_KEY);
      file = text ? JSON.parse(text) : null;
    } catch { return false; }
    const records = new Map();
    const deleted = new Map();
    const syncBases = new Map();
    for (const record of (file && file.libraries) || []) {
      if (validRecord(record) && record.keep) records.set(record.code, record);
    }
    for (const entry of (file && file.deleted) || []) {
      if (entry && parseLibraryCode(entry.code)) {
        deleted.set(entry.code, {
            keep: true, reason: normalizeDeadReason(entry.reason)
          });
      }
    }
    if (file && file.sync && parseLibraryCode(file.sync.code)
      && typeof file.sync.basedOn === 'string') {
      syncBases.set(file.sync.code, file.sync.basedOn);
    }
    processTabSync(records, deleted, {
      fullLocal: true, syncBases,
      activeCode: file && parseLibraryCode(file.activeCode || '')
        ? file.activeCode : null
    });
    try {
      const sharedText = window.localStorage.getItem(SHARED_CACHE_KEY);
      if (sharedText) processSharedSync(JSON.parse(sharedText));
    } catch { /* ignore */ }
    processPendingTabSync();
    const afterChart = appMode === 'library' ? activeChart() : null;
    return before !== null && afterChart
      && canonicalChart(afterChart) !== before;
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { tabAway = true; return; }
    if (tabAway) { tabAway = false; catchUpTabSync(); }
  });
  window.addEventListener('focus', () => {
    if (tabAway) { tabAway = false; catchUpTabSync(); }
  });
  window.addEventListener('pageshow', () => {
    if (tabAway) { tabAway = false; catchUpTabSync(); }
  });
  window.addEventListener('blur', () => { tabAway = true; });
  for (const type of ['pointerdown', 'keydown']) {
    window.addEventListener(type, (event) => {
      if (!tabAway) return;
      tabAway = false;
      if (catchUpTabSync()) {
        event.preventDefault();
        event.stopPropagation();
        showToast('Caught up with changes from another tab.');
      }
    }, true);
  }
  function validRecord(record) {
    return record && parseLibraryCode(record.code) && record.payload
      && Array.isArray(record.payload.charts);
  }
  // Returns { records, activeCode } from the libraries cache.
  function readLibrariesCache() {
    const records = new Map();
    let activeCode = null;
    let sessionActiveCode = null;
    for (const [storage, isSession] of [[window.sessionStorage, true], [window.localStorage, false]]) {
      try {
        const text = storage.getItem(LIBRARIES_CACHE_KEY);
        if (text) {
          const file = JSON.parse(text);
          for (const record of file.libraries || []) {
            if (validRecord(record)) {
              if (record.history !== undefined) {
                record.history = sanitizeHistory(record.history, { deep: false });
              }
              records.set(record.code, record);
            }
          }
          if (file.activeCode) {
            if (isSession) sessionActiveCode = file.activeCode;
            else activeCode = file.activeCode;
          }
        }
      } catch { /* try the other storage */ }
    }
    // This tab's choice wins over the remembered one.
    if (sessionActiveCode && records.has(sessionActiveCode)) activeCode = sessionActiveCode;
    if (!records.has(activeCode)) activeCode = records.keys().next().value || null;
    return { records, activeCode };
  }
  function applyLibraryPayload(payload, { mergeCharts = [], keepActiveId = null, savedBaselines = null } = {}) {
    const entries = new Map();
    const charts = [];
    for (const item of payload.charts || []) {
      const chart = chartFromData(item.data, item.id);
      if (!chart) continue;
      charts.push(chart);
      entries.set(chart.id, {
        collab: item.collab || null,
        collabUpdatedAt: item.collabUpdatedAt || null,
        modifiedAt: item.modifiedAt || null
      });
    }
    // Zero charts is a valid library: auto-created empty,
    // created empty, or emptied by deleting its last chart.
    // No chart is synthesized to fill it; merge charts below
    // (a non-pristine guest chart, a dead library's charts)
    // are the only additions, and they land unsaved.
    library.entries = entries;
    library.modifiedAt = latestTimestamp(library.modifiedAt,
      payload.modifiedAt, library.baseUpdatedAt);
    library.name = String(payload.name || 'My charts')
      .slice(0, LIMITS.maxLibraryNameLength);
    savedCharts = savedBaselines
      ? new Map(Object.entries(savedBaselines)
        .filter(([id, value]) => typeof value === 'string'
          && charts.some((chart) => chart.id === id)))
      : savedMap(charts);
    const mergedIds = [];
    for (const chart of mergeCharts) {
      if (charts.some((item) => item.id === chart.id)) chart.id = makeId('chart');
      charts.push(chart);
      entries.set(chart.id, {
        collab: null, collabUpdatedAt: null, modifiedAt: nowIso()
      });
      mergedIds.push(chart.id);
    }
    const activeChartId = keepActiveId && charts.some((chart) => chart.id === keepActiveId)
      ? keepActiveId
      : charts.some((chart) => chart.id === payload.activeChartId)
        ? payload.activeChartId
        : (charts[0] && charts[0].id) || null;
    library.sharedActiveChartId = charts.some(
      (chart) => chart.id === payload.activeChartId)
      ? payload.activeChartId : activeChartId;
    state = { activeChartId, charts };
    resetMode();
    return mergedIds;
  }

  function guestChartsToMerge() {
    if (appMode === 'guest') {
      // A pristine guest chart merges nowhere: opening or
      // signing into an empty library leaves it empty.
      if (!state.charts[0] || isPristineDefault(state.charts[0])) return [];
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
      throw statusError(410, 'Library link replaced.');
    }
    const plain = await decryptPayload(key, payload);
    return {
      payload: JSON.parse(TEXT_DECODER.decode(plain)),
      updatedAt: payload.updatedAt
    };
  }

  async function encryptLibraryPayload(code, payloadObject) {
    const { id, key } = await libraryIdAndKey(code);
    const plain = TEXT_ENCODER.encode(JSON.stringify(payloadObject));
    return {
      id,
      payload: { ...await encryptPayload(key, plain),
        updatedAt: nowIso() }
    };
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
      library.otherTabConflict = false;
      applyLibraryPayload(payload, { keepActiveId: state.activeChartId });
      clearSharedHistory();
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
      if (isGone(error)) {
        library.dead = true;
        library.changedElsewhere = false;
        writeLibraryCache();
        render();
        showToast('This library link no longer works — the library may have been deleted.');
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
      item.modifiedAt = latestTimestamp(item.modifiedAt, serverItem.modifiedAt);
      if (entries) {
        const entry = entries.get(item.id) || {};
        entry.collab = item.collab;
        entry.collabUpdatedAt = item.collabUpdatedAt;
        entry.modifiedAt = item.modifiedAt;
        entries.set(item.id, entry);
      }
    }
  }

  // PUT the library (saved baselines, plus the open chart when
  // includeActive). Warns before replacing a newer server version.
  // Returns false when the user declines or the link is dead.
  async function putLibrary({ includeActive = false, excludeChartId = null, code = null, force = false, quiet = false, noConflictPrompt = false } = {}) {
    const targetLibrary = code ? null : library;
    const targetCode = code || library.code;
    const payloadObject = libraryPayloadObject({ includeActive, excludeChartId });
    const markDead = () => {
      if (targetLibrary) {
        targetLibrary.dead = true;
        targetLibrary.changedElsewhere = false;
        if (library === targetLibrary) render();
        writeLibraryCache();
        if (!quiet) showToast('This library link no longer works — the library may have been deleted.');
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
      if (isGone(error)) {
        if (!targetLibrary) throw error;
        markDead();
        return false;
      }
      if (error.status !== 409 || force || noConflictPrompt) throw error;
      if (includeActive) {
        // Name the charts whose online version differs from
        // what this save would write, so the choice is about
        // those charts rather than the library in the abstract.
        let conflictTitles = [];
        try {
          const latest = await fetchLibrary(targetCode);
          const ours = new Map(payloadObject.charts.map((item) => [item.id, item]));
          const theirs = new Map((latest.payload.charts || [])
            .map((item) => [item.id, item]));
          const titleOf = (item) => {
            const chart = item && chartFromData(item.data, item.id);
            return (chart && chart.title) || 'Untitled chart';
          };
          const differs = (a, b) => {
            if (!a || !b) return true;
            const chartA = chartFromData(a.data, a.id);
            const chartB = chartFromData(b.data, b.id);
            return !chartA || !chartB
              || canonicalChart(chartA) !== canonicalChart(chartB);
          };
          for (const id of new Set([...ours.keys(), ...theirs.keys()])) {
            if (differs(ours.get(id), theirs.get(id))) {
              conflictTitles.push(titleOf(theirs.get(id) || ours.get(id)));
            }
          }
        } catch { /* fall back to the open chart below */ }
        if (!conflictTitles.length) {
          conflictTitles = [activeChart().title || 'Untitled chart'];
        }
        const plural = conflictTitles.length > 1;
        const heading = document.createElement('strong');
        heading.textContent = plural
          ? 'There’s a new online version of the following charts:'
          : 'There’s a newer online version of this chart.';
        const message = [heading];
        if (plural) {
          const list = document.createElement('ul');
          for (const title of conflictTitles) {
            const item = document.createElement('li');
            item.textContent = title;
            list.append(item);
          }
          message.push(list);
        } else {
          message.push(document.createElement('br'));
        }
        message.push(
          `You can discard your unsaved changes and use the online version${plural ? 's' : ''}, `
          + `or you can save now and overwrite the online version${plural ? 's' : ''}.`);
        const choice = await confirmAction(
          message,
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
        if (isGone(retryError)) {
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

  // Fetch the latest server payload, let the mutator edit
  // it, and PUT it back based on the version just fetched,
  // retrying the whole fetch-merge on a 409. This is the
  // additive write path: metadata changes (collaboration
  // entry, library name) and appending one newly created
  // chart both go through it, so a stale tab never PUTs its
  // whole library over newer chart data, and other local
  // unsaved charts are never committed by someone else's
  // operation. The mutator returns false when there is
  // nothing to change. Resolves to the payload as written
  // (or as fetched, when unchanged), its updatedAt, and
  // whether the server had moved past the target's base.
  // Updating the local base is the caller's decision:
  // metadata merges keep a stale base so a later save still
  // gets its conflict prompt, while an appended chart
  // adopts the payload and advances the base.
  async function fetchMergePutLibrary(target, mutator) {
    for (let attempt = 0; attempt < FETCH_MERGE_MAX_ATTEMPTS; attempt += 1) {
      let latest;
      try {
        latest = await fetchLibrary(target.code);
      } catch (error) {
        if (isGone(error)) {
          target.dead = true;
          if (library === target) {
            target.changedElsewhere = false;
            writeLibraryCache();
            render();
          }
        }
        throw error;
      }
      const stale = latest.updatedAt !== target.baseUpdatedAt;
      if (!mutator(latest.payload)) {
        return { changed: false, payload: latest.payload,
          updatedAt: latest.updatedAt, stale };
      }
      latest.payload.modifiedAt = nowIso();
      const { id, payload } = await encryptLibraryPayload(target.code, latest.payload);
      try {
        await storeRequest('library', id, 'PUT', {
          payload, baseUpdatedAt: latest.updatedAt, force: false
        });
      } catch (error) {
        if (error.status === 409) continue; // someone saved again; re-merge
        if (isGone(error)) target.dead = true;
        throw error;
      }
      return { changed: true, payload: latest.payload,
        updatedAt: payload.updatedAt, stale };
    }
    throw statusError(409, 'Library kept changing on the server.');
  }
  // A metadata-only change through the fetch-merge-put
  // helper. Cancelling an overwrite prompt must not leave
  // the server metadata describing a link that no longer
  // exists (or hiding one that does), which is why this
  // never PUTs the whole local library. This tab's base
  // stays where it was when the server had moved on, so a
  // later save still gets its conflict prompt; the banner
  // says the online version is newer.
  async function mergeLibraryMetadata(mutator, target = library) {
    const result = await fetchMergePutLibrary(target, mutator);
    const activeTarget = library && library.code === target.code;
    if (!result.changed) {
      if (result.stale && activeTarget) library.changedElsewhere = true;
      if (!result.stale) {
        target.baseUpdatedAt = result.updatedAt;
        if (activeTarget) library.baseUpdatedAt = result.updatedAt;
      }
      return true;
    }
    if (!result.stale) target.baseUpdatedAt = result.updatedAt;
    target.modifiedAt = result.payload.modifiedAt;
    if (activeTarget) {
      library.modifiedAt = result.payload.modifiedAt;
      library.offline = false;
      if (result.stale) {
        library.changedElsewhere = true;
      } else {
        library.baseUpdatedAt = result.updatedAt;
        library.changedElsewhere = false;
      }
    }
    writeLibraryCache();
    return true;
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
  async function saveLibraryChart({ force = false, quiet = false, noConflictPrompt = false } = {}) {
    const chart = activeChart();
    const targetLibrary = library;
    const entry = library.entries.get(chart.id);
    const ownFlight = !saveInFlight;
    if (ownFlight) saveInFlight = true;
    let librarySaved = false;
    try {
      const saved = await putLibrary({ includeActive: true, force, quiet, noConflictPrompt });
      if (!saved) return false;
      librarySaved = true;
      if (entry && entry.collab) {
        let updatedAt;
        try {
          updatedAt = await putCollabChart(entry.collab, chart, entry.collabUpdatedAt);
        } catch (error) {
          if (!isGone(error)) throw error;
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
          if (!quiet) showToast('Changes saved to your library. Its collaboration link no longer works — sharing may have been stopped.');
          savedCharts.set(chart.id, JSON.stringify(chart));
          writeLibraryCache();
          render();
          return true;
        }
        if (!updatedAt) {
          if (!quiet) showToast('Saved to your library. The collaboration link still shows the newer version saved through it.');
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
      library.otherTabConflict = false;
      if (!quiet) showToast('Changes saved to your library.');
      return true;
    } catch (error) {
      console.warn('Library save failed:', error);
      lastSaveError = error;
      if (!quiet) showToast(error.unavailable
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
    if (!chart) return;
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
  function activateRecord(record, chartId = null, { refreshShared = true } = {}) {
    if (saveInFlight) {
      showToast('Wait for the save to finish, then switch libraries.');
      return false;
    }
    cacheTombstones.delete(record.code);
    syncActiveState();
    if (sharedEntries.size || sharedRemoved.size) {
      writeSharedCollection();
    }
    appMode = 'library';
    collabSession = null;
    clearCollabSession();
    clearGuestStorage();
    library = {
      code: record.code,
      name: record.payload.name || 'My charts',
      keep: Boolean(record.keep),
      baseUpdatedAt: record.baseUpdatedAt,
      modifiedAt: latestTimestamp(record.modifiedAt,
        record.payload.modifiedAt, record.baseUpdatedAt),
      entries: new Map(),
      dead: Boolean(record.dead),
      deadReason: record.deadReason || null,
      offline: false,
      changedElsewhere: false
    };
    applyLibraryPayload(record.payload, {
      keepActiveId: chartId || tabSelection.charts[record.code] || null,
      savedBaselines: record.saved || null
    });
    restoreHistory(record.history);
    browsedLibraryCode = record.code;
    browsedChartId = state.activeChartId;
    writeLibraryCache();
    syncActiveRecord();
    lastIncomingRecords.set(record.code, recordJson(libraries.get(record.code)));
    pruneOwnSharedEntries();
    render();
    const entry = library.entries.get(state.activeChartId);
    if (refreshShared && entry && entry.collab && !library.dead) {
      refreshSharedChart(state.activeChartId).catch(() => {});
    }
    return true;
  }
  function switchLibrary(code, chartId = null) {
    catchUpTabSync();
    const record = libraries.get(code);
    if (!record) return;
    if (appMode === 'library' && library && library.code === code) {
      if (chartId) selectChart(chartId);
      return;
    }
    if (activateRecord(record, chartId)) {
      refreshCachedLibrary().catch(() => {});
      adoptKnownLibrary(code);
    }
  }
  // Finish removing a library from this browser (deleted
  // on the server, already gone, or removed from the Google
  // account): drop the record, tombstone it for other tabs,
  // close its dialogs, then leave it if it was active or
  // write the cache and render if it was not. The toast is
  // the caller's, after this returns.
  function finishLibraryRemoval(record,
    { reason = 'deleted', clearManage = false,
      closeFirst = null, beforeLeave = null } = {}) {
    const wasActive = appMode === 'library' && library
      && library.code === record.code;
    libraries.delete(record.code);
    forgetCreatedLibrary(record.code);
    noteCacheDeletion(record.code, record.keep, reason);
    if (browsedLibraryCode === record.code) {
      browsedLibraryCode = null;
    }
    if (clearManage && manageLibraryCode === record.code) {
      manageLibraryCode = null;
    }
    if (closeFirst) closeDialog(closeFirst);
    closeDialog(elements.manageLibraryDialog);
    closeDialog(elements.shareLibraryDialog);
    if (beforeLeave) beforeLeave();
    if (wasActive) {
      if (elements.libraryDialog.open) {
        closeDialog(elements.libraryDialog);
      }
      leaveActiveLibrary();
    } else {
      writeLibraryCache();
      render();
    }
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
    clearTabSelection();
    resetToGuestSession();
    writeLibraryCache();
    render();
  }
  async function openLibrary(code, { keep, merge = true, shouldContinue = null } = {}) {
    const pendingCollab = capturePendingShared();
    syncActiveState();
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
      if (pendingCollab) await addPendingShared(pendingCollab);
      return [];
    }
    const { payload, updatedAt } = await fetchLibrary(code);
    if (shouldContinue && !shouldContinue()) return null; // dialog cancelled meanwhile
    cacheTombstones.delete(code);
    // Unsaved work in a known copy survives a re-open: merge the
    // server payload under the cached charts when baselines say
    // this device has edits the server has not seen.
    const cached = known && recordDirty(known) ? known : null;
    const carryStacks = mergeCharts.length ? historyStacks : null;
    appMode = 'library';
    collabSession = null;
    clearCollabSession();
    library = {
      code, name: payload.name || 'My charts', keep: Boolean(keep),
      baseUpdatedAt: updatedAt,
      modifiedAt: latestTimestamp(payload.modifiedAt, updatedAt),
      entries: new Map(), dead: false, deadReason: null, offline: false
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
    if (cached) restoreHistory(cached.history);
    else if (known) restoreHistory(known.history);
    else clearHistory();
    if (carryStacks) {
      historyStacks = mergeHistoryStacks(null, historyStacks, carryStacks);
    }
    if (deadCode && deadCode !== code) { libraries.delete(deadCode); cacheTombstones.add(deadCode); }
    clearGuestStorage();
    browsedLibraryCode = code;
    browsedChartId = state.activeChartId;
    writeLibraryCache();
    syncActiveRecord();
    lastIncomingRecords.set(code, recordJson(libraries.get(code)));
    pruneOwnSharedEntries();
    render();
    if (pendingCollab) await addPendingShared(pendingCollab);
    return mergedIds;
  }

  // Creating a library: a pending copy/import chart is its
  // sole chart, saved in the initial creation payload, with
  // no seeded default beside it. Creating from a guest
  // session creates the library empty on the server and
  // keeps the guest chart, pristine or edited, loaded as
  // an unsaved chart in it; explicit Save commits it, and
  // Revert removes it into the empty library. Creating
  // from a dead library is a rescue: its charts, which
  // already existed on a server, carry in saved. Creating
  // another from a healthy library, or from a shared
  // chart with no pending copy, starts truly empty and
  // leaves everything else untouched. Auto-creating
  // "My Library" on sign-in is truly empty too, except
  // that a non-pristine guest chart carries in unsaved
  // (the guest merge rule); a pristine guest chart is
  // skipped, leaving the library empty.
  async function createLibrary(name,
    { pendingChart = null, autoCreate = false } = {}) {
    const pendingCollab = capturePendingShared();
    syncActiveState();
    const code = randomCode();
    const guestCarry = !pendingChart && !autoCreate
      && appMode === 'guest' && state.charts.length > 0;
    const deadCarry = !pendingChart && !autoCreate
      && appMode === 'library' && library && library.dead;
    const carry = guestCarry || deadCarry;
    const autoCarry = autoCreate && appMode === 'guest'
      && state.charts[0] && !isPristineDefault(state.charts[0]);
    const charts = pendingChart
      ? [clone(pendingChart)]
      : carry || autoCarry
        ? state.charts.map((chart) => clone(chart))
        : [];
    const previous = { appMode, library, state, savedCharts, historyStacks };
    const deadCode = appMode === 'library' && library && library.dead
      ? library.code : null;
    appMode = 'library';
    library = {
      code, name: name || 'My charts', keep: true,
      baseUpdatedAt: null, modifiedAt: nowIso(),
      entries: new Map(), dead: false, deadReason: null, offline: false
    };
    // A carried guest chart lands unsaved, auto-created or
    // explicit: the server library is created empty and
    // the chart reads unsaved until Save. A pending
    // copy/import and a dead library's rescued charts are
    // saved in the initial payload.
    savedCharts = autoCarry || guestCarry
      ? new Map() : savedMap(charts);
    for (const chart of charts) {
      library.entries.set(chart.id, {
        collab: null, collabUpdatedAt: null, modifiedAt: nowIso()
      });
    }
    state = {
      activeChartId: charts.length
        ? (carry && previous.state
          && charts.some((chart) => chart.id === previous.state.activeChartId)
          ? previous.state.activeChartId : charts[0].id)
        : null,
      charts
    };
    if (!carry && !autoCarry) clearHistory();
    try {
      await putLibrary({
        includeActive: charts.length > 0 && !autoCarry && !guestCarry,
        force: true
      });
    } catch (error) {
      appMode = previous.appMode;
      library = previous.library;
      state = previous.state;
      savedCharts = previous.savedCharts;
      historyStacks = previous.historyStacks;
      throw error;
    }
    if (deadCode) { libraries.delete(deadCode); cacheTombstones.add(deadCode); }
    noteCreatedLibrary(code);
    collabSession = null;
    clearCollabSession();
    clearGuestStorage();
    browsedLibraryCode = code;
    browsedChartId = state.activeChartId;
    writeLibraryCache();
    syncActiveRecord();
    lastIncomingRecords.set(code, recordJson(libraries.get(code)));
    render();
    if (pendingCollab) await addPendingShared(pendingCollab);
    return code;
  }

  // ---- Collaboration links ----
  async function encryptCollabChart(keyValue, chart) {
    const key = await importAesKey(base64UrlToBytes(keyValue));
    const plain = TEXT_ENCODER.encode(JSON.stringify(
      { data: Core.chartToBgrecoData(chart) }));
    return { ...await encryptPayload(key, plain), updatedAt: nowIso() };
  }

  // Returns the new updatedAt, or null when the user declines to
  // replace a version someone else saved in the meantime.
  async function putCollabChart(collab, chart, baseUpdatedAt, { noConflictPrompt = false } = {}) {
    const payload = await encryptCollabChart(collab.key, chart);
    const body = { payload, baseUpdatedAt: baseUpdatedAt || null, force: false };
    try {
      await storeRequest('collab', collab.id, 'PUT', body);
    } catch (error) {
      if (error.status !== 409) throw error;
      if (noConflictPrompt) return null;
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
    const key = await importAesKey(base64UrlToBytes(keyValue));
    const plain = await decryptPayload(key, payload);
    const data = JSON.parse(TEXT_DECODER.decode(plain)).data;
    return chartFromData(data, id);
  }

  async function deleteCollabObject(collab) {
    await storeRequest('collab', collab.id, 'DELETE', { ownerSecret: collab.ownerSecret });
  }

  async function createCollabLink() {
    const chart = activeChart();
    if (!chart || !library) return null;
    // No new sharing link for a zero-chair chart; managing
    // an existing one goes through the dialog, not here.
    if (totalChairCount(chart) === 0
      && !library.entries.get(chart.id)?.collab) return null;
    if (library.dead) {
      showToast('This library link no longer works. Open your new library first.');
      return null;
    }
    // A chart that was saved here before but is absent from
    // the online library was deleted elsewhere. Check
    // before creating anything, so the choice can honestly
    // say no sharing link was created: resave this copy
    // (additively, through the fetch-merge append, so other
    // online changes stand) and share it, or cancel. A
    // never-saved chart is absent for the ordinary reason
    // and keeps the save-now prompt below.
    if (savedCharts.has(chart.id)) {
      const latest = await fetchLibrary(library.code);
      const online = (latest.payload.charts || [])
        .find((item) => item.id === chart.id);
      if (!online) {
        elements.collabNote.textContent = '';
        const resave = await confirmAction(
          `“${chart.title || 'Untitled chart'}” is no longer in “${library.name}” online. It may have been deleted in another tab or on another device. Your copy here is intact, and no sharing link was created.`,
          { confirmLabel: 'Resave and share' }
        );
        if (!resave) return null;
        const resaved = await saveAppendedChart(
          library.code, clone(chart), { setServerActive: true });
        if (resaved !== true) {
          elements.collabNote.textContent =
            'Could not resave it to your library. Check your connection and try again.';
          return null;
        }
      } else if (online.collab
        && !library.entries.get(chart.id)?.collab) {
        // Shared elsewhere already: adopt that link instead
        // of creating a second one.
        const entry = library.entries.get(chart.id) || {};
        entry.collab = online.collab;
        entry.collabUpdatedAt = online.collabUpdatedAt || null;
        library.entries.set(chart.id, entry);
        writeLibraryCache();
        render();
        showToast('This chart was already shared. Here is its collaboration link.');
        return collabLink(entry.collab);
      }
    }
    let source = chart;
    if (chartDirty(chart)) {
      elements.collabNote.textContent = '';
      const saved = savedCharts.get(chart.id);
      if (!saved) {
        // A toast would hide behind this dialog; offer the
        // save right here, like the sign-out gate does.
        const saveNow = await confirmAction(
          'This chart has not been saved to your library yet. Save it now so it can be shared?',
          { confirmLabel: 'Save now' }
        );
        if (!saveNow) return null;
        await saveLibraryChart();
        if (chartDirty(chart)) return null;
      } else {
        const saveFirst = await confirmAction(
          'This chart has unsaved changes. The collaboration link will show the latest saved version.',
          { confirmLabel: 'Save and share', cancelLabel: 'Share without saving' }
        );
        if (saveFirst) {
          await saveLibraryChart();
          if (chartDirty(chart)) return null;
        } else {
          source = JSON.parse(saved);
        }
      }
    }
    elements.collabNote.textContent = 'Creating collaboration link…';
    // The collaboration key is 16 random bytes: the AES key
    // for this one chart, carried only in the link fragment.
    const key = bytesToBase64Url(crypto.getRandomValues(
      new Uint8Array(Core.LINK_FORMAT.collabKeyBytes)));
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
        const error = new Error(`“${chart.title || 'Untitled chart'}” is no longer in “${library.name}” online. It may have been deleted in another tab or on another device. Your copy here is intact.`);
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
      // Already deleted is success here; a collaboration
      // object is hard-deleted, so gone reads as 404 only.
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
      if (!isGone(error)) throw error;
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
        if (isGone(fetchError)) {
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
    entry.modifiedAt = payload.updatedAt;
    targetLibrary.modifiedAt = latestTimestamp(
      targetLibrary.modifiedAt, payload.updatedAt);
    writeLibraryCache();
    render();
    showToast('Updated from collaboration link.');
  }

  async function saveCollabChart({ quiet = false, noConflictPrompt = false } = {}) {
    const chart = activeChart();
    if (collabSession.dead) {
      if (!quiet) {
        showToast('This sharing link no longer works — sharing may have been stopped.');
      }
      lastSaveError = { status: 404 };
      return false;
    }
    try {
      const updatedAt = await putCollabChart(
        { id: collabSession.id, key: collabSession.key }, chart,
        collabSession.baseUpdatedAt, { noConflictPrompt }
      );
      if (!updatedAt) {
        lastSaveError = { status: 409 };
        return false;
      }
      collabSession.baseUpdatedAt = updatedAt;
      savedCharts.set(chart.id, JSON.stringify(chart));
      const entry = syncActiveSharedEntry();
      if (entry) {
        entry.modifiedAt = updatedAt;
        entry.updatedAt = nowIso();
        writeSharedCollection();
        if (identityUser) {
          mergeAccountShared(accountSharedEntries).catch((error) =>
            console.warn('Could not update the shared chart title with Google:', error));
        }
      }
      persistCollabSession();
      updateSaveUi();
      render();
      collabSession.otherTabConflict = false;
      if (!quiet) {
        showToast('Changes saved. Everyone with the link can see them.');
      }
      return true;
    } catch (error) {
      console.warn('Collaboration save failed:', error);
      lastSaveError = error;
      if (isGone(error)) {
        collabSession.dead = true;
        const entry = sharedEntries.get(collabSession.id);
        if (entry) entry.dead = true;
        clearCollabSession();
        writeSharedCollection();
      }
      if (!quiet) {
        showToast(isGone(error)
          ? 'This sharing link no longer works — sharing may have been stopped.'
          : serverErrorMessage(error, 'Could not save. Check your connection; your changes are still here.'));
      }
      render();
      return false;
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
    cacheBase = snapshotCacheBase();
    clearCollabSession();
    activateRecord(libraries.get(owner.record.code) || owner.record, owner.chartId);
  }

  async function openCollabChart(id, keyValue, { settle = true } = {}) {
    const existing = sharedEntries.get(id);
    const { payload, chart } = await fetchCollabChart(id, keyValue);
    // Unsaved work saved in the collection survives reopening
    // the link: the fetched version becomes the baseline only
    // when the local copy is clean.
    if (existing && existing.chart && sharedEntryDirty(existing)) {
      const local = clone(existing.chart);
      local.id = sharedChartId(id);
      activateCollabChart({
        id, key: keyValue, chart: local, saved: existing.saved,
        history: existing.history,
        baseUpdatedAt: existing.baseUpdatedAt
      });
      showToast('A newer version of this shared chart was saved. Revert or save your changes to see it.');
    } else {
      if (existing) {
        existing.chart = clone(chart);
        existing.title = chart.title || 'Untitled chart';
        existing.saved = JSON.stringify(chart);
        existing.baseUpdatedAt = payload.updatedAt;
        existing.modifiedAt = payload.updatedAt;
        existing.dead = false;
      }
      activateCollabChart({
        id, key: keyValue, chart,
        saved: JSON.stringify(chart),
        baseUpdatedAt: payload.updatedAt
      });
    }
    if (settle) await settleCurrentCollabShared({ direct: true });
  }

  // Reloading a collaboration tab: the stored session reopens the
  // shared chart (over any kept library) and re-fetches it. Unsaved
  // edits survive, like the guest/library caches; a newer online
  // version only replaces a clean chart, otherwise saving prompts
  // as usual. A dead link is reported here, not by falling back to
  // the library; the chart stays on screen and the stored session
  // is cleared so the next reload starts normally.
  async function restoreCollabSession(stored) {
    activateCollabChart({
      id: stored.id, key: stored.key, chart: stored.chart,
      saved: stored.saved, history: stored.history,
      baseUpdatedAt: stored.baseUpdatedAt,
      pendingShared: stored.pendingShared
    });
    let payload;
    let fetchedChart;
    try {
      ({ payload, chart: fetchedChart } = await fetchCollabChart(
        stored.id, stored.key, stored.chart.id));
    } catch (error) {
      if (isGone(error)) {
        collabSession.dead = true; // render() must not re-persist it
        const entry = sharedEntries.get(stored.id);
        if (entry) {
          entry.dead = true;
          syncActiveSharedEntry();
          writeSharedCollection();
        }
        clearCollabSession();
        showToast('That sharing link no longer works — sharing may have been stopped.');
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
    activateCollabChart({
      id: stored.id, key: stored.key, chart: fetchedChart,
      saved: JSON.stringify(fetchedChart), history: historyStacks,
      baseUpdatedAt: payload.updatedAt,
      pendingShared: collabSession.pendingShared
    });
    syncActiveSharedEntry();
    if (sharedEntries.size) writeSharedCollection();
    showToast('Updated from collaboration link.');
  }

  // ---- Google sign-in remembers library links ----
  // Netlify Identity provides the Google sign-in; the account
  // function stores this user's library codes (server-trusted
  // remembering) so signing in on another device finds them.
  // The magic link keeps working signed out, and signing out
  // forgets the libraries in this browser without revoking
  // anything. Identity/Google configuration itself is dashboard
  // work: enable Identity, add Google as an external provider,
  // and register branded Google OAuth credentials so the
  // consent screen shows this site's name.
  const IDENTITY_DEFAULT_EXPIRY_SECONDS = 3600;
  const IDENTITY_REFRESH_MARGIN_MS = 60_000;
  function identityUserFrom(user) {
    return { id: String(user.id), email: user.email || null };
  }
  function identityExpiry(expiresIn, expiresAt) {
    return expiresAt
      ? Number(expiresAt) * 1000
      : Date.now()
        + (Number(expiresIn) || IDENTITY_DEFAULT_EXPIRY_SECONDS)
          * 1000;
  }
  function writeIdentityCookie(name, value, { expires = null } = {}) {
    const secure = window.location.protocol === 'https:'
      ? '; secure' : '';
    document.cookie = `${name}=${value}; path=/; samesite=lax${secure}`
      + (expires ? `; expires=${expires}` : '');
  }
  function readIdentityCookie(name) {
    const match = document.cookie.match(
      new RegExp(`(?:^|; )${name}=([^;]*)`));
    return match ? match[1] : null;
  }
  function adoptIdentity(parsed, { resetAccount = false } = {}) {
    identitySession = parsed.session;
    identityUser = parsed.user;
    if (resetAccount) {
      accountCodes = new Set();
      accountLibraries = [];
    }
    setIdentityCookies();
    render();
  }
  function setIdentityCookies() {
    if (!identitySession) return;
    writeIdentityCookie('nf_jwt',
      encodeURIComponent(identitySession.accessToken));
    if (identitySession.refreshToken) {
      writeIdentityCookie('nf_refresh',
        encodeURIComponent(identitySession.refreshToken));
    }
  }
  function saveIdentitySession() {
    try {
      if (identitySession && identityUser) {
        window.localStorage.setItem(IDENTITY_SESSION_KEY, JSON.stringify({
          ...identitySession, user: identityUser
        }));
      } else {
        window.localStorage.removeItem(IDENTITY_SESSION_KEY);
      }
    } catch { /* session just will not persist */ }
    if (identitySession) setIdentityCookies();
  }
  function clearIdentitySession() {
    identityUser = null;
    identitySession = null;
    accountCodes = new Set();
    accountLibraries = [];
    accountSharedEntries = [];
    try { window.localStorage.removeItem(IDENTITY_SESSION_KEY); } catch { /* ignore */ }
    const expires = 'Thu, 01 Jan 1970 00:00:00 GMT';
    writeIdentityCookie('nf_jwt', '', { expires });
    writeIdentityCookie('nf_refresh', '', { expires });
  }
  function parseIdentitySessionValue(text) {
    try {
      const parsed = JSON.parse(text);
      if (parsed && parsed.accessToken && parsed.user && parsed.user.id) {
        return {
          session: {
            accessToken: parsed.accessToken,
            refreshToken: parsed.refreshToken || null,
            expiresAt: parsed.expiresAt || null
          },
          user: identityUserFrom(parsed.user)
        };
      }
    } catch { /* no stored session */ }
    return null;
  }
  // Mirror another tab's sign-in, sign-out, or token refresh.
  // The session lives in local storage, so every tab of this
  // browser shares one sign-in state; mirroring keeps a tab
  // from holding a stale signed-in or signed-out view.
  function adoptIdentitySessionFromStorage(text, { forceSync = false } = {}) {
    if (!storageReady) return;
    if (text === undefined) {
      try {
        const marker =
          window.localStorage.getItem(IDENTITY_SIGNOUT_KEY);
        if (marker && marker !== identitySignOutMarker) {
          adoptRemoteSignOut(marker);
          return;
        }
      } catch { /* storage unavailable */ }
    }
    if (text === undefined) {
      try { text = window.localStorage.getItem(IDENTITY_SESSION_KEY); }
      catch { return; }
    }
    const parsed = parseIdentitySessionValue(text);
    if (!parsed) {
      if (identityUser || identitySession) {
        // Signed out (or the session was cleared) elsewhere.
        // Library forgetting, when it is part of sign-out,
        // arrives through the libraries cache tombstones, so
        // unsaved work here is preserved exactly as a library
        // deletion in another tab preserves it.
        clearIdentitySession();
        render();
      }
      return;
    }
    if (identityUser && identityUser.id === parsed.user.id
      && !forceSync) {
      // Same user: a token refresh in another tab. Adopt the
      // fresh tokens silently so this tab never presents the
      // rotated-out refresh token.
      adoptIdentity(parsed);
      return;
    }
    if (tabSyncBusy()) {
      pendingIdentityAdoption = true;
      adoptIdentity(parsed);
      return;
    }
    adoptIdentity(parsed, { resetAccount: true });
    // The tab that signed in owns auto-creating "My Library"
    // for an empty account; adopting tabs just open what the
    // account remembers (or what arrives in the cache).
    syncAccountLibraries({
      openFirst: appMode === 'guest'
        || (appMode === 'collab' && collabSession?.pendingShared),
      allowAutoCreate: false
    }).catch((error) =>
      console.warn('Could not adopt sign-in from another tab:', error));
  }
  // Sign-out (or account deletion) in another tab forgets
  // this browser's libraries here too, unsaved library work
  // included: the tab that signed out already listed every
  // unsaved chart in its gate and the user chose to save or
  // sign out anyway, so keeping a dead copy here would undo
  // that choice. A guest chart and a collaboration chart
  // are not libraries and stay as they are. Session expiry
  // writes no marker and preserves libraries signed out.
  function adoptRemoteSignOut(marker, { force = false } = {}) {
    if (!storageReady) return;
    if (marker === undefined) {
      try { marker = window.localStorage.getItem(IDENTITY_SIGNOUT_KEY); }
      catch { return; }
    }
    if (!marker || (marker === identitySignOutMarker && !force)) return;
    identitySignOutMarker = marker;
    if (tabSyncBusy()) {
      pendingRemoteSignOut = true;
      clearIdentitySession();
      render();
      return;
    }
    if (appMode === 'library') {
      forgetBrowserLibraries(
        'Signed out in another tab. Libraries are forgotten in this browser.',
        { remote: true });
    } else {
      clearIdentitySession();
      // Forget the known libraries without disturbing a
      // guest or collaboration chart on screen.
      syncActiveRecord();
      for (const record of [...libraries.values()]) {
        noteCacheDeletion(record.code, record.keep, 'signed-out');
      }
      libraries = new Map();
      cacheBase = new Map();
      forgetSharedCollection({ broadcast: false });
      if (appMode === 'collab' && collabSession
        && !collabSession.ownerChartId) {
        collabSession.pendingShared = true;
        persistCollabSession();
      }
      writeLibraryCache();
      render();
      showToast('Signed out in another tab.');
    }
  }
  function loadIdentitySession() {
    let text = null;
    try {
      text = window.localStorage.getItem(IDENTITY_SESSION_KEY);
    } catch { /* no stored session */ }
    const parsed = parseIdentitySessionValue(text);
    if (parsed) {
      identitySession = parsed.session;
      identityUser = parsed.user;
      return true;
    }
    const cookie = readIdentityCookie('nf_jwt');
    if (cookie !== null) {
      try {
        identitySession = {
          accessToken: decodeURIComponent(cookie),
          refreshToken: null, expiresAt: null
        };
        return true;
      } catch { /* unreadable cookie */ }
    }
    return false;
  }
  async function identityRequest(path, options = {}) {
    if (!hostedStoreAvailable()) {
      const error = new Error('Google sign-in needs the hosted web version.');
      error.unavailable = true;
      throw error;
    }
    const response = await fetchWithTimeout(`${IDENTITY_ENDPOINT}${path}`, {
      cache: 'no-store', ...options
    });
    return jsonResponseData(response,
      (status) => `Identity server returned ${status}`);
  }
  async function fetchIdentityUser() {
    const user = await identityRequest('/user', {
      headers: { authorization: `Bearer ${identitySession.accessToken}` }
    });
    identityUser = identityUserFrom(user);
    saveIdentitySession();
    return identityUser;
  }
  async function refreshIdentitySession() {
    if (!identitySession || !identitySession.refreshToken) return false;
    try {
      const data = await identityRequest('/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(identitySession.refreshToken)}`
      });
      identitySession = {
        accessToken: data.access_token,
        refreshToken: data.refresh_token || identitySession.refreshToken,
        expiresAt: identityExpiry(data.expires_in)
      };
      saveIdentitySession();
      return true;
    } catch {
      return false;
    }
  }
  async function ensureIdentitySession() {
    if (!identitySession) return false;
    if (identitySession.expiresAt
      && identitySession.expiresAt
        < Date.now() + IDENTITY_REFRESH_MARGIN_MS) {
      if (!await refreshIdentitySession()) return false;
    }
    return true;
  }
  async function accountRequest(method, body) {
    if (!await ensureIdentitySession()) {
      throw statusError(401, 'Sign in required.');
    }
    const response = await fetchWithTimeout(ACCOUNT_ENDPOINT, {
      method,
      cache: 'no-store',
      headers: {
        authorization: `Bearer ${identitySession.accessToken}`,
        ...(body ? { 'content-type': 'application/json' } : {})
      },
      body: body ? JSON.stringify(body) : undefined
    });
    const data = await jsonResponseData(response, (status) =>
      status === 429 ? RATE_LIMIT_MESSAGE
        : status === 413
          ? 'Google remembering storage is full.'
          : `Account server returned ${status}`);
    if (data && data.user) {
      identityUser = identityUserFrom(data.user);
      saveIdentitySession();
    }
    if (data && Array.isArray(data.libraries)) {
      accountLibraries = data.libraries;
      accountCodes = new Set(data.libraries.map((entry) => entry.code));
    }
    if (data && Array.isArray(data.shared)) {
      accountSharedEntries = data.shared;
    }
    return data;
  }
  // Merge the account's remembered libraries into this browser
  // and this browser's libraries into the account. Dead links
  // are pruned from the account instead of resurrecting.
  async function syncAccountLibraries(options = {}) {
    if (!identitySession) return null;
    // A removal in progress must finish first, or this sync
    // could adopt the library back into the account.
    if (accountRemovalInFlight) await accountRemovalInFlight.catch(() => {});
    if (!identitySession) return null;
    if (accountSyncInFlight) return accountSyncInFlight;
    // Serialize across tabs too: three tabs restoring one
    // sign-in must not each auto-create a "My Library" for
    // an empty account, or race adoption posts. A tab that
    // waits re-reads the account after the first finishes
    // and simply opens what is remembered by then.
    const run = () => runAccountSync(options);
    accountSyncInFlight = navigator.locks && navigator.locks.request
      ? navigator.locks.request(
        ACCOUNT_SYNC_LOCK, run)
      : run();
    try {
      return await accountSyncInFlight;
    } finally {
      accountSyncInFlight = null;
    }
  }
  async function runAccountSync({ openFirst = false, allowAutoCreate = true } = {}) {
    const data = await accountRequest('GET');
    const remembered = (data && data.libraries) || [];
    const deadCodes = [];
    let firstCode = null;
    for (const entry of remembered) {
      if (!parseLibraryCode(entry.code)) continue;
      if (!firstCode) firstCode = entry.code;
      if (libraries.has(entry.code)) continue;
      try {
        const { payload, updatedAt } = await fetchLibrary(entry.code);
        const saved = {};
        for (const item of payload.charts || []) {
          const chart = chartFromData(item.data, item.id);
          if (chart) saved[item.id] = JSON.stringify(chart);
        }
        cacheTombstones.delete(entry.code);
        libraries.set(entry.code, {
          code: entry.code, keep: true, baseUpdatedAt: updatedAt,
          payload, saved, dead: false, history: {}
        });
      } catch (error) {
        if (isGone(error)) deadCodes.push(entry.code);
        else console.warn('Could not open a remembered library:', error);
      }
    }
    if (deadCodes.length) {
      await accountRequest('DELETE', { codes: deadCodes }).catch(() => {});
      if (firstCode && deadCodes.includes(firstCode)) {
        firstCode = remembered.map((entry) => entry.code)
          .find((code) => libraries.has(code)) || null;
      }
    }
    // Signing in adopts every library this browser knows,
    // so any stored exclusion list is cleared.
    try {
      window.localStorage.removeItem(ACCOUNT_EXCLUDED_KEY);
    } catch { /* nothing to clear */ }
    syncActiveRecord();
    // Adoption ends any session-only state: a library the
    // account remembers is remembered in this browser too.
    for (const record of libraries.values()) {
      if (!record.dead) record.keep = true;
    }
    if (library && !library.dead) library.keep = true;
    const local = [...libraries.values()]
      .filter((record) => !record.dead)
      .map((record) => ({
        code: record.code,
        name: record.payload.name || 'My charts'
      }));
    if (local.length) await accountRequest('POST', { libraries: local });
    writeLibraryCache();
    pruneOwnSharedEntries();
    await mergeAccountShared(data && data.shared);
    // A shared chart held pending across a guest import joins
    // the collection as soon as a library exists to hold it.
    if (appMode === 'guest' && heldPendingShared && libraries.size) {
      await addPendingShared(capturePendingShared());
    }
    // Signed in should not mean guest mode: an account that
    // remembers nothing, with nothing local to upload, gets
    // a fresh, truly empty "My Library". A non-pristine
    // guest chart carries in unsaved; a pristine one is
    // skipped and the library stays empty.
    const rememberedLive = remembered.some((entry) =>
      parseLibraryCode(entry.code) && !deadCodes.includes(entry.code));
    let autoCreated = false;
    const pendingSharedId = appMode === 'collab' && collabSession
      && collabSession.pendingShared ? collabSession.id : null;
    if (allowAutoCreate
      && (appMode === 'guest' || pendingSharedId)
      && !rememberedLive && !local.length) {
      try {
        const code = await createLibrary('My Library', { autoCreate: true });
        autoCreated = true;
        try {
          await rememberLibraryWithAccount(code, 'My Library');
        } catch (error) {
          console.warn('Could not remember the new library with Google:', error);
          showToast(accountCapacityMessage(error,
            'Created “My Library,” but Google remembering storage is full, so Google could not remember its link. Save the link from Share… in the library switcher, and remove remembered libraries or shared charts you no longer need.',
            'Created “My Library,” but Google could not remember its link. Save the link from Share… in the library switcher.'));
          return { data, autoCreated };
        }
        showToast('Created “My Library.”');
        if (pendingSharedId && sharedEntries.has(pendingSharedId)) {
          await openSharedEntry(pendingSharedId, { refresh: false });
        }
        return { data, autoCreated };
      } catch (error) {
        console.warn('Could not auto-create a library:', error);
        showToast('Signed in with Google, but “My Library” could not be created. Check your connection and try Create library…');
        render();
        return { data, autoCreated };
      }
    }
    if (openFirst && appMode === 'guest' && firstCode && libraries.has(firstCode)) {
      await openLibrary(firstCode, { keep: true });
    } else if (appMode === 'collab' && collabSession
      && collabSession.pendingShared && libraries.size) {
      await settleCurrentCollabShared();
    } else {
      render();
    }
    return { data, autoCreated };
  }
  async function rememberLibraryWithAccount(code, name) {
    if (!identityUser || !identitySession) return false;
    await accountRequest('POST', {
      libraries: [{ code, name: name || 'My charts' }]
    });
    return true;
  }
  async function forgetAccountLibrary(code) {
    if (!identityUser || !identitySession) return;
    await accountRequest('DELETE', { codes: [code] });
  }
  // Opening a known library while signed in adopts it too:
  // account sync uploads every local library, so a library
  // removed earlier and reopened from its link comes back.
  function adoptKnownLibrary(code) {
    if (!identityUser || !identitySession || accountCodes.has(code)) return;
    syncAccountLibraries().catch((error) =>
      console.warn('Could not remember the opened library with Google:', error));
  }
  function startGoogleSignIn(pending = null) {
    if (!hostedStoreAvailable()) {
      showToast('Google sign-in needs the hosted web version.');
      return;
    }
    try {
      if (pending) {
        window.localStorage.setItem(IDENTITY_PENDING_KEY, JSON.stringify({
          ...pending, path: window.location.pathname
        }));
      } else {
        window.localStorage.removeItem(IDENTITY_PENDING_KEY);
      }
    } catch { /* pending intent just will not survive the redirect */ }
    window.location.href = `${IDENTITY_ENDPOINT}/authorize?provider=google`;
  }
  function takeIdentityPending() {
    try {
      const parsed = JSON.parse(window.localStorage.getItem(IDENTITY_PENDING_KEY));
      window.localStorage.removeItem(IDENTITY_PENDING_KEY);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch { return null; }
  }
  // The OAuth return lands with tokens in the hash. Consume and
  // clear it before anything else reads the address, then merge
  // remembered libraries and finish any pending create.
  async function handleIdentityCallback() {
    const params = new URLSearchParams(window.location.hash.slice(1));
    const accessToken = params.get('access_token');
    if (!accessToken) return false;
    window.history.replaceState(null, '', pageUrl());
    identitySession = {
      accessToken,
      refreshToken: params.get('refresh_token') || null,
      expiresAt: identityExpiry(params.get('expires_in'),
        params.get('expires_at'))
    };
    const pending = takeIdentityPending();
    try {
      await fetchIdentityUser();
      const syncResult = await syncAccountLibraries({
        openFirst: !pending || pending.action !== 'create',
        allowAutoCreate: !pending || pending.action !== 'create'
      });
      render();
      if (pending && pending.action === 'create') {
        const name = pending.name || 'My charts';
        const pendingChart = takePendingLibraryChart();
        await discardPendingCollabChanges(pendingChart);
        const code = await createLibrary(name, {
          pendingChart: pendingChart && pendingChart.chart
        });
        let remembered = false;
        let rememberCapacityFull = false;
        try {
          remembered = await rememberLibraryWithAccount(code, name);
        } catch (error) {
          rememberCapacityFull = Boolean(error && error.status === 413);
          console.warn('Could not remember the new library with Google:', error);
        }
        await finishPendingLibraryChart(code, pendingChart, name);
        showBookmarkStep(code, { remembered, rememberCapacityFull });
      } else if (!syncResult || !syncResult.autoCreated) {
        showToast(identityUser.email
          ? `Signed in as ${identityUser.email}. Your library links are remembered.`
          : 'Signed in with Google. Your library links are remembered.');
      }
    } catch (error) {
      if (error && error.status === 413) {
        console.warn('Google remembering storage is full:', error);
        render();
        showToast('Signed in with Google, but Google remembering storage is full, so some links could not be remembered. Remove remembered libraries or shared charts you no longer need. Your magic links still work.');
        return true;
      }
      console.warn('Google sign-in failed:', error);
      clearIdentitySession();
      render();
      showToast('Google sign-in could not be completed. Your magic links still work.');
    }
    return true;
  }
  async function restoreIdentitySession() {
    if (!loadIdentitySession()) return false;
    try {
      if (!identityUser) await fetchIdentityUser();
      await syncAccountLibraries({ openFirst: true });
      render();
      return true;
    } catch (error) {
      if (error.status === 401 || error.status === 403) {
        clearIdentitySession();
        render();
      } else {
        // Offline or Identity not configured yet: keep the
        // session and the magic-link flows fully working.
        console.warn('Could not restore Google sign-in:', error);
        render();
      }
      return false;
    }
  }

  // ---- Load / Save / manage library dialogs ----
  const showLibraryLinkError = errorShower(elements.libraryLinkError);
  const showSignInError = errorShower(elements.signInError);
  const showSaveLibraryError = errorShower(elements.saveLibraryError);
  const showLibraryManageError = errorShower(elements.libraryManageError);

  function refreshLoadLibraryDialog() {
    const signedIn = Boolean(identityUser);
    elements.libraryGoogleSection.hidden = signedIn;
    // Signed in, there is no remember choice to make:
    // opening a library adds it to the account.
    elements.libraryKeepRow.hidden = signedIn;
    elements.librarySignedInNote.hidden = !signedIn;
    if (signedIn) {
      elements.librarySignedInNote.textContent =
        'You’re signed in with Google. Opening this library will add it to your account.';
    }
  }

  function openLoadLibraryDialog() {
    showLibraryLinkError(library && library.dead
      ? 'This library link no longer works — the library may have been deleted. Paste a library link; your charts here will merge into it.'
      : '');
    refreshLoadLibraryDialog();
    openDialog(elements.loadLibraryDialog);
    elements.libraryCodeInput.focus();
  }

  function openSaveLibraryDialog() {
    showSaveLibraryError('');
    const signedIn = Boolean(identityUser);
    elements.saveLibraryTitle.textContent = signedIn
      ? 'Create new library' : 'Create library';
    const pendingNoun = pendingLibraryChart
      && pendingLibraryChart.kind === 'import'
      ? 'The imported chart' : 'Your copy';
    const magicLinkNote = 'You’ll get a magic link to bookmark or share; it is permanent unless you delete the library, and anyone with it can open and change the library.';
    elements.saveLibraryIntro.textContent = pendingLibraryChart
      ? (signedIn
        ? `You’re signed in, so it will be remembered with your Google account. ${pendingNoun} will be saved in the new library as its only chart.`
        : `Create a new online library. ${pendingNoun} will be saved in it as its only chart. ${magicLinkNote}`)
      : appMode === 'collab'
        ? (signedIn
          ? 'You’re signed in, so it will be remembered with your Google account. The new library will start empty, and the shared chart will be added to Shared with me.'
          : `Create a new online library. It will start empty, and the shared chart will be added to Shared with me. ${magicLinkNote}`)
        : appMode === 'library' && library && library.dead
          ? (signedIn
            ? 'You’re signed in, so it will be remembered with your Google account. Your charts here will be saved in the new library.'
            : `Create a new online library for your charts here; they will be saved in it. ${magicLinkNote}`)
          : appMode === 'library'
            ? (signedIn
              ? 'You’re signed in, so it will be remembered with your Google account. The new library will start empty; your current library and its charts stay as they are. You’ll also get its private magic link to copy, bookmark, or share.'
              : `Create a new online library. It will start empty; your current library and its charts stay as they are. ${magicLinkNote}`)
            : signedIn
              ? 'You’re signed in, so it will be remembered with your Google account. The chart on screen will stay open unsaved; Save it to keep it in the new library. You’ll also get its private magic link to copy, bookmark, or share.'
              : `Create a new online library. The chart on screen will stay open unsaved; Save it to keep it in the new library. ${magicLinkNote}`;
    elements.libraryCreateGoogleButton.querySelector('span').textContent =
      signedIn ? 'Create library' : 'Create and remember with Google';
    // Signed in, there is no choice to offer: creating
    // remembers with Google. The guest dialog keeps both.
    elements.libraryCreateOr.hidden = signedIn;
    elements.libraryCreateConfirmButton.hidden = signedIn;
    elements.libraryCreateHint.hidden = signedIn;
    elements.libraryNameInput.value = 'My charts';
    openDialog(elements.saveLibraryDialog);
    elements.libraryNameInput.focus();
    elements.libraryNameInput.select();
  }

  let manageRenaming = false;
  function setManageRenaming(renaming, { focus = true } = {}) {
    manageRenaming = renaming;
    elements.libraryManageNameInput.disabled = !renaming;
    elements.libraryManageRenameButton.hidden = renaming;
    elements.libraryManageNameSaveButton.hidden = !renaming;
    elements.libraryManageNameCancelButton.hidden = !renaming;
    if (focus) {
      if (renaming) {
        elements.libraryManageNameInput.focus();
        elements.libraryManageNameInput.select();
      } else {
        elements.libraryManageRenameButton.focus();
      }
    }
  }
  function showManageName(name) {
    elements.libraryManageNameInput.title = name;
    if (!manageRenaming) elements.libraryManageNameInput.value = name;
  }
  function openManageLibraryDialog(code) {
    syncActiveRecord();
    const record = libraries.get(code || (library && library.code));
    if (!record) return;
    manageLibraryCode = record.code;
    showLibraryManageError('');
    setManageRenaming(false, { focus: false });
    showManageName(record.payload.name || 'My charts');
    elements.libraryRemoveAccountButton.hidden = !identityUser;
    elements.libraryManageActions.classList.toggle('no-remove', !identityUser);
    openDialog(elements.manageLibraryDialog);
  }
  function manageRecord() {
    syncActiveRecord();
    return libraries.get(manageLibraryCode) || null;
  }
  function fillShareLibraryDialog(record) {
    const name = record.payload.name || 'My charts';
    const link = libraryLink(record.code);
    elements.shareLibraryTitle.textContent = `Share “${name}”`;
    elements.libraryShareLinkInput.value = link;
    elements.libraryShareDrag.href = link;
    elements.libraryShareDrag.textContent = name;
    elements.libraryShareEmail.href = libraryEmailHref(name, link);
    elements.libraryShareEmail.textContent =
      `Email link to ${name}`;
    const signedIn = Boolean(identityUser);
    elements.libraryShareWarning.classList.toggle('warning-row', !signedIn);
    elements.libraryShareWarningIcon.hidden = signedIn;
    elements.libraryShareWarningText.textContent = signedIn
      ? 'This magic link is permanent, unless you delete the library. Anyone with it has the same access to this library that you do.'
      : 'This magic link is permanent, unless you delete the library. Anyone with it can open and change your library. There is no password and no way to recover a lost link, so keep it somewhere safe.';
  }
  function openShareLibraryDialog(code) {
    syncActiveRecord();
    const record = libraries.get(code || (library && library.code));
    if (!record) return;
    shareLibraryCode = record.code;
    resetCopyButtons(elements.shareLibraryDialog);
    fillShareLibraryDialog(record);
    openDialog(elements.shareLibraryDialog);
  }

  function libraryEmailHref(name, link) {
    return `mailto:?subject=${encodeURIComponent(`Seating chart library link: ${name}`)}`
      + `&body=${encodeURIComponent(`“${name}” chart library: ${link}\n\nAnyone with this link can open and change the library, so keep it private.`)}`;
  }
  function showBookmarkStep(code,
    { remembered = false, rememberCapacityFull = false } = {}) {
    resetCopyButtons(elements.bookmarkDialog);
    closeDialog(elements.saveLibraryDialog);
    closeDialog(elements.manageLibraryDialog);
    closeDialog(elements.shareLibraryDialog);
    syncActiveRecord();
    const record = libraries.get(code);
    const name = (record && record.payload.name)
      || (library && library.code === code ? library.name : 'My charts');
    const link = libraryLink(code);
    elements.bookmarkIntro.replaceChildren();
    const intro = document.createElement('span');
    intro.textContent = remembered
      ? `You’re signed in with Google, so “${name}” will be there when you sign in again. Saving the link yourself is still a good backup. The magic link works for anyone, even if they’re not signed in, so keep it private.`
      : (rememberCapacityFull
        ? 'Google remembering storage is full, so Google could not remember this link. '
        : '')
        + 'This magic link is permanent, unless you delete the library. It is the only way back into your library. ';
    elements.bookmarkIntro.append(intro);
    if (!remembered) {
      const strong = document.createElement('strong');
      strong.className = 'unsaved';
      strong.textContent =
        'There is no password and no recovery if you lose it, so save it now.';
      elements.bookmarkIntro.append(strong);
    }
    elements.libraryBookmarkInput.value = link;
    elements.libraryBookmarkDrag.href = link;
    elements.libraryBookmarkDrag.textContent = name;
    elements.libraryBookmarkEmail.href = libraryEmailHref(name, link);
    elements.libraryBookmarkEmail.textContent =
      `Email link to ${name}`;
    // Google remembering is the safety net the checkbox was
    // substituting for, so it does not gate Done.
    elements.libraryBookmarkSavedRow.hidden = remembered;
    elements.libraryBookmarkSavedCheckbox.checked = false;
    elements.libraryBookmarkDoneButton.disabled = !remembered;
    openDialog(elements.bookmarkDialog);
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
  defineDialog(elements.loadLibraryDialog, {
    closeButtons: [elements.loadLibraryCloseButton],
    dismiss: cancelLoadLibrary,
    escape: 'dismiss'
  });
  // Cancelling the create dialog drops a pending copy/import
  // chart waiting on it, so it cannot land in a library
  // created later for another reason.
  const cancelSaveLibrary = () => {
    clearPendingLibraryChart();
    closeDialog(elements.saveLibraryDialog);
  };
  defineDialog(elements.saveLibraryDialog, {
    closeButtons: [elements.saveLibraryCloseButton],
    dismiss: cancelSaveLibrary,
    escape: 'dismiss'
  });
  defineDialog(elements.manageLibraryDialog, {
    closeButtons: [elements.manageLibraryCloseButton]
  });
  defineDialog(elements.shareLibraryDialog, {
    closeButtons: [elements.shareLibraryCloseButton]
  });
  defineDialog(elements.bookmarkDialog, {
    closeButtons: [elements.bookmarkCloseButton],
    dismiss: () => {
      closeDialog(elements.bookmarkDialog);
      if (appMode === 'library' && !activeChart()) {
        elements.emptyNewChartButton.focus();
      }
    }
  });
  elements.libraryBookmarkSavedCheckbox.addEventListener('change', () => {
    elements.libraryBookmarkDoneButton.disabled = !elements.libraryBookmarkSavedCheckbox.checked;
  });
  elements.libraryBookmarkDoneButton.addEventListener('click', () => {
    closeDialog(elements.bookmarkDialog);
    // The toast names the state creation actually landed
    // in: a guest chart carried in unsaved needs its Save,
    // an empty library has nothing to save yet, and a
    // saved landing gets the generic line.
    const chart = activeChart();
    showToast(appMode === 'library' && library && !chart
      ? `Created “${library.name}.” It is empty — New chart starts one.`
      : appMode === 'library' && library && chart
          && chartDirty(chart) && !savedCharts.has(chart.id)
        ? `Created “${library.name}.” Save the chart to keep it there.`
        : 'Your library is open. Save whenever you edit a chart.');
    if (queuedSharedPopup) {
      const queued = queuedSharedPopup;
      queuedSharedPopup = null;
      showRememberSharedPopup(queued);
    } else if (appMode === 'library' && !activeChart()) {
      // A newly created empty library lands focus on its
      // New chart button once the bookmark step is done.
      elements.emptyNewChartButton.focus();
    }
  });

  // Must-answer: Esc and backdrop clicks do not dismiss
  // it; Done applies the checkbox.
  defineDialog(elements.rememberLibraryDialog, {
    escape: 'must-answer', backdrop: false
  });
  elements.rememberLibraryDoneButton.addEventListener('click', () => {
    const queued = queuedSharedPopup;
    queuedSharedPopup = null;
    const keep = elements.rememberLibraryCheckbox.checked;
    if (appMode === 'library' && library) {
      library.keep = keep;
      const record = libraries.get(library.code);
      if (record) record.keep = keep;
      writeLibraryCache();
      render();
    }
    closeDialog(elements.rememberLibraryDialog);
    if (queued) showRememberSharedPopup(queued);
  });
  // Signed in, there is no remember choice to make: opening
  // an unknown link adds it to the account, and this notice
  // only reports that. Unlike the remember popup it is
  // freely dismissable (×, Done, Esc, or backdrop).
  defineDialog(elements.libraryAddedDialog, {
    closeButtons: [elements.libraryAddedCloseButton,
      elements.libraryAddedDoneButton]
  });
  function showRememberLibraryPopup() {
    elements.rememberLibraryText.textContent =
      `You opened “${library.name}” from its magic link. `
      + 'Remember it in this browser so it is here next time?';
    elements.rememberLibraryCheckbox.checked = true;
    openDialog(elements.rememberLibraryDialog);
    elements.rememberLibraryDoneButton.focus();
  }
  function showLibraryAddedNotice() {
    elements.libraryAddedText.textContent =
      `“${library.name}” was added to your Google account.`;
    openDialog(elements.libraryAddedDialog);
    elements.libraryAddedDoneButton.focus();
  }

  elements.libraryShareCopyButton.addEventListener('click', () =>
    copyLink(elements.libraryShareLinkInput, elements.libraryShareCopyButton));
  elements.libraryBookmarkCopyButton.addEventListener('click', () =>
    copyLink(elements.libraryBookmarkInput, elements.libraryBookmarkCopyButton));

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
        // Signed in, opening always remembers: the hidden
        // checkbox's state must not make it session-only.
        keep: Boolean(identityUser) || elements.libraryKeepCheckbox.checked,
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
      if (identityUser) {
        syncAccountLibraries().catch((error) =>
          console.warn('Could not remember the opened library with Google:', error));
      }
    } catch (error) {
      console.warn('Open library failed:', error);
      showLibraryLinkError(error.unavailable
        ? 'Library links need the hosted web version.'
        : isGone(error)
          ? 'That library link no longer works — the library may have been deleted.'
          : serverErrorMessage(error, 'Could not open that library. Check the link and your connection.'));
    } finally {
      elements.libraryOpenButton.disabled = false;
    }
  });

  elements.libraryGoogleSignInButton.addEventListener('click', () => {
    if (saveInFlight) {
      showLibraryLinkError('Wait for the save to finish, then sign in.');
      return;
    }
    startGoogleSignIn({ action: 'open' });
  });

  async function createLibraryFromDialog(rememberChoice) {
    const rememberWithGoogle = rememberChoice || Boolean(identityUser);
    if (saveInFlight) {
      showSaveLibraryError('Wait for the save to finish, then create the library.');
      return;
    }
    const name = (elements.libraryNameInput.value.trim() || 'My charts')
      .slice(0, LIMITS.maxLibraryNameLength);
    if (rememberWithGoogle && !identityUser) {
      // Sign in first; the pending intent finishes the create
      // when Google sends the browser back.
      startGoogleSignIn({ action: 'create', name });
      return;
    }
    elements.libraryCreateConfirmButton.disabled = true;
    elements.libraryCreateGoogleButton.disabled = true;
    try {
      // A pending import's chosen discard executes now, while
      // the shared chart is still on screen; cancelling this
      // dialog beforehand kept the unsaved work.
      await discardPendingCollabChanges(pendingLibraryChart);
      const code = await createLibrary(name, {
        pendingChart: pendingLibraryChart && pendingLibraryChart.chart
      });
      pendingSaveAfterOpen = false;
      let remembered = false;
      if (rememberWithGoogle) {
        try {
          remembered = await rememberLibraryWithAccount(code, name);
        } catch (error) {
          console.warn('Could not remember the new library with Google:', error);
          showToast(accountCapacityMessage(error,
            'Library created, but Google remembering storage is full, so Google could not remember its link. Save the link yourself, and remove remembered libraries or shared charts you no longer need.',
            'Library created, but Google could not remember its link. Save the link yourself.'));
        }
      }
      await finishPendingLibraryChart(code, undefined, name);
      showBookmarkStep(code, { remembered });
    } catch (error) {
      console.warn('Create library failed:', error);
      showSaveLibraryError(error.unavailable
        ? 'Library links need the hosted web version.'
        : serverErrorMessage(error, 'Could not create your library. Check your connection and try again.'));
    } finally {
      elements.libraryCreateConfirmButton.disabled = false;
      elements.libraryCreateGoogleButton.disabled = false;
    }
  }
  elements.libraryCreateConfirmButton.addEventListener('click', () =>
    createLibraryFromDialog(false));
  elements.libraryCreateGoogleButton.addEventListener('click', () =>
    createLibraryFromDialog(true));

  elements.libraryManageRenameButton.addEventListener('click', () => {
    const record = manageRecord();
    if (!record) return;
    showLibraryManageError('');
    elements.libraryManageNameInput.value = record.payload.name || 'My charts';
    setManageRenaming(true);
  });
  function cancelManageRename() {
    const record = manageRecord();
    showLibraryManageError('');
    if (record) showManageName(record.payload.name || 'My charts');
    setManageRenaming(false);
    if (record) elements.libraryManageNameInput.value = record.payload.name || 'My charts';
  }
  elements.libraryManageNameCancelButton.addEventListener('click', cancelManageRename);
  elements.libraryManageNameInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      saveManageRename();
    } else if (event.key === 'Escape') {
      // Cancel the rename, not the dialog.
      event.preventDefault();
      event.stopPropagation();
      cancelManageRename();
    }
  });
  elements.libraryManageNameSaveButton.addEventListener('click', saveManageRename);
  async function saveManageRename() {
    const record = manageRecord();
    if (!record || !manageRenaming) return;
    const name = (elements.libraryManageNameInput.value.trim()
      || 'My charts').slice(0, LIMITS.maxLibraryNameLength);
    const previous = record.payload.name || 'My charts';
    if (name === previous) { cancelManageRename(); return; }
    elements.libraryManageNameSaveButton.disabled = true;
    elements.libraryManageNameCancelButton.disabled = true;
    elements.libraryManageNameInput.disabled = true;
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
      touchRecordModified(current, []);
      if (library && library.code === record.code) library.name = name;
      writeLibraryCache();
      showManageName(name);
      setManageRenaming(false);
      render();
      refreshManageDialog();
      if (libraries.has(record.code)) showToast('Library name saved.');
      if (identityUser && accountCodes.has(record.code)) {
        accountRequest('POST', {
          libraries: [{ code: record.code, name }]
        }).catch((error) =>
          console.warn('Could not update the remembered library name:', error));
      }
    } catch (error) {
      if (!libraries.has(record.code)) return; // forgotten/deleted meanwhile
      record.payload.name = previous;
      if (library && library.code === record.code) library.name = previous;
      writeLibraryCache();
      render();
      // Stay in rename mode with the typed name for retry;
      // Cancel restores the saved name.
      showLibraryManageError(isGone(error)
        ? 'That library link no longer works — the library may have been deleted.'
        : serverErrorMessage(error, 'Could not save the name. Check your connection.'));
      elements.libraryManageNameInput.focus();
      elements.libraryManageNameInput.select();
    } finally {
      elements.libraryManageNameSaveButton.disabled = false;
      elements.libraryManageNameCancelButton.disabled = false;
      elements.libraryManageNameInput.disabled = !manageRenaming;
    }
  }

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
        if (isGone(error)) {
          finishLibraryRemoval(record);
          showToast('That library was already deleted.');
          return;
        }
        showLibraryManageError(serverErrorMessage(error,
          'Could not reach the server to delete your library. Check your connection and try again.'));
        return;
      }
    }
    syncActiveRecord(); // count this tab's charts as they stand
    const localRecord = libraries.get(record.code) || record;
    const name = (latestPayload && latestPayload.name) || localRecord.payload.name || 'My charts';
    // The server payload holds saved charts only; unsaved new
    // charts exist only here, and deleting loses those too.
    // Count both, and say which is which.
    const serverCharts = (latestPayload && latestPayload.charts) || [];
    const localCharts = localRecord.payload.charts || [];
    // Dead link: no server payload to count; saved baselines
    // say which local charts were ever saved.
    const serverIds = new Set(latestPayload
      ? serverCharts.map((item) => item.id)
      : Object.keys(localRecord.saved || {}));
    const unsavedOnly = localCharts.filter((item) => !serverIds.has(item.id)).length;
    const savedCount = latestPayload ? serverCharts.length : localCharts.length - unsavedOnly;
    const collabById = new Map();
    for (const item of [...serverCharts, ...localCharts]) {
      if (item.collab) collabById.set(item.collab.id, item.collab);
    }
    const collabs = [...collabById.values()];
    const collabClause = collabs.length
      ? `, and ${collabs.length} collaboration link${collabs.length === 1 ? '' : 's'} will stop working`
      : '';
    const unsavedClause = unsavedOnly
      ? ` ${unsavedOnly} unsaved chart${unsavedOnly === 1 ? '' : 's'} here, not yet on the server, will be lost too.`
      : '';
    const dirtyClause = !unsavedOnly && recordDirty(localRecord)
      ? ' Unsaved changes here will be lost too.' : '';
    if (!(await confirmAction(
      `Delete “${name}” from the server? Its ${savedCount} saved chart${savedCount === 1 ? '' : 's'} will be gone for everyone with the library link${collabClause}.${unsavedClause}${dirtyClause} This cannot be undone.`,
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
          if (isGone(error)) deletedCollabs += 1;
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
      finishLibraryRemoval(record, {
        beforeLeave: () => forgetAccountLibrary(record.code)
          .catch((error) => console.warn(
            'Could not forget the deleted library with Google:',
            error))
      });
      showToast(failedCollabs
        ? 'Library deleted, but a collaboration link could not be deleted and may still work.'
        : 'Library deleted from the server.');
    } finally {
      elements.libraryDeleteButton.disabled = false;
    }
  });

  // ---- Sign out: forget this browser, keep Google remembering ----
  const showUnsavedSignOutError = errorShower(elements.unsavedSignOutError);
  const showDeleteAccountError = errorShower(elements.deleteAccountError);
  function signOutLibraries() {
    syncActiveState();
    const sharedDirty = [...sharedEntries.values()]
      .filter(sharedEntryDirty)
      .map((entry) => entry.title || 'Untitled chart');
    // A shared chart open before any library exists is held
    // outside the collection; it still belongs in every
    // unsaved-changes list.
    if (appMode === 'collab' && collabSession
      && collabSession.pendingShared
      && !sharedEntries.has(collabSession.id) && isDirty()) {
      sharedDirty.push(activeChart().title || 'Untitled chart');
    }
    const shared = (sharedEntries.size || sharedDirty.length) ? [{
      code: SHARED_BROWSED,
      name: 'Shared with me',
      link: null,
      keep: sharedKeep,
      dirty: sharedDirty.length > 0,
      dirtyCharts: sharedDirty
    }] : [];
    return [...shared, ...[...libraries.values()].map((record) => {
      const dirtyCharts = browsedCharts(record)
        .filter((entry) => entry.dirty)
        .map((entry) => entry.chart.title || 'Untitled chart');
      return {
        code: record.code,
        name: record.payload.name || 'My charts',
        link: libraryLink(record.code),
        keep: record.keep,
        created: createdLibraryCodes.has(record.code),
        dead: Boolean(record.dead),
        dirty: dirtyCharts.length > 0,
        dirtyCharts
      };
    })];
  }
  function libraryLinkRow(entry) {
    const block = document.createElement('div');
    block.className = 'library-link';
    block.dataset.libraryCode = entry.code;
    const label = document.createElement('label');
    label.textContent = entry.name;
    const note = document.createElement('span');
    note.className = 'unsaved';
    note.textContent = ' (unsaved)';
    note.hidden = !entry.dirty;
    label.append(note);
    const row = document.createElement('div');
    row.className = 'share-link-row';
    const input = document.createElement('input');
    input.type = 'text';
    input.readOnly = true;
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.value = entry.link;
    input.setAttribute('aria-label', `Library link for ${entry.name}`);
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'copy-button';
    copy.textContent = 'Copy';
    copy.addEventListener('click', () => copyLink(input, copy));
    row.append(input, copy);
    block.append(label, row);
    return block;
  }
  let signOutBusy = false;
  let unsavedGateAction = { type: 'sign-out' };
  // The switcher header's Save all: bold label, regular red
  // count, and a disabled regular "✓ Saved" when nothing is
  // unsaved. Its width is reserved in the stylesheet, so
  // the two states occupy the same header room.
  function updateSaveAllButton() {
    const button = elements.librarySaveAllButton;
    if (!button) return;
    const count = totalUnsavedCount();
    button.replaceChildren();
    if (count > 0) {
      const label = document.createElement('span');
      label.className = 'save-all-label';
      label.textContent = 'Save all';
      const countSpan = document.createElement('span');
      countSpan.className = 'save-all-count';
      countSpan.textContent = ` (${count})`;
      button.append(label, countSpan);
      button.setAttribute('aria-label',
        `Save all ${count} unsaved chart${count === 1 ? '' : 's'}`);
    } else {
      button.textContent = '✓ Saved';
      button.removeAttribute('aria-label');
    }
    button.disabled = count === 0 || signOutBusy;
  }
  function updateSignOutState() {
    elements.signOutConfirmButton.disabled = signOutBusy;
    elements.signOutCancelButton.disabled = signOutBusy;
    elements.signOutCloseButton.disabled = signOutBusy;
    elements.deleteAccountButton.disabled = signOutBusy;
    elements.unsavedSignOutSaveButton.disabled = signOutBusy;
    elements.unsavedSignOutAnywayButton.disabled = signOutBusy;
    elements.unsavedSignOutCancelButton.disabled = signOutBusy;
    elements.libraryStaySaveButton.disabled = signOutBusy;
    elements.libraryStayKeepButton.disabled = signOutBusy;
    elements.libraryStayCloseButton.disabled = signOutBusy;
    updateSaveAllButton();
  }
  function openSignOutDialog() {
    if (!identityUser) return;
    updateSignOutState();
    openDialog(elements.signOutDialog);
    elements.signOutCancelButton.focus();
  }
  // Unsaved work gates the sign-out box, and removing a
  // library from the Google account: list the unsaved charts
  // in scope, then save them in one click (continuing to the
  // next box) or go ahead anyway. With nothing unsaved, the
  // next box opens directly.
  function openUnsavedSignOutDialog(action = { type: 'sign-out' }) {
    unsavedGateAction = action;
    const entries = signOutLibraries().filter((entry) => entry.dirty
      && (action.type !== 'remove-account' || entry.code === action.code));
    if (!entries.length) return false;
    elements.unsavedSignOutAnywayButton.textContent =
      action.type === 'remove-account' ? 'Remove anyway' : 'Sign out anyway';
    elements.unsavedSignOutList.replaceChildren(...entries.flatMap((entry) =>
      entry.dirtyCharts.map((title) => {
        const item = document.createElement('li');
        const strong = document.createElement('strong');
        strong.textContent = title;
        item.append(strong, ` in ${entry.name}`);
        return item;
      })));
    updateSignOutState();
    openDialog(elements.unsavedSignOutDialog);
    elements.unsavedSignOutSaveButton.focus();
    return true;
  }
  function startSignOut() {
    if (!identityUser) return;
    showUnsavedSignOutError('');
    if (!openUnsavedSignOutDialog()) openSignOutDialog();
  }
  // One click saves every unsaved chart in every library
  // this browser knows, running the exact toolbar action per
  // chart with no further confirmations. The loop stops at
  // the first failure — a conflict, a dead link, an
  // unreachable server — leaving the rest unsaved, rather
  // than skipping ahead. The library and chart the user was
  // viewing are restored either way. Returns the failure
  // message, or null when everything saved.
  async function signOutSaveAll(onlyCode = null) {
    if (signOutBusy) return;
    catchUpTabSync();
    const originCode = appMode === 'library' && library ? library.code : null;
    const originSharedId = appMode === 'collab' && collabSession
      && sharedEntries.has(collabSession.id) ? collabSession.id : null;
    const originChartId = state.activeChartId;
    // A pending shared chart has no collection entry for the
    // loops below to save or restore, so its screen state is
    // captured here and put back at the end.
    const pendingCollab = appMode === 'collab' && collabSession
      && collabSession.pendingShared
      && !sharedEntries.has(collabSession.id) ? {
        id: collabSession.id, key: collabSession.key,
        chart: clone(activeChart()),
        saved: savedCharts.get(state.activeChartId) || null,
        baseUpdatedAt: collabSession.baseUpdatedAt,
        dead: collabSession.dead, history: historyStacks
      } : null;
    signOutBusy = true;
    showUnsavedSignOutError('');
    updateSignOutState();
    let failure = null;
    try {
      if (pendingCollab && !onlyCode && isDirty()) {
        lastSaveError = null;
        const done = await saveCollabChart(
          { quiet: true, noConflictPrompt: true });
        if (!done || isDirty()) {
          const title = activeChart().title || 'Untitled chart';
          failure = lastSaveError && lastSaveError.status === 409
            ? `There's a newer online version of “${title}”, so it was not saved. Cancel and save it from the toolbar to choose which version wins.`
            : pendingCollab.dead
              ? `“${title}” can no longer be saved because its sharing link no longer works.`
              : `Could not save “${title}”, shared with you. Check your connection; its changes are still unsaved, and so are any after it.`;
        } else {
          pendingCollab.chart = clone(activeChart());
          pendingCollab.saved =
            savedCharts.get(state.activeChartId) || null;
          pendingCollab.baseUpdatedAt = collabSession.baseUpdatedAt;
        }
      }
      for (const record of failure ? [] : [...libraries.values()]) {
        if (onlyCode && record.code !== onlyCode) continue;
        syncActiveRecord();
        const current = libraries.get(record.code);
        if (!current || !recordDirty(current)) continue;
        const name = current.payload.name || 'My charts';
        if (!activateRecord(current, null, { refreshShared: false })) {
          failure = `Could not open “${name}”, so its changes are still unsaved.`;
          break;
        }
        const dirtyIds = state.charts.filter(chartDirty).map((chart) => chart.id);
        for (const chartId of dirtyIds) {
          if (!state.charts.some((chart) => chart.id === chartId)) continue;
          selectChart(chartId, { refreshShared: false });
          if (!isDirty()) continue;
          const title = activeChart().title || 'Untitled chart';
          if (library.dead) {
            failure = `“${name}” no longer works online, so “${title}” is still unsaved.`;
            break;
          }
          lastSaveError = null;
          const done = await saveLibraryChart(
            { quiet: true, noConflictPrompt: true });
          if (!done || isDirty()) {
            failure = lastSaveError && lastSaveError.status === 409
              ? `There's a newer online version of “${name}”, so “${title}” was not saved. Cancel and save it from the toolbar to choose which version wins.`
              : `Could not save “${title}” in “${name}”. Check your connection; its changes are still unsaved, and so are any after it.`;
            break;
          }
        }
        if (failure) break;
      }
      if (!failure && !onlyCode) {
        for (const entry of [...sharedEntries.values()]) {
          if (!sharedEntryDirty(entry)) continue;
          if (!await openSharedEntry(entry.id, { refresh: false })) {
            failure = `Could not open “${entry.title}” in Shared with me, so its changes are still unsaved.`;
            break;
          }
          if (!isDirty()) continue;
          lastSaveError = null;
          const done = await saveCollabChart(
            { quiet: true, noConflictPrompt: true });
          if (!done || isDirty()) {
            failure = lastSaveError && lastSaveError.status === 409
              ? `There's a newer online version of “${entry.title}”, so it was not saved. Cancel and save it from the toolbar to choose which version wins.`
              : entry.dead
                ? `“${entry.title}” can no longer be saved because its sharing link no longer works.`
                : `Could not save “${entry.title}” in Shared with me. Check your connection; its changes are still unsaved, and so are any after it.`;
            break;
          }
        }
      }
    } finally {
      // Back to where the user was viewing.
      syncActiveState();
      const origin = originCode && libraries.get(originCode);
      if (originSharedId && sharedEntries.has(originSharedId)
        && !(appMode === 'collab' && collabSession
          && collabSession.id === originSharedId)) {
        await openSharedEntry(originSharedId, { refresh: false });
      } else if (origin && (!library || library.code !== originCode)) {
        activateRecord(origin, originChartId, { refreshShared: false });
      } else if (origin && state.charts.some((chart) => chart.id === originChartId)) {
        selectChart(originChartId, { refreshShared: false });
      }
      if (pendingCollab
        && !(appMode === 'collab' && collabSession
          && collabSession.id === pendingCollab.id)) {
        activateCollabChart({ ...pendingCollab, pendingShared: true });
      }
      signOutBusy = false;
      updateSignOutState();
      render();
    }
    return failure;
  }
  // Shared landing for sign-out and account deletion: forget
  // every library in this browser and land in a fresh guest
  // session. writeLibraryCache keeps the deletion tombstones
  // so another tab cannot resurrect the forgotten libraries
  // from its cache merge.
  function forgetBrowserLibraries(toast, { remote = false, reason = 'signed-out' } = {}) {
    if (!remote) {
      // Tell other tabs this is a sign-out that forgets
      // libraries, not a session expiring.
      identitySignOutMarker = String(Date.now());
      try {
        window.localStorage.setItem(
          IDENTITY_SIGNOUT_KEY, identitySignOutMarker);
      } catch { /* other tabs still clear the session */ }
    }
    syncActiveRecord();
    for (const record of [...libraries.values()]) {
      noteCacheDeletion(record.code, record.keep, reason);
    }
    libraries = new Map();
    cacheBase = new Map();
    forgetSharedCollection();
    try {
      window.localStorage.removeItem(ACCOUNT_EXCLUDED_KEY);
    } catch { /* nothing to clear */ }
    clearIdentitySession();
    clearCollabSession();
    closeDialog(elements.unsavedSignOutDialog);
    closeDialog(elements.signOutDialog);
    closeDialog(elements.deleteAccountDialog);
    if (elements.libraryDialog.open) closeDialog(elements.libraryDialog);
    resetToGuestSession();
    clearTabSelection();
    clearGuestStorage();
    writeLibraryCache();
    render();
    showToast(toast);
  }
  async function identityLogout() {
    // Tell Identity first, while the token is still here;
    // local forgetting happens either way.
    if (!identitySession) return;
    await identityRequest('/logout', {
      method: 'POST',
      headers: { authorization: `Bearer ${identitySession.accessToken}` }
    }).catch((error) => console.warn('Identity logout failed:', error));
  }
  function continueUnsavedGate() {
    const action = unsavedGateAction;
    unsavedGateAction = { type: 'sign-out' };
    closeDialog(elements.unsavedSignOutDialog);
    if (action.type === 'remove-account') {
      const record = libraries.get(action.code);
      if (record) openRemoveAccountLibraryDialog(record);
    } else {
      openSignOutDialog();
    }
  }
  elements.unsavedSignOutSaveButton.addEventListener('click', async () => {
    if (signOutBusy) return;
    const action = unsavedGateAction;
    const failure = await signOutSaveAll(
      action.type === 'remove-account' ? action.code : null);
    if (failure) {
      // Stay in the gate, list refreshed to what is left.
      openUnsavedSignOutDialog(action);
      showUnsavedSignOutError(failure);
      return;
    }
    continueUnsavedGate();
  });
  elements.librarySaveAllButton.addEventListener('click', async () => {
    if (signOutBusy || totalUnsavedCount() === 0) return;
    elements.librarySaveAllError.hidden = true;
    elements.librarySaveAllError.textContent = '';
    const failure = await signOutSaveAll();
    renderLibraryPanel();
    updateSaveAllButton();
    if (failure) {
      elements.librarySaveAllError.textContent = failure;
      elements.librarySaveAllError.hidden = false;
    }
  });
  elements.unsavedSignOutAnywayButton.addEventListener('click', async () => {
    if (signOutBusy) return;
    // "Sign out anyway" is the decision itself: it signs
    // out directly, with no second confirmation box. The
    // remove-from-account form still continues to its own
    // dialog, which carries the link to copy.
    if (unsavedGateAction.type === 'sign-out') {
      unsavedGateAction = { type: 'sign-out' };
      closeDialog(elements.unsavedSignOutDialog);
      await doSignOut();
      return;
    }
    continueUnsavedGate();
  });
  defineDialog(elements.unsavedSignOutDialog, {
    closeButtons: [elements.unsavedSignOutCancelButton],
    busyWhen: () => signOutBusy,
    escape: 'busy-guard'
  });
  defineDialog(elements.signOutDialog, {
    closeButtons: [elements.signOutCloseButton,
      elements.signOutCancelButton],
    busyWhen: () => signOutBusy,
    escape: 'busy-guard'
  });
  async function doSignOut() {
    elements.signOutConfirmButton.disabled = true;
    try {
      await identityLogout();
      forgetBrowserLibraries(
        'Signed out. Libraries are forgotten in this browser; sign in with Google to get them back.');
    } finally {
      elements.signOutConfirmButton.disabled = false;
    }
  }
  elements.signOutConfirmButton.addEventListener('click', doSignOut);

  // ---- Remove one library from the Google account ----
  // The library stays online under its magic link; Google
  // stops remembering it and this browser forgets it, so
  // automatic adoption cannot immediately add it back.
  // Reopening its link while signed in adopts it again.
  const showRemoveAccountLibraryError =
    errorShower(elements.removeAccountLibraryError);
  let removeAccountLibraryCode = null;
  let removeAccountLibraryBusy = false;
  function updateRemoveAccountLibraryState() {
    elements.removeAccountLibraryConfirmButton.disabled =
      removeAccountLibraryBusy;
    elements.removeAccountLibraryCancelButton.disabled =
      removeAccountLibraryBusy;
    elements.removeAccountLibraryCloseButton.disabled =
      removeAccountLibraryBusy;
  }
  function openRemoveAccountLibraryDialog(record) {
    removeAccountLibraryCode = record.code;
    const name = record.payload.name || 'My charts';
    resetCopyButtons(elements.removeAccountLibraryDialog);
    showRemoveAccountLibraryError('');
    elements.removeAccountLibraryTitle.textContent =
      `Remove “${name}” from your Google account?`;
    const notDeleted = document.createElement('strong');
    notDeleted.textContent = 'This does not delete it from the server.';
    const sameAccess = document.createElement('strong');
    sameAccess.textContent =
      'Anyone with its link will still have the same access.';
    elements.removeAccountLibraryText.replaceChildren(
      notDeleted, ' ', sameAccess,
      ' Copy its link if you may want it again.');
    elements.removeAccountLibraryLinkInput.value = libraryLink(record.code);
    updateRemoveAccountLibraryState();
    openDialog(elements.removeAccountLibraryDialog);
    elements.removeAccountLibraryCancelButton.focus();
  }
  function startRemoveAccountLibrary() {
    if (!identityUser || removeAccountLibraryBusy) return;
    const record = manageRecord();
    if (!record) return;
    showUnsavedSignOutError('');
    const action = { type: 'remove-account', code: record.code };
    if (!openUnsavedSignOutDialog(action)) {
      openRemoveAccountLibraryDialog(record);
    }
  }
  elements.libraryRemoveAccountButton.addEventListener(
    'click', startRemoveAccountLibrary);
  defineDialog(elements.removeAccountLibraryDialog, {
    closeButtons: [elements.removeAccountLibraryCloseButton,
      elements.removeAccountLibraryCancelButton],
    busyWhen: () => removeAccountLibraryBusy,
    escape: 'busy-guard'
  });
  elements.removeAccountLibraryCopyButton.addEventListener('click', () =>
    copyLink(elements.removeAccountLibraryLinkInput,
      elements.removeAccountLibraryCopyButton));
  elements.removeAccountLibraryConfirmButton.addEventListener('click', async () => {
    if (removeAccountLibraryBusy) return;
    syncActiveRecord();
    const record = libraries.get(removeAccountLibraryCode);
    if (!record) {
      closeDialog(elements.removeAccountLibraryDialog);
      return;
    }
    const name = record.payload.name || 'My charts';
    removeAccountLibraryBusy = true;
    updateRemoveAccountLibraryState();
    showRemoveAccountLibraryError('');
    try {
      accountRemovalInFlight = (async () => {
        if (accountSyncInFlight) await accountSyncInFlight.catch(() => {});
        await forgetAccountLibrary(record.code);
      })();
      await accountRemovalInFlight;
    } catch (error) {
      console.warn('Remove library from Google account failed:', error);
      showRemoveAccountLibraryError(serverErrorMessage(error,
        'Could not remove it from your Google account. Check your connection and try again.'));
      return;
    } finally {
      accountRemovalInFlight = null;
      removeAccountLibraryBusy = false;
      updateRemoveAccountLibraryState();
    }
    finishLibraryRemoval(record, {
      reason: 'removed', clearManage: true,
      closeFirst: elements.removeAccountLibraryDialog
    });
    showToast(`Removed “${name}” from your Google account.`);
  });

  // ---- Delete account: delete means delete ----
  // Deleting the account deletes the libraries remembered
  // with it, the Google remembering, and the Identity user
  // record itself, in that order. Keeping the libraries is
  // the explicit opt-out.
  let deleteAccountLibraries = [];
  let deleteAccountShared = [];
  function renderDeleteAccountDialog() {
    const keepFiles = elements.deleteAccountLibrariesCheckbox.checked;
    const entries = deleteAccountLibraries;
    const shared = deleteAccountShared.filter((entry) => !entry.removedAt);
    const total = entries.length + shared.length;
    elements.deleteAccountKeepRow.hidden = !total;
    elements.deleteAccountConfirmButton.textContent = 'Delete account';
    elements.deleteAccountIntro.textContent = !total
      ? 'This deletes your account. This cannot be undone.'
      : keepFiles
        ? 'This deletes your account. Your files stay on the server, reachable only by their links — copy them now if you want to keep them. Shared charts stay with their owners; copy their sharing links too if you want to keep them.'
        : shared.length
          ? 'This deletes your account and all your files on the server — every chart, every link. Shared charts are not deleted; they stay with their owners, and this browser and your Google account forget their sharing links. This cannot be undone.'
          : 'This deletes your account and all your files on the server — every chart, every link. This cannot be undone.';
    // Keeping the files offers one more chance to copy the
    // links to copy before the account goes.
    const showLinks = keepFiles && total > 0;
    elements.deleteAccountLibraryList.hidden = !showLinks;
    elements.deleteAccountCopyAllButton.hidden = !showLinks || total <= 1;
    if (showLinks) {
      const known = new Map(signOutLibraries().map((entry) => [entry.code, entry]));
      elements.deleteAccountLibraryList.replaceChildren(
        ...entries.map((entry) =>
          libraryLinkRow(known.get(entry.code) || {
            code: entry.code,
            name: entry.name || 'My charts',
            link: libraryLink(entry.code),
            dirty: false
          })),
        ...shared.map((entry) => libraryLinkRow({
          code: entry.id,
          name: `${entry.title || 'Untitled chart'} (Shared with me)`,
          link: collabLink(entry),
          dirty: false
        })));
    }
  }
  async function openDeleteAccountDialog() {
    if (!identityUser) return;
    showDeleteAccountError('');
    elements.deleteAccountLibrariesCheckbox.checked = false;
    // Fresh list, so libraries remembered from another device
    // are named (and deleted, unless kept) too.
    try {
      const data = await accountRequest('GET');
      deleteAccountLibraries = (data && data.libraries) || accountLibraries;
      deleteAccountShared = (data && data.shared) || accountSharedEntries;
    } catch (error) {
      console.warn('Could not refresh remembered libraries:', error);
      deleteAccountLibraries = accountLibraries;
      deleteAccountShared = accountSharedEntries;
    }
    resetCopyButtons(elements.deleteAccountDialog);
    renderDeleteAccountDialog();
    closeDialog(elements.signOutDialog);
    openDialog(elements.deleteAccountDialog);
    elements.deleteAccountCancelButton.focus();
  }
  const backToSignOut = () => {
    closeDialog(elements.deleteAccountDialog);
    openSignOutDialog();
  };
  elements.deleteAccountButton.addEventListener('click', openDeleteAccountDialog);
  defineDialog(elements.deleteAccountDialog, {
    closeButtons: [elements.deleteAccountCloseButton,
      elements.deleteAccountCancelButton],
    dismiss: backToSignOut,
    escape: 'dismiss-prevent'
  });
  elements.deleteAccountLibrariesCheckbox.addEventListener('change',
    renderDeleteAccountDialog);
  elements.deleteAccountCopyAllButton.addEventListener('click', async () => {
    const text = [
      ...deleteAccountLibraries
        .map((entry) => `${entry.name || 'My charts'}: ${libraryLink(entry.code)}`),
      ...deleteAccountShared.filter((entry) => !entry.removedAt)
        .map((entry) => `${entry.title || 'Untitled chart'} (Shared with me): ${collabLink(entry)}`)
    ].join('\n');
    if (!await copyText(elements.deleteAccountCopyAllButton, text,
      '✓ Copied all links with names')) {
      showDeleteAccountError('Copy failed; copy each link above manually.');
    } else {
      showDeleteAccountError('');
    }
  });
  // Delete one library by code, collaboration links first:
  // their owner secrets live only in the library, so deleting
  // the library first would orphan them working forever.
  async function deleteLibraryByCode(code) {
    let payload = null;
    try {
      payload = (await fetchLibrary(code)).payload;
    } catch (error) {
      if (isGone(error)) {
        return { alreadyGone: true, failedCollabs: 0 };
      }
      throw error;
    }
    syncActiveRecord();
    const local = libraries.get(code);
    const collabById = new Map();
    for (const item of [...(payload.charts || []),
      ...((local && local.payload.charts) || [])]) {
      if (item.collab) collabById.set(item.collab.id, item.collab);
    }
    let failedCollabs = 0;
    for (const collab of collabById.values()) {
      try {
        await deleteCollabObject(collab);
      } catch (error) {
        if (!isGone(error)) failedCollabs += 1;
      }
    }
    const { id } = await libraryIdAndKey(code);
    await storeRequest('library', id, 'DELETE');
    return { alreadyGone: false, failedCollabs };
  }
  elements.deleteAccountConfirmButton.addEventListener('click', async () => {
    const keepLibraries = elements.deleteAccountLibrariesCheckbox.checked;
    elements.deleteAccountConfirmButton.disabled = true;
    elements.deleteAccountCancelButton.disabled = true;
    showDeleteAccountError('');
    try {
      let failedCollabs = 0;
      if (!keepLibraries) {
        for (const entry of deleteAccountLibraries) {
          try {
            const result = await deleteLibraryByCode(entry.code);
            failedCollabs += result.failedCollabs;
          } catch (error) {
            console.warn('Delete remembered library failed:', error);
            showDeleteAccountError(
              `Could not delete “${entry.name || 'My charts'}”, so your account was not deleted. Check your connection and try again. Libraries already deleted stay deleted.`);
            renderDeleteAccountDialog();
            return;
          }
        }
      }
      // Remembering first, the Identity user last, both in the
      // account function. A partial failure says exactly what
      // is gone and what is not, and stays here for a retry.
      try {
        await accountRequest('DELETE', { account: true });
      } catch (error) {
        console.warn('Delete account failed:', error);
        const partial = error.data && error.data.rememberingDeleted;
        showDeleteAccountError(partial
          ? `${!keepLibraries && deleteAccountLibraries.length ? 'The remembered libraries and Google remembering were deleted, but' : 'Google remembering was deleted, but'} your account itself could not be deleted, so it still exists. Try again.`
          : 'Could not delete your account. Check your connection and try again.');
        return;
      }
      await identityLogout();
      forgetBrowserLibraries(failedCollabs
        ? 'Account deleted, but a collaboration link could not be deleted and may still work.'
        : keepLibraries && (deleteAccountLibraries.length
            || deleteAccountShared.some((entry) => !entry.removedAt))
          ? 'Account deleted. Your files still work with their links.'
          : 'Account deleted.',
        { reason: keepLibraries ? 'removed' : 'deleted' });
    } finally {
      elements.deleteAccountConfirmButton.disabled = false;
      elements.deleteAccountCancelButton.disabled = false;
    }
  });

  // ---- Guest save / stay dialogs ----
  // Both offer the same preservation routes: open an existing
  // library, create one, or export a data file.
  function wirePreserveDialog(dialog, buttons) {
    const close = () => closeDialog(dialog);
    defineDialog(dialog, {
      closeButtons: [buttons.close, buttons.keep]
    });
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

  // The library form of the stay dialog: every chart with
  // unsaved changes, in this library, another library, or
  // Shared with me, from the same enumeration the sign-out
  // gate lists, so the two lists cannot disagree. A
  // session-only library also gets its warning and magic
  // link, because closing the tab loses the route back in
  // as well as the unsaved changes. The dialog also opens
  // with nothing unsaved when a library created in this tab
  // is not remembered in this browser: the route back in is
  // the only thing at stake, so that form claims no unsaved
  // changes and offers no Save.
  const showLibraryStayError = errorShower(elements.libraryStayError);
  function sessionWarningBox(entry) {
    const box = document.createElement('div');
    box.className = 'stay-session-warning';
    const warning = document.createElement('p');
    warning.textContent = "This library isn't remembered in this "
      + 'browser. Copy its magic link before closing the tab, or '
      + "you won't be able to open it again.";
    const label = document.createElement('label');
    label.textContent = `Magic link for “${entry.name}”:`;
    const row = document.createElement('div');
    row.className = 'share-link-row';
    const input = document.createElement('input');
    input.type = 'text';
    input.readOnly = true;
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.value = entry.link;
    input.setAttribute('aria-label', `Magic link for ${entry.name}`);
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'copy-button';
    copy.textContent = 'Copy';
    copy.addEventListener('click', () => copyLink(input, copy));
    row.append(input, copy);
    box.append(warning, label, row);
    return box;
  }
  // Only libraries get a warning box: a sharing link is
  // already in the user's hands by construction, while a
  // session-only library's magic link may exist nowhere else.
  function sessionOnlyEntries(entries) {
    return entries.filter((entry) =>
      entry.code !== SHARED_BROWSED && !entry.keep);
  }
  function openLibraryStayDialog() {
    const entries = signOutLibraries();
    const dirty = entries.filter((entry) => entry.dirty);
    const sessionOnly = sessionOnlyEntries(entries);
    const createdSessionOnly = sessionOnly.filter(
      (entry) => entry.created && !entry.dead);
    if (!dirty.length && !createdSessionOnly.length) return false;
    // The clean form has no intro: the warning box carries
    // the whole message, link included.
    elements.libraryStayIntro.hidden = !dirty.length;
    elements.libraryStayIntro.textContent = dirty.length
      ? 'You tried to close this tab with unsaved changes. '
        + 'Closing it will lose the unsaved changes to:'
      : '';
    elements.libraryStayList.hidden = !dirty.length;
    elements.libraryStaySaveButton.hidden = !dirty.length;
    elements.libraryStayList.replaceChildren(
      ...dirty.flatMap((entry) => entry.dirtyCharts.map((title) => {
        const item = document.createElement('li');
        const strong = document.createElement('strong');
        strong.textContent = title;
        item.append(strong, entry.code === SHARED_BROWSED
          ? ', shared with you' : ` in ${entry.name}`);
        return item;
      })));
    elements.libraryStaySessionWarnings.replaceChildren(
      ...sessionOnly.map(sessionWarningBox));
    showLibraryStayError('');
    updateSignOutState();
    openDialog(elements.libraryStayDialog);
    elements.libraryStayKeepButton.focus();
    return true;
  }
  elements.libraryStaySaveButton.addEventListener('click', async () => {
    if (signOutBusy) return;
    const failure = await signOutSaveAll();
    if (failure) {
      // Stay in the dialog, list refreshed to what is left.
      openLibraryStayDialog();
      showLibraryStayError(failure);
      return;
    }
    closeDialog(elements.libraryStayDialog);
    showToast('Changes saved.');
  });
  defineDialog(elements.libraryStayDialog, {
    closeButtons: [elements.libraryStayCloseButton,
      elements.libraryStayKeepButton],
    busyWhen: () => signOutBusy,
    escape: 'busy-guard'
  });

  // Unchecking Remember in browser in the switcher warns at
  // the moment of the choice, with the same warning box the
  // stay dialog uses, over the still-open switcher.
  function openNotRememberedDialog(entry) {
    elements.notRememberedWarning.replaceChildren(
      sessionWarningBox(entry));
    openDialog(elements.notRememberedDialog);
    elements.notRememberedDoneButton.focus();
  }
  defineDialog(elements.notRememberedDialog, {
    closeButtons: [elements.notRememberedCloseButton,
      elements.notRememberedDoneButton]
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
      clearSharedHistory();
      writeLibraryCache();
      render();
      if (library.entries.get(state.activeChartId)?.collab) {
        refreshSharedChart(state.activeChartId).catch(() => {});
      }
    } catch (error) {
      if (library !== target) return;
      if (isGone(error)) {
        target.dead = true;
        target.changedElsewhere = false;
        writeLibraryCache();
        showToast('This library link no longer works — the library may have been deleted.');
      } else {
        target.offline = true;
      }
      render();
    }
  }

  // One route for every link in the address at startup:
  // library, sharing, and snapshot links all open here. A
  // link pasted into the address bar of a tab already on
  // the app reloads genuinely with the fragment in place,
  // so startup is the only opening path.
  async function handleHashLink(hash, { storedCollab = null } = {}) {
    const link = Core.classifyLink(hash, { hashOnly: true });
    if (link.kind === Core.LINK_KIND.unknown) return false;
    if (link.kind === Core.LINK_KIND.library) {
      const code = link.code;
      window.history.replaceState(null, '', pageUrl());
      if (!code) {
        elements.startupLoading.hidden = true;
        showToast('That library link could not be read.');
        return;
      }
      let identityRestoreHandled = false;
      try {
        // A direct link to a new library stays this-tab-only
        // until remembering is settled; a library already
        // known here keeps its remembered state.
        const known = libraries.get(code);
        await openLibrary(code, { keep: known ? known.keep : false });
        if (!known && identitySession) {
          // Signed in, opening the link adopts the library
          // into the account; there is no remember choice.
          // Restore first so the notice only claims the
          // addition after account sync has actually done it.
          identityRestoreHandled = true;
          const restored = await restoreIdentitySession();
          if (restored && identityUser && accountCodes.has(code)) {
            library.keep = true;
            const record = libraries.get(code);
            if (record) record.keep = true;
            writeLibraryCache();
            render();
            showLibraryAddedNotice();
          } else if (!identitySession) {
            // The stored session was invalid and has been
            // cleared, so this is really a signed-out open:
            // ask the usual must-answer remember question,
            // with the library still session-only until Done.
            showRememberLibraryPopup();
          } else {
            // Still signed in, but the account could not be
            // reached. Keep the library in this browser so a
            // later sync can adopt it, and say plainly that
            // it has not been added yet.
            library.keep = true;
            const record = libraries.get(code);
            if (record) record.keep = true;
            writeLibraryCache();
            render();
            showToast(`Opened “${library.name},” but it could not be added to your Google account yet.`);
          }
        } else if (!known) {
          // Signed out, ask rather than toast for a choice
          // with data-loss stakes, defaulting to remember,
          // and require an answer (no Esc/backdrop
          // dismissal). Until Done, the library stays
          // session-only, so closing the tab first is the
          // safe outcome.
          showRememberLibraryPopup();
        }
      } catch (error) {
        console.warn('Open library link failed:', error);
        showToast(isGone(error)
          ? 'That library link no longer works — the library may have been deleted.'
          : serverErrorMessage(error, 'Could not open that library. Check your connection.'));
        render();
      } finally {
        elements.startupLoading.hidden = true;
      }
      if (!identityRestoreHandled) {
        await restoreIdentitySession().catch(() => false);
      }
      if (storedCollab && storedCollab.pendingShared) {
        await addPendingShared(storedCollab);
      }
      return true;
    }

    if (link.kind === Core.LINK_KIND.collab) {
      window.history.replaceState(null, '', pageUrl());
      try {
        await openCollabChart(link.id, link.key,
          { settle: false });
        // Restore sign-in first, so a signed-in open is added
        // to the account (with its notice) and a signed-out
        // open asks the remember question — never both, and
        // never the wrong one while a session is checking.
        if (identitySession) {
          await restoreIdentitySession().catch(() => false);
        }
        await settleCurrentCollabShared({ direct: true });
      } catch (error) {
        console.warn('Open collaboration link failed:', error);
        clearCollabSession();
        showToast(isGone(error)
          ? 'That sharing link no longer works — sharing may have been stopped.'
          : serverErrorMessage(error, 'That sharing link could not be read.'));
        render();
      } finally {
        elements.startupLoading.hidden = true;
      }
      return true;
    }
    if (link.kind === Core.LINK_KIND.snapshot) {
      await importChartFromShareLink(hash);
      return true;
    }
    return false;
  }

  async function initStorage() {
    const hash = window.location.hash;
    const link = Core.classifyLink(hash, { hashOnly: true });
    const isLibraryLink = link.kind === Core.LINK_KIND.library;
    const isCollabLink = link.kind === Core.LINK_KIND.collab;
    const isSnapshotLink = link.kind === Core.LINK_KIND.snapshot;
    const authMatch = /^#access_token=/.test(hash);

    // An explicit link in the address wins over a stored
    // collaboration session (a make-copy tab inherits the session
    // storage of the tab that opened it, snapshot link and all).
    // With no link, reloading a collaboration tab reopens the
    // shared chart instead of falling back to a kept library.
    const storedCollab = readCollabSession();
    // A Google return after signing in from a pending shared
    // chart keeps that chart: signing in is what gives it a
    // library and a Shared with me collection.
    const authPendingCollab = authMatch && storedCollab
      && storedCollab.pendingShared ? storedCollab : null;
    if (storedCollab && (isLibraryLink || isSnapshotLink
      || (authMatch && !authPendingCollab))) clearCollabSession();
    const restoreCollab = storedCollab && !isLibraryLink && !isCollabLink && !isSnapshotLink && !authMatch
      ? storedCollab : null;

    // The guest chart loads first so opening a library can merge it.
    const recovered = restoreCollab ? false : loadGuestSession();
    const cachedLibraries = readLibrariesCache();
    libraries = cachedLibraries.records;
    loadSharedCache();
    cacheBase = snapshotCacheBase();
    if (libraries.size && !isLibraryLink && !isCollabLink && !restoreCollab
      && !authPendingCollab) {
      // A reloaded tab reopens its own library/chart; a fresh
      // tab has no stored selection and opens the last one
      // opened anywhere (the cache pointers).
      const record = libraries.get(tabSelection.code)
        || libraries.get(cachedLibraries.activeCode)
        || [...libraries.values()][0];
      appMode = 'library';
      library = {
        code: record.code, name: record.payload.name || 'My charts',
        keep: Boolean(record.keep), baseUpdatedAt: record.baseUpdatedAt,
        modifiedAt: latestTimestamp(record.modifiedAt,
          record.payload.modifiedAt, record.baseUpdatedAt),
        entries: new Map(), dead: Boolean(record.dead),
        deadReason: record.deadReason || null, offline: false
      };
      applyLibraryPayload(record.payload, {
        keepActiveId: tabSelection.charts[record.code] || null,
        savedBaselines: record.saved || null
      });
      restoreHistory(record.history);
      browsedLibraryCode = record.code;
      browsedChartId = state.activeChartId;
      writeLibraryCache();
      syncActiveRecord();
      lastIncomingRecords.set(record.code, recordJson(libraries.get(record.code)));
    }
    if (restoreCollab || authPendingCollab) {
      const stored = restoreCollab || authPendingCollab;
      // Show the stored collaboration chart immediately; the
      // server re-check below only updates or reports it. Without
      // this the first render is the guest default.
      appMode = 'collab';
      library = null;
      collabSession = {
        id: stored.id, key: stored.key,
        baseUpdatedAt: stored.baseUpdatedAt,
        ownerChartId: findOwnerLibrary(stored.id, stored.key)?.chartId || null,
        pendingShared: Boolean(stored.pendingShared)
      };
      state = { activeChartId: stored.chart.id, charts: [stored.chart] };
      savedCharts = new Map(stored.saved
        ? [[stored.chart.id, stored.saved]] : []);
      historyStacks = rekeyHistory(stored.history, stored.chart.id);
      if (sharedEntries.has(stored.id)) {
        browsedLibraryCode = SHARED_BROWSED;
        browsedSharedId = stored.id;
      }
      resetMode();
    }
    // A link in the address has nothing truthful to show until it
    // resolves, so the neutral loading state (visible in the
    // static HTML) stays up instead of flashing the guest
    // default. A share link landing in a kept library is the
    // exception: the library on screen is its real destination.
    // Stored collaboration and kept-library states above render
    // immediately, and a plain guest visit never sees loading.
    const linkPending = Boolean(isLibraryLink || isCollabLink || authMatch
      || (isSnapshotLink && appMode !== 'library'));
    // Show Sign out immediately when a session is stored; the
    // account merge itself runs after the main startup flow.
    if (!authMatch) loadIdentitySession();
    elements.startupLoading.hidden = !linkPending;
    storageReady = true;
    pruneOwnSharedEntries();
    render();
    if (recovered && appMode === 'guest') {
      showToast('Recovered your guest chart from before the browser closed unexpectedly.');
    }
    if (authMatch) {
      try {
        await handleIdentityCallback();
        if (authPendingCollab && appMode === 'collab'
          && collabSession && collabSession.pendingShared) {
          await settleCurrentCollabShared({ direct: true });
        }
      } finally {
        elements.startupLoading.hidden = true;
      }
      processPendingTabSync();
      return;
    }

    if (isLibraryLink || isCollabLink) {
      await handleHashLink(hash, { storedCollab });
      return;
    }

    if (restoreCollab) {
      await restoreCollabSession(restoreCollab);
      if (identitySession) {
        await restoreIdentitySession().catch(() => false);
      }
      if (appMode === 'collab' && collabSession
        && (collabSession.pendingShared
          || ((libraries.size || identityUser)
            && !sharedEntries.has(collabSession.id)
            && !collabSession.ownerChartId))) {
        await settleCurrentCollabShared();
      }
      return;
    }

    if (appMode === 'library') refreshCachedLibrary().catch(() => {});
    // A snapshot destination can be an account-remembered
    // library that is not cached in this browser yet, so
    // account sync finishes before the destination is chosen.
    const identityRestored = isSnapshotLink && identitySession
      ? await restoreIdentitySession().catch(() => false)
      : false;
    try {
      await handleHashLink(hash);
    } finally {
      elements.startupLoading.hidden = true;
    }
    processPendingTabSync();
    if (!identityRestored) restoreIdentitySession().catch(() => {});
  }

  window.addEventListener('hashchange', () => {
    if (!storageReady) return; // startup reads the address
    const hash = window.location.hash;
    const link = Core.classifyLink(hash, { hashOnly: true });
    if (link.kind === Core.LINK_KIND.unknown) return;
    // A pasted link reloads genuinely with the fragment in
    // place, and startup opens it. Unsaved work gates the
    // reload with the browser's own beforeunload prompt —
    // Leave reloads and opens the link, Stay keeps this
    // page and cancels the opening (the fragment is
    // cleared when the user is back).
    hashReloadHash = hash;
    window.location.reload();
  });
  document.addEventListener('close', () => {
    window.setTimeout(processPendingTabSync, 0);
  }, true);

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

  // beforeunload cannot show custom buttons, so the stay
  // dialog waits until the page demonstrably has the user
  // back: focus or visibility returning, or the next
  // interaction. A fixed delay guesses at how long the
  // browser's own prompt stays up, and browsers disagree.
  let stayDialogPending = false;
  function showStayDialog() {
    if (!stayDialogPending) return;
    if (document.visibilityState === 'hidden'
      || !document.hasFocus()) return;
    if (document.querySelector('dialog[open]')) return;
    stayDialogPending = false;
    if (appMode === 'guest' && anyDirty()) {
      // Session-only warnings ride along: the guest routes
      // preserve this chart, and the boxes preserve the
      // routes back into everything else open in this tab.
      elements.staySessionWarnings.replaceChildren(
        ...sessionOnlyEntries(signOutLibraries())
          .map(sessionWarningBox));
      openDialog(elements.stayDialog);
      elements.stayKeepButton.focus();
    } else {
      openLibraryStayDialog();
    }
  }
  function queueStayDialog() {
    if (hashReloadHash) {
      // The page survived the reload attempt, so the user
      // chose Stay at the browser's prompt: cancel opening
      // the pasted link and clear its fragment.
      window.setTimeout(() => {
        if (!hashReloadHash) return;
        const hash = hashReloadHash;
        hashReloadHash = null;
        if (window.location.hash === hash) {
          window.history.replaceState(null, '', pageUrl());
        }
      }, 0);
    }
    if (!stayDialogPending) return;
    // Let the browser's prompt finish resolving first.
    window.setTimeout(showStayDialog, 0);
  }
  window.addEventListener('focus', queueStayDialog);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') queueStayDialog();
  });
  window.addEventListener('pointerdown', queueStayDialog, true);
  window.addEventListener('keydown', queueStayDialog, true);
  window.addEventListener('beforeunload', (event) => {
    syncActiveState();
    const entries = signOutLibraries();
    const dirtyAnywhere = entries.some((entry) => entry.dirty);
    // A clean library created in this tab and not remembered
    // in this browser prompts too, even though the browser's
    // own leave warning speaks of unsaved changes: staying
    // is the only chance to hand over the magic link. A
    // clean session-only library opened from its link does
    // not prompt, because that link is already in hand.
    const createdSessionOnly = entries.some((entry) =>
      entry.created && !entry.keep && !entry.dead);
    if (!(appMode === 'guest' && anyDirty())
      && !dirtyAnywhere && !createdSessionOnly) return;
    event.preventDefault();
    event.returnValue = '';
    // A hash-link reload already asked its question through
    // this prompt; Stay cancels the link, with no second
    // Still here? dialog on top of that choice.
    if (!hashReloadHash) stayDialogPending = true;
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
