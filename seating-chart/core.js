(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.SeatingChartCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const VIEWBOX = { width: 1200, height: 760 };

  // One home for chart geometry. Layout positions (seat and
  // stand centers, row radii) are computed from the base chair
  // size and never from the seat-size setting: seat size scales
  // only the drawn chair symbol and its label, so enlarging
  // chairs makes symbols overlap in place instead of reflowing
  // the chart (browser zoom is what scales everything).
  const BASE_CHAIR_SIZE = 44;
  const PODIUM_WIDTH = 120;
  const PODIUM_HEIGHT = 80;
  const STAND_SIZE = 23;
  const GEOMETRY = Object.freeze({
    baseChairSize: BASE_CHAIR_SIZE,
    baseChairHalf: BASE_CHAIR_SIZE / 2,
    podiumWidth: PODIUM_WIDTH,
    podiumHeight: PODIUM_HEIGHT,
    podiumHalfWidth: PODIUM_WIDTH / 2,
    podiumHalfHeight: PODIUM_HEIGHT / 2,
    // The podium center sits this far down the viewBox, leaving
    // the arc rows the space above it.
    podiumCenterY: 680,
    standSize: STAND_SIZE,
    standHalf: STAND_SIZE / 2,
    // Gap between the podium edge and the podium stand's box.
    podiumStandGap: 2.5,
    podiumStandOffset: PODIUM_HEIGHT / 2 + STAND_SIZE / 2 + 2.5,
    // Row lines run this far past the end chairs' edges.
    rowLineProtrusion: 12,
    rowLineExtension: BASE_CHAIR_SIZE / 2 + 12,
    // Rows stack at up to two chair widths per row, and never
    // closer than one chair width plus a small clearance.
    maxRowRadiusStep: BASE_CHAIR_SIZE * 2,
    minRowRadiusStep: BASE_CHAIR_SIZE + 4,
    // Adjacent arc chairs keep at least this much arc between
    // centers: one chair width plus clearance, so base-size
    // chairs never overlap along the arc.
    minArcChairSpacing: BASE_CHAIR_SIZE + 12,
    frontRadiusMin: 150,
    backRadiusMax: 532,
    straightSpan: 902,
    // Stand centers sit in front of their chairs: toward the
    // podium along the arc, or below a straight row.
    arcStandInset: 42,
    straightStandOffset: 38,
    // A stand never crosses inside this radius from the podium
    // center, however tight the front arc gets.
    minStandRadius: 80
  });

  // The drawn chair symbol at a seat-size percentage. This is
  // the only place seat size enters geometry, and it sizes the
  // symbol only; centers come from GEOMETRY alone.
  function chairSymbolSize(seatSize) {
    return GEOMETRY.baseChairSize * seatSize / 100;
  }

  // One home for chart limits, consumed by the UI, import,
  // and normalization alike so no path silently cuts what
  // another path accepted; export preserves text whole and
  // the limits bite on the way back in. The title limit is
  // the same wherever a chart title travels (chart, shared
  // entry, remembered link); a library name is a different
  // string with its own shorter limit.
  const LIMITS = Object.freeze({
    maxRows: 16,
    maxChairsPerRow: 40,
    maxLabelsPerRow: 200,
    maxLabelLength: 500,
    maxTitleLength: 500,
    maxNotesLength: 20000,
    maxLibraryNameLength: 200,
    minSeatSize: 50,
    maxSeatSize: 200,
    defaultSeatSize: 100,
    minLabelSize: 8,
    maxLabelSize: 32,
    defaultLabelSize: 15
  });

  // Seat numbering is one enumeration, not three booleans:
  // the booleans admitted dormant combinations (letters
  // checked while restart was off, restart checked while
  // numbers were off) that rendered identically to a plainer
  // mode yet resurfaced when a box was rechecked. The enum
  // keeps exactly the four states that draw differently.
  // Bgreco still stores three flags; they exist only at that
  // boundary, converted by numberingFromFlags/numberingFlags.
  // Internal snapshots written before the enum carry the old
  // boolean field names instead; resolveNumbering reads both
  // forms so old baselines, history, and sessions still load.
  const NUMBERING = Object.freeze({
    none: 'none',
    continuous: 'continuous',
    restart: 'restart',
    letters: 'letters'
  });
  function numberingFromFlags(showNumbers, restart, letters) {
    if (showNumbers === false) return NUMBERING.none;
    if (restart && letters) return NUMBERING.letters;
    if (restart) return NUMBERING.restart;
    return NUMBERING.continuous;
  }
  function resolveNumbering(chart) {
    if (chart && Object.values(NUMBERING).includes(chart.numbering)) {
      return chart.numbering;
    }
    return numberingFromFlags(
      chart && chart.showNumbers,
      Boolean(chart && chart.restartNumbers),
      Boolean(chart && chart.rowLetters));
  }
  // The bgreco flag triple for an enum value. Dormant flag
  // combinations have no enum value and export as the plain
  // mode they always rendered as.
  function numberingFlags(numbering) {
    // Key order matches the reference writer's field order,
    // so exported JSON keeps its familiar shape.
    return {
      letterRows: numbering === NUMBERING.letters,
      restartNumbering: numbering === NUMBERING.restart
        || numbering === NUMBERING.letters,
      showNumbers: numbering !== NUMBERING.none
    };
  }

  // One home for chart defaults: what a fresh chart starts
  // as, and what normalization supplies when a stored chart
  // is missing a field. A true default is opt-out (only an
  // explicit false turns it off, matching bgreco fields that
  // default on); a false default is opt-in. The template is
  // the fresh-guest chart; the empty scaffold is a new chart
  // inside a library and the repair shape for a stored chart
  // with no usable rows.
  const CHART_DEFAULTS = Object.freeze({
    templateRowCounts: Object.freeze([8, 12, 16, 20, 12]),
    templateStraightRows: 1,
    emptyRowCount: 8,
    numbering: NUMBERING.continuous,
    showStands: false,
    colorChairs: true,
    colorLabels: true,
    flip: false,
    seatSize: LIMITS.defaultSeatSize,
    podiumEnabled: false,
    podiumStand: true
  });
  function defaultedBoolean(value, fallback) {
    return fallback ? value !== false : Boolean(value);
  }

  // Link formats. Byte counts are the entropy; character
  // lengths are their base64url encodings without padding
  // (ceil(bytes * 8 / 6) characters), except the collaboration
  // ID, which the server allocates from a 62-character
  // alphabet, and the hex digests.
  const base64UrlLength = (bytes) => Math.ceil(bytes * 8 / 6);
  const LINK_FORMAT = Object.freeze({
    libraryCodeBytes: 32,
    libraryCodeLength: base64UrlLength(32),
    collabKeyBytes: 16,
    collabKeyLength: base64UrlLength(16),
    collabIdLength: 10,
    // First 16 bytes of the library code's SHA-256, as hex:
    // the server-side address of a library object.
    libraryIdHexLength: 32,
    // Full SHA-256 of the collaboration owner secret, as hex.
    ownerHashHexLength: 64,
    bgrecoIdLength: 32
  });
  const LINK_PATTERNS = Object.freeze({
    libraryCode: new RegExp(
      `^[A-Za-z0-9_-]{${LINK_FORMAT.libraryCodeLength}}$`),
    collabId: new RegExp(`^[A-Za-z0-9]{${LINK_FORMAT.collabIdLength}}$`),
    collabKey: new RegExp(
      `^[A-Za-z0-9_-]{${LINK_FORMAT.collabKeyLength}}$`)
  });
  // One link classifier for every link shape the app opens
  // or accepts pasted: library magic links, collaboration
  // links, snapshot links, bgreco chart URLs, and a bare
  // library code. The opener (hash routing, the open-library
  // dialog, the bgreco importer) switches on `kind` instead
  // of restating fragment patterns. Two strictness levels:
  // hashOnly is the address-bar form, anchored to the whole
  // fragment, so a malformed fragment is simply not a link;
  // the pasted form finds a fragment inside a full URL or
  // surrounding text and also accepts a bare library code
  // with spaces stripped, as the open dialog always has.
  // A library fragment whose code fails validation still
  // classifies as kind 'library' with code null, because the
  // opener's response differs: "that library link could not
  // be read" for a recognizable-but-broken library link,
  // silence for a fragment that was never a link at all.
  // Priority when several shapes appear in one pasted text
  // is library, collaboration, snapshot, bgreco, bare code:
  // the open-library dialog historically extracted a library
  // fragment from anywhere in the paste, and that wins.
  const LINK_KIND = Object.freeze({
    library: 'library',
    collab: 'collab',
    snapshot: 'snapshot',
    bgreco: 'bgreco',
    unknown: 'unknown'
  });
  function validLibraryCode(cleaned) {
    // 43 base64url characters decode to exactly 32 bytes;
    // charset plus length is the whole check (the final
    // character's unused low bits are ignored by decoders,
    // as they were when this validation decoded for real).
    return cleaned.length === LINK_FORMAT.libraryCodeLength
      && LINK_PATTERNS.libraryCode.test(cleaned)
      ? cleaned : null;
  }
  function classifyLink(value, { hashOnly = false } = {}) {
    const text = String(value || '');
    const collabPattern = new RegExp(
      `#c=([A-Za-z0-9]{${LINK_FORMAT.collabIdLength}})`
      + `\.([A-Za-z0-9_-]{${LINK_FORMAT.collabKeyLength}})`);
    if (hashOnly) {
      let match = text.match(/^#library=([A-Za-z0-9_-]+)$/);
      if (match) {
        return { kind: LINK_KIND.library,
          code: validLibraryCode(match[1]) };
      }
      match = text.match(new RegExp(`^${collabPattern.source}$`));
      if (match) {
        return { kind: LINK_KIND.collab, id: match[1], key: match[2] };
      }
      match = text.match(/^#chart=([A-Za-z0-9_-]+)$/);
      if (match) return { kind: LINK_KIND.snapshot, data: match[1] };
      return { kind: LINK_KIND.unknown };
    }
    let match = text.match(/#library=([A-Za-z0-9_-]+)/);
    if (match) {
      return { kind: LINK_KIND.library,
        code: validLibraryCode(match[1]) };
    }
    match = text.match(new RegExp(
      `${collabPattern.source}(?![A-Za-z0-9_-])`));
    if (match) {
      return { kind: LINK_KIND.collab, id: match[1], key: match[2] };
    }
    match = text.match(/#chart=([A-Za-z0-9_-]+)/);
    if (match) return { kind: LINK_KIND.snapshot, data: match[1] };
    const bgreco = parseBgrecoChartUrl(text.trim());
    if (bgreco) return { kind: LINK_KIND.bgreco, ...bgreco };
    // Bare library code: spaces from copying by hand are
    // stripped, as the open dialog has always done. Dashes
    // are code characters and stay.
    const cleaned = text.replace(/[^A-Za-z0-9_-]/g, '');
    const code = validLibraryCode(cleaned);
    if (code) return { kind: LINK_KIND.library, code };
    return { kind: LINK_KIND.unknown };
  }
  // The fragment half of a link, inverse of classifyLink:
  // classifyLink(formatLinkFragment(link), { hashOnly: true })
  // returns the same kind and payload for the three fragment
  // kinds. Bgreco links are foreign URLs, not fragments, and
  // have no format here.
  function formatLinkFragment(link) {
    switch (link && link.kind) {
      case LINK_KIND.library: return `#library=${link.code}`;
      case LINK_KIND.collab: return `#c=${link.id}.${link.key}`;
      case LINK_KIND.snapshot: return `#chart=${link.data}`;
      default: return null;
    }
  }

  const DEFAULT_SLOT = Object.freeze({
    hidden: false,
    color: '#000000',
    fillColor: '#ffffff',
    stand: true
  });

  function clamp(value, min, max, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, number));
  }

  function clampInteger(value, min, max, fallback) {
    return Math.round(clamp(value, min, max, fallback));
  }

  function slotKey(rowIndex, columnIndex) {
    return `${rowIndex}:${columnIndex}`;
  }

  function chairsInRow(row) {
    return clampInteger(row && row.count, 0, LIMITS.maxChairsPerRow, 0);
  }

  function getSlot(chart, rowIndex, columnIndex) {
    return {
      ...DEFAULT_SLOT,
      ...((chart.slots && chart.slots[slotKey(rowIndex, columnIndex)]) || {})
    };
  }

  function geometry(rows, straightRows, flip) {
    // Rows with no chairs take no space and do not count as straight
    // rows; geometry is computed over the rows that have chairs.
    const activeIndices = rows
      .map((row, index) => (chairsInRow(row) > 0 ? index : -1))
      .filter((index) => index >= 0);
    const rowCount = Math.max(1, activeIndices.length);
    const straightCount = clampInteger(straightRows, 0, rowCount, 0);
    const activePosition = new Map(activeIndices.map((index, position) => [index, position]));

    // Anchor from the front: the front row sits near the podium and
    // rows stack backward at up to GEOMETRY.maxRowRadiusStep per
    // row, compressing only when the back row would pass
    // GEOMETRY.backRadiusMax. The front radius grows when an arc
    // row has enough chairs that a smaller radius would crowd
    // them below GEOMETRY.minArcChairSpacing of arc per chair.
    const maxRadiusStep = GEOMETRY.maxRowRadiusStep;
    let frontRadius = GEOMETRY.frontRadiusMin;
    activeIndices.forEach((rowIndex, position) => {
      if (position >= rowCount - straightCount) return;
      const count = chairsInRow(rows[rowIndex]);
      const needed = (GEOMETRY.minArcChairSpacing
        * Math.max(0, count - 1)) / Math.PI - position * maxRadiusStep;
      frontRadius = Math.max(frontRadius, needed);
    });
    const radiusStep = rowCount === 1
      ? 0
      : Math.min(maxRadiusStep, Math.max(GEOMETRY.minRowRadiusStep,
        (GEOMETRY.backRadiusMax - frontRadius) / (rowCount - 1)));
    // Straight rows always span the same fixed endpoints, regardless of
    // chair counts in straight or curved rows. A row with fewer chairs
    // gets wider spacing; a row with more chairs gets tighter spacing.
    // (A single-chair straight row is centered; it has no endpoints.)
    const straightSpan = GEOMETRY.straightSpan;
    const podium = { x: VIEWBOX.width / 2, y: GEOMETRY.podiumCenterY };

    const result = rows.map((row, rowIndex) => {
      const count = chairsInRow(row);
      const position = activePosition.get(rowIndex);
      const straight = position !== undefined && position >= rowCount - straightCount;
      const radius = frontRadius + (position || 0) * radiusStep;
      const seats = [];

      for (let columnIndex = 0; columnIndex < count; columnIndex += 1) {
        let x;
        let y;
        let rotation = 0;
        let standX;
        let standY;
        let theta = 0;

        if (straight) {
          const rowSpacing = count > 1 ? straightSpan / (count - 1) : 0;
          x = VIEWBOX.width / 2 + (columnIndex - (count - 1) / 2) * rowSpacing;
          y = podium.y - radius;
          standX = x;
          standY = y + GEOMETRY.straightStandOffset;
        } else {
          // Arc rows are full semicircles centered on the podium, so the
          // ends of every arc align on the podium's horizontal diameter.
          const totalAngle = count <= 1 ? 0 : Math.PI;
          theta = count <= 1
            ? 0
            : -totalAngle / 2 + (totalAngle * columnIndex) / (count - 1);
          x = podium.x + radius * Math.sin(theta);
          y = podium.y - radius * Math.cos(theta);
          rotation = theta * 180 / Math.PI;

          const inwardRadius = Math.max(GEOMETRY.minStandRadius,
            radius - GEOMETRY.arcStandInset);
          standX = podium.x + inwardRadius * Math.sin(theta);
          standY = podium.y - inwardRadius * Math.cos(theta);
        }

        if (flip) {
          x = VIEWBOX.width - x;
          y = VIEWBOX.height - y;
          standX = VIEWBOX.width - standX;
          standY = VIEWBOX.height - standY;
          // A 180-degree rotation preserves a seat's tangent angle modulo
          // 180 degrees. Negating it would mirror each chair/label instead
          // of rotating the chart, producing the wrong tilt on each side.
        }

        seats.push({
          rowIndex,
          columnIndex,
          key: slotKey(rowIndex, columnIndex),
          x: Number(x.toFixed(2)),
          y: Number(y.toFixed(2)),
          rotation: Number(rotation.toFixed(2)),
          standX: Number(standX.toFixed(2)),
          standY: Number(standY.toFixed(2)),
          theta: Number(theta.toFixed(5))
        });
      }

      return { rowIndex, straight, radius, seats };
    });

    return {
      podium: flip
        ? { x: VIEWBOX.width - podium.x, y: VIEWBOX.height - podium.y }
        : podium,
      rows: result
    };
  }

  function parseLabels(text) {
    const source = String(text ?? '');
    if (source === '') return [];
    const labels = source.split(/\r\n|\r|\n/);
    // A final newline terminates the last label; it does not add another
    // blank label. labelsToText adds an extra newline when the final label
    // itself is intentionally blank, so that case round-trips.
    if (/(?:\r\n|\r|\n)$/.test(source)) labels.pop();
    return labels;
  }

  function labelsToText(labels) {
    if (!Array.isArray(labels) || labels.length === 0) return '';
    const text = labels.join('\n');
    return labels[labels.length - 1] === '' ? `${text}\n` : text;
  }

  function assignLabelsAndNumbers(chart) {
    const assignments = new Map();
    const visibleColumnsByRow = [];

    // Labels always zip onto visible chairs in the row's stored
    // left-to-right order. Flipping the chart moves those labeled chairs.
    chart.rows.forEach((row, rowIndex) => {
      const labels = Array.isArray(row.labels) ? row.labels : [];
      const visibleColumns = [];
      let visibleIndex = 0;

      for (let columnIndex = 0; columnIndex < chairsInRow(row); columnIndex += 1) {
        const key = slotKey(rowIndex, columnIndex);
        const slot = getSlot(chart, rowIndex, columnIndex);
        if (slot.hidden) {
          assignments.set(key, { hidden: true, label: '', number: '' });
          continue;
        }

        visibleColumns.push(columnIndex);
        assignments.set(key, {
          hidden: false,
          label: labels.length ? String(labels[visibleIndex] ?? '') : '',
          number: ''
        });
        visibleIndex += 1;
      }

      visibleColumnsByRow.push(visibleColumns);
    });

    const numbering = resolveNumbering(chart);
    if (numbering === NUMBERING.none) return assignments;

    // Generated numbers are view-relative: they should read left-to-right
    // in whichever orientation is currently displayed. In flipped mode the
    // visual left-to-right order is the reverse of the stored column order.
    let continuousNumber = 1;
    chart.rows.forEach((row, rowIndex) => {
      const labels = Array.isArray(row.labels) ? row.labels : [];
      if (labels.length) return;

      const visibleColumns = visibleColumnsByRow[rowIndex];
      const numberingOrder = chart.flip ? [...visibleColumns].reverse() : visibleColumns;
      let rowNumber = 1;

      numberingOrder.forEach((columnIndex) => {
        const assignment = assignments.get(slotKey(rowIndex, columnIndex));
        if (!assignment) return;
        if (numbering === NUMBERING.restart
          || numbering === NUMBERING.letters) {
          assignment.number = numbering === NUMBERING.letters
            ? `${String.fromCharCode(65 + rowIndex)}${rowNumber}`
            : String(rowNumber);
          rowNumber += 1;
        } else {
          assignment.number = String(continuousNumber);
          continuousNumber += 1;
        }
      });
    });

    return assignments;
  }

  function visibleChairCount(chart) {
    let total = 0;
    chart.rows.forEach((row, rowIndex) => {
      for (let columnIndex = 0; columnIndex < chairsInRow(row); columnIndex += 1) {
        if (!getSlot(chart, rowIndex, columnIndex).hidden) total += 1;
      }
    });
    return total;
  }

  function standTargets(chart, layout) {
    const targets = [];
    const sharedStands = chart.sharedStands && typeof chart.sharedStands === 'object'
      ? chart.sharedStands
      : {};

    layout.rows.forEach(({ seats, straight }) => {
      seats.forEach((seat, index) => {
        // Stands are independent of chair visibility: a hidden chair can
        // still carry an individual or shared stand.
        const slot = getSlot(chart, seat.rowIndex, seat.columnIndex);

        targets.push({
          kind: 'individual',
          key: slotKey(seat.rowIndex, seat.columnIndex),
          seats: [{ rowIndex: seat.rowIndex, columnIndex: seat.columnIndex }],
          x: seat.standX,
          y: seat.standY,
          rotation: seat.rotation,
          enabled: Boolean(slot.stand),
          label: `Individual music stand in front of row ${seat.rowIndex + 1}, chair ${seat.columnIndex + 1}`
        });

        const nextSeat = seats[index + 1];
        if (!nextSeat) return;

        const key = slotKey(seat.rowIndex, seat.columnIndex);
        let x = (seat.standX + nextSeat.standX) / 2;
        let y = (seat.standY + nextSeat.standY) / 2;

        if (!straight) {
          // Put the shared target on the same arc as the individual stand
          // targets. The chord midpoint would sit slightly inside that arc.
          const midpointDistance = Math.hypot(x - layout.podium.x, y - layout.podium.y) || 1;
          const targetDistance = (
            Math.hypot(seat.standX - layout.podium.x, seat.standY - layout.podium.y)
            + Math.hypot(nextSeat.standX - layout.podium.x, nextSeat.standY - layout.podium.y)
          ) / 2;
          x = layout.podium.x + (x - layout.podium.x) / midpointDistance * targetDistance;
          y = layout.podium.y + (y - layout.podium.y) / midpointDistance * targetDistance;
        }

        targets.push({
          kind: 'shared',
          key,
          seats: [
            { rowIndex: seat.rowIndex, columnIndex: seat.columnIndex },
            { rowIndex: nextSeat.rowIndex, columnIndex: nextSeat.columnIndex }
          ],
          x: Number(x.toFixed(2)),
          y: Number(y.toFixed(2)),
          rotation: Number(((seat.rotation + nextSeat.rotation) / 2).toFixed(2)),
          enabled: sharedStands[key] === true,
          label: `Shared stand-partner stand between row ${seat.rowIndex + 1}, chairs ${seat.columnIndex + 1} and ${nextSeat.columnIndex + 1}`
        });
      });
    });

    return targets;
  }


  function normalizeNewlines(value) {
    return String(value || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  }
  // bgreco scales seat/label size down past seven rows.
  function rowScale(rowCount) {
    return Math.min(1, 7 / Math.max(1, rowCount));
  }
  // Bgreco label sizes are factors of a base that depends on
  // letter rows: 14 with them, 16 without. The caller passes
  // its own letter-rows predicate (see parseBgrecoText for why
  // import passes the raw flag rather than the resolved mode).
  function bgrecoLabelBaseSize(letterRows) {
    return letterRows ? 14 : 16;
  }

  function normalizeHexColor(value, fallback) {
    const color = String(value || '').trim().toLowerCase();
    if (/^#[0-9a-f]{6}$/.test(color)) return color;
    if (/^#[0-9a-f]{3}$/.test(color)) {
      return `#${color[1]}${color[1]}${color[2]}${color[2]}${color[3]}${color[3]}`;
    }
    return fallback;
  }

  function parseBgrecoChartUrl(value) {
    try {
      const url = new URL(String(value || '').trim());
      if (url.protocol !== 'https:') return null;
      if (!['bgreco.net', 'www.bgreco.net'].includes(url.hostname.toLowerCase())) return null;
      const match = url.pathname.match(new RegExp(
        `^/band/([0-9a-f]{${LINK_FORMAT.bgrecoIdLength}})/?$`, 'i'));
      if (!match) return null;
      return {
        id: match[1].toLowerCase(),
        url: `https://www.bgreco.net/band/${match[1].toLowerCase()}`
      };
    } catch (error) {
      return null;
    }
  }

  function decodeJavaScriptStringLiteral(literal) {
    if (literal.startsWith('"')) {
      try { return JSON.parse(literal); } catch (error) { return null; }
    }
    if (!literal.startsWith("'")) return null;
    return literal.slice(1, -1).replace(/\\(u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.)/g, (match, escape) => {
      if (escape.startsWith('u')) return String.fromCharCode(parseInt(escape.slice(1), 16));
      if (escape.startsWith('x')) return String.fromCharCode(parseInt(escape.slice(1), 16));
      return { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', 0: '\0' }[escape] ?? escape;
    });
  }

  function extractBgrecoUrlCode(html) {
    const source = String(html || '');
    const match = source.match(/(?:window\.)?\burlcode\s*=\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/);
    if (!match) return null;
    return decodeJavaScriptStringLiteral(match[1]);
  }


  const BGRECO_BEGIN_MARKER = '-- BEGIN CHART DATA --';
  const BGRECO_END_MARKER = '-- END CHART DATA --';
  const BGRECO_DATA_VERSION = 6;

  function parseBgrecoText(text) {
    const source = normalizeNewlines(text ?? '').trim();
    let jsonText = source;
    const begin = source.indexOf(BGRECO_BEGIN_MARKER);
    const end = source.indexOf(BGRECO_END_MARKER);
    if (begin !== -1 && end !== -1 && end > begin) {
      jsonText = source.slice(begin + BGRECO_BEGIN_MARKER.length, end).trim();
    }

    let data;
    try {
      data = JSON.parse(jsonText);
    } catch (error) {
      return null;
    }
    if (!data || typeof data !== 'object' || !Array.isArray(data.rows)) return null;
    if (!('chairs' in data) && !('labels' in data) && !('straightRows' in data)) return null;

    const rowCounts = data.rows.slice(0, LIMITS.maxRows)
      .map((count) => clampInteger(count, 0, LIMITS.maxChairsPerRow, 0));
    if (!rowCounts.length) return null;
    const numbering = numberingFromFlags(data.showNumbers,
      Boolean(data.restartNumbering), Boolean(data.letterRows));
    const labelsByRow = Array.isArray(data.labels) ? data.labels : [];
    const fontSizes = Array.isArray(data.customRowFontSizes) ? data.customRowFontSizes : [];
    // Bgreco keys the label-size base on the raw letterRows
    // flag, even when restartNumbering is off and the flag
    // is dormant for numbering; keep that boundary quirk so
    // imported label sizes do not shift.
    const baseFontSize = bgrecoLabelBaseSize(data.letterRows);
    const rows = rowCounts.map((count, rowIndex) => {
      const rawLabels = labelsByRow[rowIndex];
      let labels = [];
      if (Array.isArray(rawLabels)) {
        labels = rawLabels.slice(0, LIMITS.maxLabelsPerRow)
          .map((label) => String(label ?? '')
            .replace(/\\n/g, '%')
            .replace(/<br\s*\/?>/gi, '%')
            .replace(/\r\n|\r|\n/g, '%')
            .slice(0, LIMITS.maxLabelLength));
        // In bgreco, an empty label array still suppresses seat numbers.
        // A single blank label has that effect in this app's model.
        if (labels.length === 0) labels = [''];
      }
      const factor = Number(fontSizes[rowIndex]);
      return {
        count,
        labels,
        labelSize: Number.isFinite(factor) && factor > 0
          ? Number(clamp(baseFontSize * factor * rowScale(rowCounts.length),
            LIMITS.minLabelSize, LIMITS.maxLabelSize,
            LIMITS.defaultLabelSize).toFixed(2))
          : LIMITS.defaultLabelSize
      };
    });

    const slots = {};
    const sharedStands = {};
    const chairsByRow = Array.isArray(data.chairs) ? data.chairs : [];
    const standsByRow = Array.isArray(data.stands) ? data.stands : [];
    const colorChairs = defaultedBoolean(data.colorChairs,
      CHART_DEFAULTS.colorChairs);
    const colorLabels = defaultedBoolean(data.colorLabels,
      CHART_DEFAULTS.colorLabels);

    rows.forEach((row, rowIndex) => {
      const chairs = Array.isArray(chairsByRow[rowIndex]) ? chairsByRow[rowIndex] : [];
      const stands = Array.isArray(standsByRow[rowIndex]) ? standsByRow[rowIndex] : [];
      for (let columnIndex = 0; columnIndex < row.count; columnIndex += 1) {
        const chair = chairs[columnIndex] && typeof chairs[columnIndex] === 'object'
          ? chairs[columnIndex]
          : {};
        const chairColor = normalizeHexColor(chair.color, DEFAULT_SLOT.color);
        const individualStand = stands[columnIndex * 2];
        slots[slotKey(rowIndex, columnIndex)] = {
          hidden: chair.enabled === false,
          color: chairColor,
          fillColor: normalizeHexColor(chair.fillColor, DEFAULT_SLOT.fillColor),
          stand: !individualStand || individualStand.enabled !== false
        };
        const sharedStand = stands[columnIndex * 2 + 1];
        if (columnIndex < row.count - 1 && sharedStand && sharedStand.enabled === true) {
          sharedStands[slotKey(rowIndex, columnIndex)] = true;
        }
      }
    });

    const title = String(data.title || 'Imported bgreco chart')
      .slice(0, LIMITS.maxTitleLength);
    return {
      title,
      notes: normalizeNewlines(data.notes).slice(0, LIMITS.maxNotesLength),
      rows,
      straightRows: clampInteger(data.straightRows, 0, rows.length, 0),
      numbering,
      showStands: defaultedBoolean(data.showStands,
        CHART_DEFAULTS.showStands),
      colorChairs,
      colorLabels,
      sharedStands,
      flip: defaultedBoolean(data.flip, CHART_DEFAULTS.flip),
      // bgreco labels remain horizontal while chair squares follow the arc.
      seatSize: clampInteger(
        Number(data.customScale || 1) * rowScale(rowCounts.length) * 100,
        LIMITS.minSeatSize, LIMITS.maxSeatSize, CHART_DEFAULTS.seatSize),
      podiumEnabled: defaultedBoolean(data.showPodium,
        CHART_DEFAULTS.podiumEnabled),
      podiumStand: defaultedBoolean(data.showPodiumStand,
        CHART_DEFAULTS.podiumStand),
      slots
    };
  }

  function chartToBgrecoData(chart) {
    const rows = chart.rows.slice(0, LIMITS.maxRows);
    const numbering = resolveNumbering(chart);
    let hasChairData = false;
    const chairs = rows.map((row, rowIndex) => {
      const count = chairsInRow(row);
      return Array.from({ length: count }, (_, columnIndex) => {
        const slot = getSlot(chart, rowIndex, columnIndex);
        const chairColor = normalizeHexColor(slot.color, DEFAULT_SLOT.color);
        const fill = normalizeHexColor(slot.fillColor, DEFAULT_SLOT.fillColor);
        const color = chairColor !== DEFAULT_SLOT.color ? chairColor : false;
        if (slot.hidden || color || fill !== DEFAULT_SLOT.fillColor) hasChairData = true;
        return {
          enabled: !slot.hidden,
          color,
          fillColor: fill === DEFAULT_SLOT.fillColor ? false : fill
        };
      });
    });

    // All-default stand choices serialize as an empty array; the
    // reference app accepts that and defaults individual stands on.
    let hasStandData = false;
    const stands = rows.map((row, rowIndex) => {
      const count = chairsInRow(row);
      if (count === 0) return [];
      return Array.from({ length: count * 2 - 1 }, (_, standIndex) => {
        const columnIndex = Math.floor(standIndex / 2);
        const enabled = standIndex % 2 === 0
          ? getSlot(chart, rowIndex, columnIndex).stand !== false
          : Boolean(chart.sharedStands && chart.sharedStands[slotKey(rowIndex, columnIndex)]);
        if (enabled !== (standIndex % 2 === 0)) hasStandData = true;
        return { enabled };
      });
    });

    return {
      version: BGRECO_DATA_VERSION,
      colorChairs: defaultedBoolean(chart.colorChairs,
        CHART_DEFAULTS.colorChairs),
      colorLabels: defaultedBoolean(chart.colorLabels,
        CHART_DEFAULTS.colorLabels),
      customScale: clamp(
        Number(chart.seatSize || LIMITS.defaultSeatSize)
          / (100 * rowScale(rows.length)),
        LIMITS.minSeatSize / 100, LIMITS.maxSeatSize / 100, 1),
      flip: defaultedBoolean(chart.flip, CHART_DEFAULTS.flip),
      ...numberingFlags(numbering),
      showStands: defaultedBoolean(chart.showStands,
        CHART_DEFAULTS.showStands),
      straightRows: clampInteger(chart.straightRows, 0, rows.length, 0),
      // Export does not truncate title, notes, or labels:
      // the limits bite on import and normalization, and
      // the UI stops typing at them, so an in-app chart is
      // never over a limit and a foreign over-long chart
      // exports whole rather than losing text silently.
      title: String(chart.title || ''),
      notes: normalizeNewlines(chart.notes),
      showPodium: defaultedBoolean(chart.podiumEnabled,
        CHART_DEFAULTS.podiumEnabled),
      showPodiumStand: defaultedBoolean(chart.podiumStand,
        CHART_DEFAULTS.podiumStand),
      chairs: hasChairData ? chairs : [],
      rows: rows.map((row) => chairsInRow(row)),
      stands: hasStandData ? stands : [],
      labels: rows.map((row) => (
        Array.isArray(row.labels) && row.labels.length
          ? row.labels.map((label) => String(label))
          : null
      )),
      customRowFontSizes: rows.map((row) => (
        Array.isArray(row.labels) && row.labels.length
          ? Number((clamp(Number(row.labelSize) || LIMITS.defaultLabelSize,
              LIMITS.minLabelSize, LIMITS.maxLabelSize,
              LIMITS.defaultLabelSize)
            / (bgrecoLabelBaseSize(numbering === NUMBERING.letters)
              * rowScale(rows.length))).toFixed(4))
          : null
      ))
    };
  }

  function chartToBgrecoText(chart) {
    return [
      'To load this chart, visit https://isaacweiss.netlify.app/seating-chart/ and click the "Load data file…" button at the top of the page.',
      '',
      '-- Do not modify below this line --',
      BGRECO_BEGIN_MARKER,
      JSON.stringify(chartToBgrecoData(chart)),
      BGRECO_END_MARKER,
      ''
    ].join('\n');
  }

  return {
    VIEWBOX,
    GEOMETRY,
    LIMITS,
    NUMBERING,
    CHART_DEFAULTS,
    numberingFromFlags,
    resolveNumbering,
    defaultedBoolean,
    LINK_FORMAT,
    LINK_PATTERNS,
    LINK_KIND,
    classifyLink,
    formatLinkFragment,
    chairSymbolSize,
    DEFAULT_SLOT,
    clamp,
    clampInteger,
    slotKey,
    getSlot,
    geometry,
    parseLabels,
    labelsToText,
    assignLabelsAndNumbers,
    visibleChairCount,
    standTargets,
    parseBgrecoChartUrl,
    extractBgrecoUrlCode,
    parseBgrecoText,
    chartToBgrecoData,
    chartToBgrecoText
  };
});
