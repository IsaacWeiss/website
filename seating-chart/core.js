(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.SeatingChartCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const VIEWBOX = { width: 1200, height: 760 };
  const DEFAULT_SLOT = Object.freeze({
    hidden: false,
    outlineColor: '#000000',
    labelColor: '#000000',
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

  function getSlot(chart, rowIndex, columnIndex) {
    return {
      ...DEFAULT_SLOT,
      ...((chart.slots && chart.slots[slotKey(rowIndex, columnIndex)]) || {})
    };
  }

  function rowIsStraight(rowIndex, rowCount, straightRows) {
    const straightCount = clampInteger(straightRows, 0, rowCount, 0);
    return rowIndex >= rowCount - straightCount;
  }

  function geometry(rows, straightRows, flip) {
    const rowCount = Math.max(1, rows.length);
    // Anchor the back row at radius 532 and step inward by up to 88 per
    // row. With only a few rows, the front arc is therefore large
    // (radius 444 for two rows, 356 for three) instead of always
    // starting at 200; with many rows the front radius bottoms out at
    // 200 and the step compresses to fit.
    const backRadius = 532;
    const maxRadiusStep = 88;
    // All-straight charts anchor from the front instead, so the front
    // row stays near the podium however few rows there are. Mixed
    // charts keep back anchoring so straight back rows line up
    // behind the arcs.
    const allStraight = straightRows >= rowCount;
    const frontRadius = allStraight
      ? 150
      : rowCount === 1
        ? backRadius
        : Math.max(200, backRadius - (rowCount - 1) * maxRadiusStep);
    const radiusStep = rowCount === 1
      ? 0
      : allStraight
        ? Math.min(maxRadiusStep, (backRadius - frontRadius) / (rowCount - 1))
        : (backRadius - frontRadius) / (rowCount - 1);
    // Straight rows always span the same fixed endpoints, regardless of
    // chair counts in straight or curved rows. A row with fewer chairs
    // gets wider spacing; a row with more chairs gets tighter spacing.
    // (A single-chair straight row is centered; it has no endpoints.)
    const straightSpan = 902;
    const podium = { x: VIEWBOX.width / 2, y: 680 };

    const result = rows.map((row, rowIndex) => {
      const count = clampInteger(row.count, 0, 40, 0);
      const straight = rowIsStraight(rowIndex, rowCount, straightRows);
      const radius = frontRadius + rowIndex * radiusStep;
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

      for (let columnIndex = 0; columnIndex < clampInteger(row.count, 0, 40, 0); columnIndex += 1) {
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
      for (let columnIndex = 0; columnIndex < clampInteger(row.count, 0, 40, 0); columnIndex += 1) {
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
        const slot = getSlot(chart, seat.rowIndex, seat.columnIndex);
        if (slot.hidden) return;

        targets.push({
          kind: 'individual',
          key: slotKey(seat.rowIndex, seat.columnIndex),
          seats: [{ rowIndex: seat.rowIndex, columnIndex: seat.columnIndex }],
          x: seat.standX,
          y: seat.standY,
          enabled: Boolean(slot.stand),
          shared: false,
          label: `Individual music stand in front of row ${seat.rowIndex + 1}, chair ${seat.columnIndex + 1}`
        });

        const nextSeat = seats[index + 1];
        if (!nextSeat || getSlot(chart, nextSeat.rowIndex, nextSeat.columnIndex).hidden) return;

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
          enabled: sharedStands[key] === true,
          shared: true,
          label: `Shared stand-partner stand between row ${seat.rowIndex + 1}, chairs ${seat.columnIndex + 1} and ${nextSeat.columnIndex + 1}`
        });
      });
    });

    return targets;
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
    const source = String(text ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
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
      const rowScale = Math.min(1, 7 / rowCounts.length);
      const baseFontSize = data.letterRows ? 14 : 16;
      return {
        count,
        labels,
        labelSize: Number.isFinite(factor) && factor > 0
          ? Number(clamp(baseFontSize * factor * rowScale, 8, 32, 15).toFixed(2))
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
          outlineColor: colorChairs ? chairColor : '#000000',
          labelColor: colorLabels ? chairColor : '#000000',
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
      name: title,
      title,
      notes: String(data.notes || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').slice(0, 20000),
      rows,
      straightRows: clampInteger(data.straightRows, 0, rows.length, 0),
      showNumbers: data.showNumbers !== false,
      restartNumbers: Boolean(data.restartNumbering),
      rowLetters: Boolean(data.letterRows),
      showStands: Boolean(data.showStands),
      sharedStands,
      flip: Boolean(data.flip),
      // bgreco labels remain horizontal while chair squares follow the arc.
      seatSize: clampInteger(Number(data.customScale || 1) * Math.min(1, 7 / rowCounts.length) * 100, 50, 200, 100),
      podiumEnabled: Boolean(data.showPodium),
      podiumStand: data.showPodiumStand !== false,
      slots
    };
  }

  function chartToBgrecoData(chart) {
    const rows = chart.rows.slice(0, 16);
    let hasChairData = false;
    const chairs = rows.map((row, rowIndex) => {
      const count = clampInteger(row.count, 0, 40, 0);
      return Array.from({ length: count }, (_, columnIndex) => {
        const slot = getSlot(chart, rowIndex, columnIndex);
        const outline = normalizeHexColor(slot.outlineColor, '#000000');
        const label = normalizeHexColor(slot.labelColor, '#000000');
        const fill = normalizeHexColor(slot.fillColor, '#ffffff');
        const color = outline !== '#000000'
          ? outline
          : (label !== '#000000' ? label : false);
        if (slot.hidden || color || fill !== '#ffffff') hasChairData = true;
        return {
          enabled: !slot.hidden,
          color,
          fillColor: fill === '#ffffff' ? false : fill
        };
      });
    });

    const stands = chart.showStands
      ? rows.map((row, rowIndex) => {
          const count = clampInteger(row.count, 0, 40, 0);
          if (count === 0) return [];
          return Array.from({ length: count * 2 - 1 }, (_, standIndex) => {
            const columnIndex = Math.floor(standIndex / 2);
            const enabled = standIndex % 2 === 0
              ? getSlot(chart, rowIndex, columnIndex).stand !== false
              : Boolean(chart.sharedStands && chart.sharedStands[slotKey(rowIndex, columnIndex)]);
            return { enabled };
          });
        })
      : [];

    return {
      version: 6,
      colorChairs: true,
      colorLabels: true,
      customScale: clamp(Number(chart.seatSize || 100) / (100 * Math.min(1, 7 / Math.max(1, rows.length))), 0.5, 2, 1),
      flip: Boolean(chart.flip),
      letterRows: Boolean(chart.rowLetters),
      restartNumbering: Boolean(chart.restartNumbers),
      showNumbers: chart.showNumbers !== false,
      showStands: Boolean(chart.showStands),
      straightRows: clampInteger(chart.straightRows, 0, rows.length, 0),
      title: String(chart.title || chart.name || ''),
      notes: String(chart.notes || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n'),
      showPodium: Boolean(chart.podiumEnabled),
      showPodiumStand: chart.podiumStand !== false,
      chairs: hasChairData ? chairs : [],
      rows: rows.map((row) => clampInteger(row.count, 0, 40, 0)),
      stands,
      labels: rows.map((row) => (
        Array.isArray(row.labels) && row.labels.length
          ? row.labels.map((label) => String(label))
          : null
      )),
      customRowFontSizes: rows.map((row) => (
        Array.isArray(row.labels) && row.labels.length
          ? Number((clamp(Number(row.labelSize) || 15, 8, 32, 15) / ((chart.rowLetters ? 14 : 16) * Math.min(1, 7 / Math.max(1, rows.length)))).toFixed(4))
          : null
      ))
    };
  }

  function chartToBgrecoText(chart) {
    return [
      'To load this chart, visit https://bgreco.net/band and click the Load Saved Chart button at the top of the page.',
      '',
      '-- Do not modify below this line --',
      '-- BEGIN CHART DATA --',
      JSON.stringify(chartToBgrecoData(chart)),
      '-- END CHART DATA --',
      ''
    ].join('\n');
  }

  return {
    VIEWBOX,
    DEFAULT_SLOT,
    clamp,
    clampInteger,
    slotKey,
    getSlot,
    rowIsStraight,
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
