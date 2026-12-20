(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.SeatingChartCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const VIEWBOX = { width: 1200, height: 760 };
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
    return clampInteger(row && row.count, 0, 40, 0);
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
    // rows stack backward at up to 88 per row, compressing only when
    // the back row would pass radius 532. The front radius grows
    // when an arc row has enough chairs that a smaller radius would
    // crowd them: adjacent arc chairs keep at least 56 units of arc
    // between centers (44-unit chairs, so no overlap).
    const backRadius = 532;
    const maxRadiusStep = 88;
    let frontRadius = 150;
    activeIndices.forEach((rowIndex, position) => {
      if (position >= rowCount - straightCount) return;
      const count = chairsInRow(rows[rowIndex]);
      const needed = (56 * Math.max(0, count - 1)) / Math.PI - position * maxRadiusStep;
      frontRadius = Math.max(frontRadius, needed);
    });
    const radiusStep = rowCount === 1
      ? 0
      : Math.min(maxRadiusStep, Math.max(48, (backRadius - frontRadius) / (rowCount - 1)));
    // Straight rows always span the same fixed endpoints, regardless of
    // chair counts in straight or curved rows. A row with fewer chairs
    // gets wider spacing; a row with more chairs gets tighter spacing.
    // (A single-chair straight row is centered; it has no endpoints.)
    const straightSpan = 902;
    const podium = { x: VIEWBOX.width / 2, y: 680 };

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
          standY = y + 38;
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

          const inwardRadius = Math.max(80, radius - 42);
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
          straight,
          theta: Number(theta.toFixed(5))
        });
      }

      return { rowIndex, straight, radius, seats };
    });

    return {
      viewBox: VIEWBOX,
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
          assignments.set(key, { hidden: true, label: '', number: '', visibleIndex: -1 });
          continue;
        }

        visibleColumns.push(columnIndex);
        assignments.set(key, {
          hidden: false,
          label: labels.length ? String(labels[visibleIndex] ?? '') : '',
          number: '',
          visibleIndex
        });
        visibleIndex += 1;
      }

      visibleColumnsByRow.push(visibleColumns);
    });

    if (!chart.showNumbers) return assignments;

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
        if (chart.restartNumbers) {
          assignment.number = chart.rowLetters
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

    layout.rows.forEach(({ seats }) => {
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
          shared: false,
          label: `Individual music stand in front of row ${seat.rowIndex + 1}, chair ${seat.columnIndex + 1}`
        });

        const nextSeat = seats[index + 1];
        if (!nextSeat) return;

        const key = slotKey(seat.rowIndex, seat.columnIndex);
        let x = (seat.standX + nextSeat.standX) / 2;
        let y = (seat.standY + nextSeat.standY) / 2;

        if (!seat.straight) {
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
          shared: true,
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
      const match = url.pathname.match(/^\/band\/([0-9a-f]{32})\/?$/i);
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


  function parseBgrecoText(text) {
    const source = normalizeNewlines(text ?? '').trim();
    const beginMarker = '-- BEGIN CHART DATA --';
    const endMarker = '-- END CHART DATA --';
    let jsonText = source;
    const begin = source.indexOf(beginMarker);
    const end = source.indexOf(endMarker);
    if (begin !== -1 && end !== -1 && end > begin) {
      jsonText = source.slice(begin + beginMarker.length, end).trim();
    }

    let data;
    try {
      data = JSON.parse(jsonText);
    } catch (error) {
      return null;
    }
    if (!data || typeof data !== 'object' || !Array.isArray(data.rows)) return null;
    if (!('chairs' in data) && !('labels' in data) && !('straightRows' in data)) return null;

    const rowCounts = data.rows.slice(0, 16).map((count) => clampInteger(count, 0, 40, 0));
    if (!rowCounts.length) return null;
    const labelsByRow = Array.isArray(data.labels) ? data.labels : [];
    const fontSizes = Array.isArray(data.customRowFontSizes) ? data.customRowFontSizes : [];
    const rows = rowCounts.map((count, rowIndex) => {
      const rawLabels = labelsByRow[rowIndex];
      let labels = [];
      if (Array.isArray(rawLabels)) {
        labels = rawLabels.slice(0, 200).map((label) => String(label ?? '')
          .replace(/\\n/g, '%')
          .replace(/<br\s*\/?>/gi, '%')
          .replace(/\r\n|\r|\n/g, '%')
          .slice(0, 500));
        // In bgreco, an empty label array still suppresses seat numbers.
        // A single blank label has that effect in this app's model.
        if (labels.length === 0) labels = [''];
      }
      const factor = Number(fontSizes[rowIndex]);
      const baseFontSize = data.letterRows ? 14 : 16;
      return {
        count,
        labels,
        labelSize: Number.isFinite(factor) && factor > 0
          ? Number(clamp(baseFontSize * factor * rowScale(rowCounts.length), 8, 32, 15).toFixed(2))
          : 15
      };
    });

    const slots = {};
    const sharedStands = {};
    const chairsByRow = Array.isArray(data.chairs) ? data.chairs : [];
    const standsByRow = Array.isArray(data.stands) ? data.stands : [];
    const colorChairs = data.colorChairs !== false;
    const colorLabels = data.colorLabels !== false;

    rows.forEach((row, rowIndex) => {
      const chairs = Array.isArray(chairsByRow[rowIndex]) ? chairsByRow[rowIndex] : [];
      const stands = Array.isArray(standsByRow[rowIndex]) ? standsByRow[rowIndex] : [];
      for (let columnIndex = 0; columnIndex < row.count; columnIndex += 1) {
        const chair = chairs[columnIndex] && typeof chairs[columnIndex] === 'object'
          ? chairs[columnIndex]
          : {};
        const chairColor = normalizeHexColor(chair.color, '#000000');
        const individualStand = stands[columnIndex * 2];
        slots[slotKey(rowIndex, columnIndex)] = {
          hidden: chair.enabled === false,
          color: chairColor,
          fillColor: normalizeHexColor(chair.fillColor, '#ffffff'),
          stand: !individualStand || individualStand.enabled !== false
        };
        const sharedStand = stands[columnIndex * 2 + 1];
        if (columnIndex < row.count - 1 && sharedStand && sharedStand.enabled === true) {
          sharedStands[slotKey(rowIndex, columnIndex)] = true;
        }
      }
    });

    const title = String(data.title || 'Imported bgreco chart').slice(0, 500);
    return {
      title,
      notes: normalizeNewlines(data.notes).slice(0, 20000),
      rows,
      straightRows: clampInteger(data.straightRows, 0, rows.length, 0),
      showNumbers: data.showNumbers !== false,
      restartNumbers: Boolean(data.restartNumbering),
      rowLetters: Boolean(data.letterRows),
      showStands: Boolean(data.showStands),
      colorChairs,
      colorLabels,
      sharedStands,
      flip: Boolean(data.flip),
      // bgreco labels remain horizontal while chair squares follow the arc.
      seatSize: clampInteger(Number(data.customScale || 1) * rowScale(rowCounts.length) * 100, 50, 200, 100),
      podiumEnabled: Boolean(data.showPodium),
      podiumStand: data.showPodiumStand !== false,
      slots
    };
  }

  function chartToBgrecoData(chart) {
    const rows = chart.rows.slice(0, 16);
    let hasChairData = false;
    const chairs = rows.map((row, rowIndex) => {
      const count = chairsInRow(row);
      return Array.from({ length: count }, (_, columnIndex) => {
        const slot = getSlot(chart, rowIndex, columnIndex);
        const chairColor = normalizeHexColor(slot.color, '#000000');
        const fill = normalizeHexColor(slot.fillColor, '#ffffff');
        const color = chairColor !== '#000000' ? chairColor : false;
        if (slot.hidden || color || fill !== '#ffffff') hasChairData = true;
        return {
          enabled: !slot.hidden,
          color,
          fillColor: fill === '#ffffff' ? false : fill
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
      version: 6,
      colorChairs: chart.colorChairs !== false,
      colorLabels: chart.colorLabels !== false,
      customScale: clamp(Number(chart.seatSize || 100) / (100 * rowScale(rows.length)), 0.5, 2, 1),
      flip: Boolean(chart.flip),
      letterRows: Boolean(chart.rowLetters),
      restartNumbering: Boolean(chart.restartNumbers),
      showNumbers: chart.showNumbers !== false,
      showStands: Boolean(chart.showStands),
      straightRows: clampInteger(chart.straightRows, 0, rows.length, 0),
      title: String(chart.title || ''),
      notes: normalizeNewlines(chart.notes),
      showPodium: Boolean(chart.podiumEnabled),
      showPodiumStand: chart.podiumStand !== false,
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
          ? Number((clamp(Number(row.labelSize) || 15, 8, 32, 15) / ((chart.rowLetters ? 14 : 16) * rowScale(rows.length))).toFixed(4))
          : null
      ))
    };
  }

  function chartToBgrecoText(chart) {
    return [
      'To load this chart, visit https://isaacweiss.netlify.app/seating-chart/ and click the "Load data file…" button at the top of the page.',
      '',
      '-- Do not modify below this line --',
      '-- BEGIN CHART DATA --',
      JSON.stringify(chartToBgrecoData(chart)),
      '-- END CHART DATA --',
      ''
    ].join('\n');
  }

  // PDF text is drawn left-to-right with no bidi engine, so
  // RTL text must be converted from logical to visual order
  // before drawing (simplified UAX #9: one paragraph level,
  // strong L/R, European/Arabic numbers, neutrals; no explicit
  // embeddings). Arabic letters also need contextual shaping,
  // done here with presentation forms. The result displays
  // correctly but text extraction returns visual order.
  const ARABIC_FORMS = {
    0x621:[0xfe80,0,0,0],0x622:[0xfe81,0xfe82,0,0],0x623:[0xfe83,0xfe84,0,0],
    0x624:[0xfe85,0xfe86,0,0],0x625:[0xfe87,0xfe88,0,0],0x626:[0xfe89,0xfe8a,0xfe8b,0xfe8c],
    0x627:[0xfe8d,0xfe8e,0,0],0x628:[0xfe8f,0xfe90,0xfe91,0xfe92],0x629:[0xfe93,0xfe94,0,0],
    0x62a:[0xfe95,0xfe96,0xfe97,0xfe98],0x62b:[0xfe99,0xfe9a,0xfe9b,0xfe9c],
    0x62c:[0xfe9d,0xfe9e,0xfe9f,0xfea0],0x62d:[0xfea1,0xfea2,0xfea3,0xfea4],
    0x62e:[0xfea5,0xfea6,0xfea7,0xfea8],0x62f:[0xfea9,0xfeaa,0,0],0x630:[0xfeab,0xfeac,0,0],
    0x631:[0xfead,0xfeae,0,0],0x632:[0xfeaf,0xfeb0,0,0],0x633:[0xfeb1,0xfeb2,0xfeb3,0xfeb4],
    0x634:[0xfeb5,0xfeb6,0xfeb7,0xfeb8],0x635:[0xfeb9,0xfeba,0xfebb,0xfebc],
    0x636:[0xfebd,0xfebe,0xfebf,0xfec0],0x637:[0xfec1,0xfec2,0xfec3,0xfec4],
    0x638:[0xfec5,0xfec6,0xfec7,0xfec8],0x639:[0xfec9,0xfeca,0xfecb,0xfecc],
    0x63a:[0xfecd,0xfece,0xfecf,0xfed0],0x641:[0xfed1,0xfed2,0xfed3,0xfed4],
    0x642:[0xfed5,0xfed6,0xfed7,0xfed8],0x643:[0xfed9,0xfeda,0xfedb,0xfedc],
    0x644:[0xfedd,0xfede,0xfedf,0xfee0],0x645:[0xfee1,0xfee2,0xfee3,0xfee4],
    0x646:[0xfee5,0xfee6,0xfee7,0xfee8],0x647:[0xfee9,0xfeea,0xfeeb,0xfeec],
    0x648:[0xfeed,0xfeee,0,0],0x649:[0xfeef,0xfef0,0xfbe8,0xfbe9],0x64a:[0xfef1,0xfef2,0xfef3,0xfef4]
  };
  const LAM_ALEF = { 0x622: 0xfef5, 0x623: 0xfef7, 0x625: 0xfef9, 0x627: 0xfefb };
  const BIDI_MIRROR = { '(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{', '<': '>', '>': '<' };

  function bidiVisualOrder(text) {
    const input = String(text);
    if (!/[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/.test(input)) return input;
    const isMark = (code) => (code >= 0x591 && code <= 0x5bd) || code === 0x5bf
      || (code >= 0x5c1 && code <= 0x5c2) || (code >= 0x5c4 && code <= 0x5c7)
      || (code >= 0x610 && code <= 0x61a) || (code >= 0x64b && code <= 0x65f)
      || code === 0x670 || (code >= 0x6d6 && code <= 0x6dc)
      || (code >= 0x6df && code <= 0x6e4) || (code >= 0x6e7 && code <= 0x6e8)
      || (code >= 0x6ea && code <= 0x6ed) || (code >= 0x300 && code <= 0x36f);
    // Clusters: base char plus its combining marks, so marks
    // travel with their letter through reordering.
    const clusters = [];
    for (const char of input) {
      const code = char.codePointAt(0);
      if ((isMark(code) || code === 0x200d) && clusters.length) {
        clusters[clusters.length - 1].text += char;
      } else {
        clusters.push({ text: char, code });
      }
    }
    const dualJoining = (code) => code === 0x626 || code === 0x628
      || (code >= 0x62a && code <= 0x62e) || (code >= 0x633 && code <= 0x63a)
      || (code >= 0x641 && code <= 0x647) || code === 0x649 || code === 0x64a
      || code === 0x640;
    const rightJoining = (code) => (code >= 0x622 && code <= 0x625)
      || code === 0x627 || code === 0x629 || (code >= 0x62f && code <= 0x632)
      || code === 0x648;
    const joinsForward = (code) => dualJoining(code);
    const joinsBackward = (code) => dualJoining(code) || rightJoining(code);
    // Arabic shaping in logical order, incl. lam-alef ligature.
    for (let i = 0; i < clusters.length; i += 1) {
      const cluster = clusters[i];
      if (!ARABIC_FORMS[cluster.code]) continue;
      const prev = clusters[i - 1];
      const next = clusters[i + 1];
      const joinPrev = prev && joinsForward(prev.code)
        && !prev.text.includes('\u200c');
      if (cluster.code === 0x644 && next && LAM_ALEF[next.code]
        && next.text.length === 1) {
        cluster.text = String.fromCodePoint(LAM_ALEF[next.code] + (joinPrev ? 1 : 0))
          + cluster.text.slice(1);
        cluster.code = 0x627;
        clusters.splice(i + 1, 1);
        continue;
      }
      const joinNext = next && joinsBackward(next.code)
        && !cluster.text.includes('\u200c');
      const form = joinPrev && joinNext ? 3 : joinPrev ? 1 : joinNext ? 2 : 0;
      const shaped = ARABIC_FORMS[cluster.code][form]
        || ARABIC_FORMS[cluster.code][0];
      cluster.text = String.fromCodePoint(shaped) + cluster.text.slice(1);
    }
    const classify = (code) => {
      if ((code >= 0x5d0 && code <= 0x5ea) || (code >= 0x5f0 && code <= 0x5f2)
        || (code >= 0x621 && code <= 0x64a) || (code >= 0x66e && code <= 0x6d3)
        || (code >= 0x6fa && code <= 0x6fc) || code === 0x6ff
        || (code >= 0x750 && code <= 0x77f) || (code >= 0x8a0 && code <= 0x8ff)
        || (code >= 0xfb1d && code <= 0xfdff) || (code >= 0xfe70 && code <= 0xfeff)) return 'R';
      if ((code >= 0x30 && code <= 0x39)) return 'EN';
      if ((code >= 0x660 && code <= 0x669) || (code >= 0x6f0 && code <= 0x6f9)) return 'AN';
      if (/\p{L}/u.test(String.fromCodePoint(code))) return 'L';
      return 'N';
    };
    clusters.forEach((cluster) => { cluster.cls = classify(cluster.code); });
    // Bracket pairs around RTL text take the RTL level, so
    // they reorder and mirror with it (UAX #9 rule N0, reduced).
    clusters.forEach((cluster, index) => {
      if (!'()[]{}<>'.includes(cluster.text[0])) return;
      const strongNear = (step) => {
        for (let k = index + step; k >= 0 && k < clusters.length; k += step) {
          if (clusters[k].cls === 'L' || clusters[k].cls === 'R') return clusters[k].cls;
        }
        return null;
      };
      if (strongNear(-1) === 'R' || strongNear(1) === 'R') cluster.cls = 'R';
    });
    const firstStrong = clusters.find((c) => c.cls === 'L' || c.cls === 'R');
    const baseRtl = firstStrong ? firstStrong.cls === 'R' : false;
    const baseLevel = baseRtl ? 1 : 0;
    // Weak types: separators/terminators between numbers join
    // them; a sign before a number in RTL context joins it.
    clusters.forEach((cluster, i) => {
      if (cluster.cls !== 'N') return;
      const prev = clusters[i - 1];
      const next = clusters[i + 1];
      const num = (c) => c && (c.cls === 'EN' || c.cls === 'AN');
      if (/[.,:/]/.test(cluster.text[0]) && num(prev) && num(next)) {
        cluster.cls = prev.cls;
      } else if (/[+\-−]/.test(cluster.text[0]) && num(next)
        && (!prev || prev.cls === 'R' || prev.cls === 'N')) {
        cluster.cls = next.cls;
      }
    });
    // Resolve neutrals: same type both sides wins (numbers
    // count as R), otherwise the paragraph direction.
    const neutralSide = (cls) => (cls === 'L' ? 'L' : 'R');
    let i = 0;
    while (i < clusters.length) {
      if (clusters[i].cls !== 'N') { i += 1; continue; }
      let j = i;
      while (j < clusters.length && clusters[j].cls === 'N') j += 1;
      const before = i > 0 ? neutralSide(clusters[i - 1].cls) : (baseRtl ? 'R' : 'L');
      const after = j < clusters.length ? neutralSide(clusters[j].cls) : (baseRtl ? 'R' : 'L');
      const resolved = before === after ? before : (baseRtl ? 'R' : 'L');
      for (let k = i; k < j; k += 1) clusters[k].cls = resolved;
      i = j;
    }
    clusters.forEach((cluster) => {
      if (cluster.cls === 'R') cluster.level = 1;
      else if (cluster.cls === 'L') cluster.level = baseRtl ? 2 : 0;
      else cluster.level = 2; // EN/AN in either paragraph
      if (cluster.level % 2 === 1 && BIDI_MIRROR[cluster.text[0]]) {
        cluster.text = BIDI_MIRROR[cluster.text[0]] + cluster.text.slice(1);
      }
    });
    const maxLevel = Math.max(...clusters.map((c) => c.level));
    for (let level = maxLevel; level >= 1; level -= 1) {
      let start = 0;
      while (start < clusters.length) {
        if (clusters[start].level < level) { start += 1; continue; }
        let end = start;
        while (end < clusters.length && clusters[end].level >= level) end += 1;
        const run = clusters.slice(start, end).reverse();
        clusters.splice(start, end - start, ...run);
        start = end;
      }
    }
    return clusters.map((c) => c.text).join('');
  }

  return {
    VIEWBOX,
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
    chartToBgrecoText,
    bidiVisualOrder
  };
});
