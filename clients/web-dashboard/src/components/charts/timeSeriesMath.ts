export interface TimeSeriesPoint {
  id: string | number;
  timestamp: string | Date | number;
  value: number;
  code?: number;
  name?: string;
  severity?: "P0_EMERGENCY" | "P1_HIGH" | "P2_MEDIUM" | "P3_NORMAL" | string;
  unit?: string;
}

export interface TimeSeriesStats {
  min: number;
  max: number;
  rawMin: number;
  rawMax: number;
  avg: number;
  latest: number;
  total: number;
  minTsMs: number;
  maxTsMs: number;
}

export interface XAxisTick {
  x: number;
  timestampMs: number;
  label: string;
}

export const DENSE_SERIES_THRESHOLD = 60;

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/**
 * Converts string, Date, or epoch-ms timestamp to epoch milliseconds (NaN if invalid).
 */
export function toTimestampMs(timestamp: string | Date | number): number {
  if (timestamp instanceof Date) {
    return timestamp.getTime();
  }
  if (typeof timestamp === "number") {
    return Number.isFinite(timestamp) ? timestamp : Number.NaN;
  }
  if (typeof timestamp === "string") {
    return Date.parse(timestamp);
  }
  return Number.NaN;
}

/**
 * Returns a new array sorted in chronological ascending order.
 * Stable for equal timestamps; invalid timestamps are placed safely at the end in input order.
 */
export function sortTimeSeriesPoints<T extends TimeSeriesPoint>(
  data: readonly T[]
): T[] {
  return data
    .map((item, idx) => ({
      item,
      idx,
      ts: toTimestampMs(item.timestamp),
    }))
    .sort((a, b) => {
      const aValid = Number.isFinite(a.ts);
      const bValid = Number.isFinite(b.ts);
      if (aValid && bValid) {
        if (a.ts !== b.ts) {
          return a.ts - b.ts;
        }
        return a.idx - b.idx;
      }
      if (aValid) return -1;
      if (bValid) return 1;
      return a.idx - b.idx;
    })
    .map((entry) => entry.item);
}

/**
 * Computes full-dataset KPI and axis bounds from chronologically sorted time-series points.
 */
export function computeTimeSeriesStats(
  sortedData: readonly TimeSeriesPoint[]
): TimeSeriesStats {
  if (sortedData.length === 0) {
    return {
      min: 0,
      max: 100,
      rawMin: 0,
      rawMax: 0,
      avg: 0,
      latest: 0,
      total: 0,
      minTsMs: 0,
      maxTsMs: 0,
    };
  }

  let minVal = sortedData[0].value;
  let maxVal = sortedData[0].value;
  let sum = 0;
  let minTsMs = Number.POSITIVE_INFINITY;
  let maxTsMs = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < sortedData.length; i++) {
    const point = sortedData[i];
    const val = point.value;
    if (val < minVal) minVal = val;
    if (val > maxVal) maxVal = val;
    sum += val;

    const ts = toTimestampMs(point.timestamp);
    if (Number.isFinite(ts)) {
      if (ts < minTsMs) minTsMs = ts;
      if (ts > maxTsMs) maxTsMs = ts;
    }
  }

  if (!Number.isFinite(minTsMs) || !Number.isFinite(maxTsMs)) {
    minTsMs = 0;
    maxTsMs = 0;
  }

  const avg = Math.round(sum / sortedData.length);
  const latest = sortedData[sortedData.length - 1].value;

  const range = maxVal - minVal;
  const padding =
    range === 0 ? Math.max(10, Math.abs(maxVal * 0.2)) : range * 0.15;

  return {
    min: Math.floor(minVal - padding),
    max: Math.ceil(maxVal + padding),
    rawMin: minVal,
    rawMax: maxVal,
    avg,
    latest,
    total: sortedData.length,
    minTsMs,
    maxTsMs,
  };
}

/**
 * Maps a timestamp linearly into the SVG plot X range `[padLeft, padLeft + plotWidth]`.
 * Falls back to plot center when timestamps have zero span or invalid bounds.
 */
export function mapTimestampToX(
  timestampMs: number,
  minTsMs: number,
  maxTsMs: number,
  padLeft: number,
  plotWidth: number
): number {
  if (
    !Number.isFinite(minTsMs) ||
    !Number.isFinite(maxTsMs) ||
    maxTsMs <= minTsMs ||
    !Number.isFinite(timestampMs)
  ) {
    return padLeft + plotWidth / 2;
  }
  const ratio = Math.min(
    1,
    Math.max(0, (timestampMs - minTsMs) / (maxTsMs - minTsMs))
  );
  return padLeft + ratio * plotWidth;
}

/**
 * Returns true when the time span strictly exceeds 24 hours.
 */
export function shouldUseMultiDayFormat(
  minTsMs: number,
  maxTsMs: number
): boolean {
  return (
    Number.isFinite(minTsMs) &&
    Number.isFinite(maxTsMs) &&
    Math.abs(maxTsMs - minTsMs) > ONE_DAY_MS
  );
}

/**
 * Formats an X-axis tick label as `HH:mm:ss` (same-day / <= 24h) or `dd/MM HH:mm` (> 24h).
 * Accepts an optional IANA timeZone for deterministic timezone-independent formatting.
 */
export function formatXAxisTickLabel(
  timestampMs: number,
  multiDay: boolean,
  timeZone?: string
): string {
  if (!Number.isFinite(timestampMs)) {
    return "--";
  }
  const date = new Date(timestampMs);
  if (Number.isNaN(date.getTime())) {
    return "--";
  }

  if (timeZone) {
    const formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    const parts = formatter.formatToParts(date);
    let day = "00";
    let month = "00";
    let hour = "00";
    let minute = "00";
    let second = "00";
    for (const part of parts) {
      if (part.type === "day") day = part.value;
      else if (part.type === "month") month = part.value;
      else if (part.type === "hour") hour = part.value === "24" ? "00" : part.value;
      else if (part.type === "minute") minute = part.value;
      else if (part.type === "second") second = part.value;
    }
    return multiDay ? `${day}/${month} ${hour}:${minute}` : `${hour}:${minute}:${second}`;
  }

  if (multiDay) {
    return `${pad2(date.getDate())}/${pad2(date.getMonth() + 1)} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  }
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

/**
 * Generates evenly-spaced X-axis ticks across `[minTsMs, maxTsMs]` with adaptive labels.
 */
export function buildXAxisTicks(
  minTsMs: number,
  maxTsMs: number,
  padLeft: number,
  plotWidth: number,
  maxTicks = 5,
  timeZone?: string
): XAxisTick[] {
  if (!Number.isFinite(minTsMs) || !Number.isFinite(maxTsMs)) {
    return [];
  }

  if (maxTsMs <= minTsMs) {
    return [
      {
        x: padLeft + plotWidth / 2,
        timestampMs: minTsMs,
        label: formatXAxisTickLabel(minTsMs, false, timeZone),
      },
    ];
  }

  const tickCount = Math.max(2, Math.floor(maxTicks));
  const multiDay = shouldUseMultiDayFormat(minTsMs, maxTsMs);
  const span = maxTsMs - minTsMs;
  const ticks: XAxisTick[] = [];

  for (let i = 0; i < tickCount; i++) {
    const ratio = i / (tickCount - 1);
    const timestampMs = minTsMs + span * ratio;
    ticks.push({
      x: padLeft + ratio * plotWidth,
      timestampMs,
      label: formatXAxisTickLabel(timestampMs, multiDay, timeZone),
    });
  }

  return ticks;
}

/**
 * Envelope-preserving min-max bucket downsampling for dense time-series datasets.
 * Guarantees:
 * - Output length <= maxPoints
 * - Chronological order preserved
 * - First point, last point, exact global peak (max), and exact global valley (min) preserved
 */
export function downsampleMinMax<T extends TimeSeriesPoint>(
  sortedData: readonly T[],
  maxPoints: number = DENSE_SERIES_THRESHOLD
): T[] {
  const n = sortedData.length;
  const targetMax = Math.max(2, Math.floor(maxPoints));
  if (n <= targetMax || n <= 2) {
    return [...sortedData];
  }

  if (targetMax === 2) {
    return [sortedData[0], sortedData[n - 1]];
  }

  const bucketCount = Math.floor((targetMax - 2) / 2);
  if (bucketCount < 1) {
    // targetMax === 3: keep first, single most extreme interior point, and last
    let extremeIdx = 1;
    let bestDeviation = -1;
    const baseline = (sortedData[0].value + sortedData[n - 1].value) / 2;
    for (let i = 1; i < n - 1; i++) {
      const dev = Math.abs(sortedData[i].value - baseline);
      if (dev > bestDeviation) {
        bestDeviation = dev;
        extremeIdx = i;
      }
    }
    return [sortedData[0], sortedData[extremeIdx], sortedData[n - 1]];
  }

  const firstTs = toTimestampMs(sortedData[0].timestamp);
  const lastTs = toTimestampMs(sortedData[n - 1].timestamp);
  const useTimeBuckets =
    Number.isFinite(firstTs) && Number.isFinite(lastTs) && lastTs > firstTs;
  const span = useTimeBuckets ? lastTs - firstTs : 0;
  const interiorCount = n - 2;

  const bucketMinIdx = new Int32Array(bucketCount).fill(-1);
  const bucketMaxIdx = new Int32Array(bucketCount).fill(-1);

  for (let i = 1; i < n - 1; i++) {
    let bucketIdx: number;
    if (useTimeBuckets) {
      const ts = toTimestampMs(sortedData[i].timestamp);
      if (Number.isFinite(ts)) {
        const ratio = Math.min(1, Math.max(0, (ts - firstTs) / span));
        bucketIdx = Math.min(bucketCount - 1, Math.floor(ratio * bucketCount));
      } else {
        bucketIdx = Math.min(
          bucketCount - 1,
          Math.floor(((i - 1) / interiorCount) * bucketCount)
        );
      }
    } else {
      bucketIdx = Math.min(
        bucketCount - 1,
        Math.floor(((i - 1) / interiorCount) * bucketCount)
      );
    }

    if (bucketMinIdx[bucketIdx] === -1) {
      bucketMinIdx[bucketIdx] = i;
      bucketMaxIdx[bucketIdx] = i;
    } else {
      const val = sortedData[i].value;
      if (val < sortedData[bucketMinIdx[bucketIdx]].value) {
        bucketMinIdx[bucketIdx] = i;
      }
      if (val > sortedData[bucketMaxIdx[bucketIdx]].value) {
        bucketMaxIdx[bucketIdx] = i;
      }
    }
  }

  const selectedIndices = new Set<number>([0, n - 1]);
  for (let b = 0; b < bucketCount; b++) {
    const minI = bucketMinIdx[b];
    const maxI = bucketMaxIdx[b];
    if (minI !== -1) {
      selectedIndices.add(minI);
    }
    if (maxI !== -1) {
      selectedIndices.add(maxI);
    }
  }

  return Array.from(selectedIndices)
    .sort((a, b) => a - b)
    .map((idx) => sortedData[idx]);
}

/**
 * Finds the plotted point nearest to `targetX` in SVG X coordinates.
 */
export function findNearestPointByX<T extends { x: number }>(
  points: readonly T[],
  targetX: number
): T | null {
  if (points.length === 0 || !Number.isFinite(targetX)) {
    return null;
  }

  let best = points[0];
  let bestDist = Math.abs(best.x - targetX);

  for (let i = 1; i < points.length; i++) {
    const dist = Math.abs(points[i].x - targetX);
    if (dist < bestDist) {
      bestDist = dist;
      best = points[i];
    }
  }

  return best;
}
