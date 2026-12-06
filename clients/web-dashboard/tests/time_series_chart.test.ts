import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  DENSE_SERIES_THRESHOLD,
  toTimestampMs,
  sortTimeSeriesPoints,
  computeTimeSeriesStats,
  mapTimestampToX,
  shouldUseMultiDayFormat,
  formatXAxisTickLabel,
  buildXAxisTicks,
  downsampleMinMax,
  findNearestPointByX,
  type TimeSeriesPoint,
} from "../src/components/charts/timeSeriesMath.ts";

describe("TimeSeriesChart Math, Proportional X-Axis, Adaptive Ticks & Min-Max Downsampling (#531)", () => {
  describe("1. Timestamp parsing & chronological sorting", () => {
    test("toTimestampMs parses ISO strings, Date objects, and epoch ms safely", () => {
      const iso = "2026-11-08T10:30:15.000Z";
      const expected = Date.parse(iso);

      assert.strictEqual(toTimestampMs(iso), expected);
      assert.strictEqual(toTimestampMs(new Date(iso)), expected);
      assert.strictEqual(toTimestampMs(expected), expected);
      assert.ok(Number.isNaN(toTimestampMs("invalid-date")));
      assert.ok(Number.isNaN(toTimestampMs(Number.NaN)));
      assert.ok(Number.isNaN(toTimestampMs(Number.POSITIVE_INFINITY)));
    });

    test("sortTimeSeriesPoints sorts ascending, preserves stability on ties, and places invalid timestamps safely", () => {
      const input: TimeSeriesPoint[] = [
        { id: "p3", timestamp: "2026-11-08T12:00:00Z", value: 30 },
        { id: "bad", timestamp: "not-a-time", value: 99 },
        { id: "p1a", timestamp: "2026-11-08T10:00:00Z", value: 10 },
        { id: "p1b", timestamp: "2026-11-08T10:00:00Z", value: 15 },
        { id: "p2", timestamp: "2026-11-08T11:00:00Z", value: 20 },
      ];

      const sorted = sortTimeSeriesPoints(input);
      assert.deepStrictEqual(
        sorted.map((p) => p.id),
        ["p1a", "p1b", "p2", "p3", "bad"]
      );
      // Input must not be mutated
      assert.strictEqual(input[0].id, "p3");
    });
  });

  describe("2. Proportional timestamp X mapping", () => {
    test("maps timestamps proportionally across uneven gaps instead of uniform index spacing", () => {
      const t0 = Date.parse("2026-11-08T00:00:00Z");
      const t1 = Date.parse("2026-11-08T01:00:00Z"); // 10% of 10h
      const t2 = Date.parse("2026-11-08T10:00:00Z"); // 100% of 10h
      const padLeft = 55;
      const plotWidth = 715;

      const x0 = mapTimestampToX(t0, t0, t2, padLeft, plotWidth);
      const x1 = mapTimestampToX(t1, t0, t2, padLeft, plotWidth);
      const x2 = mapTimestampToX(t2, t0, t2, padLeft, plotWidth);

      assert.strictEqual(x0, padLeft);
      assert.strictEqual(x2, padLeft + plotWidth);
      assert.ok(Math.abs(x1 - (padLeft + 0.1 * plotWidth)) < 1e-6);
      // Clearly closer to start than midpoint (unlike index-based spacing which would put it at 50%)
      assert.ok(x1 < padLeft + 0.2 * plotWidth);
    });

    test("falls back to plot center for single point, identical timestamps, or non-finite inputs", () => {
      const t = Date.parse("2026-11-08T12:00:00Z");
      const padLeft = 55;
      const plotWidth = 700;
      const center = padLeft + plotWidth / 2;

      assert.strictEqual(mapTimestampToX(t, t, t, padLeft, plotWidth), center);
      assert.strictEqual(mapTimestampToX(t, t + 1000, t, padLeft, plotWidth), center);
      assert.strictEqual(mapTimestampToX(Number.NaN, t, t + 1000, padLeft, plotWidth), center);
    });
  });

  describe("3. Adaptive X-axis format & evenly-spaced ticks", () => {
    test("shouldUseMultiDayFormat switches strictly above 24 hours", () => {
      const t0 = Date.parse("2026-11-08T00:00:00Z");
      const oneDayMs = 24 * 60 * 60 * 1000;

      assert.strictEqual(shouldUseMultiDayFormat(t0, t0), false);
      assert.strictEqual(shouldUseMultiDayFormat(t0, t0 + 3600_000), false);
      assert.strictEqual(shouldUseMultiDayFormat(t0, t0 + oneDayMs), false);
      assert.strictEqual(shouldUseMultiDayFormat(t0, t0 + oneDayMs + 1), true);
      assert.strictEqual(shouldUseMultiDayFormat(t0, t0 + 7 * oneDayMs), true);
    });

    test("formatXAxisTickLabel formats HH:mm:ss for <=24h and dd/MM HH:mm for >24h deterministically", () => {
      const ts = Date.parse("2026-11-08T00:05:09Z");
      assert.strictEqual(formatXAxisTickLabel(ts, false, "UTC"), "00:05:09");
      assert.strictEqual(formatXAxisTickLabel(ts, true, "UTC"), "08/11 00:05");

      const tsAfternoon = Date.parse("2026-11-08T14:32:45Z");
      assert.strictEqual(formatXAxisTickLabel(tsAfternoon, false, "UTC"), "14:32:45");
      assert.strictEqual(formatXAxisTickLabel(tsAfternoon, true, "UTC"), "08/11 14:32");

      assert.strictEqual(formatXAxisTickLabel(Number.NaN, false, "UTC"), "--");
    });

    test("buildXAxisTicks creates evenly-spaced ticks with appropriate format and single-point fallback", () => {
      const t0 = Date.parse("2026-11-01T00:00:00Z");
      const t1SameDay = Date.parse("2026-11-01T04:00:00Z");
      const t1MultiDay = Date.parse("2026-11-05T00:00:00Z");
      const padLeft = 50;
      const plotWidth = 700;

      // Single point / identical timestamps
      const singleTicks = buildXAxisTicks(t0, t0, padLeft, plotWidth, 5, "UTC");
      assert.strictEqual(singleTicks.length, 1);
      assert.strictEqual(singleTicks[0].x, padLeft + plotWidth / 2);
      assert.strictEqual(singleTicks[0].label, "00:00:00");

      // Same-day range (4h -> HH:mm:ss)
      const sameDayTicks = buildXAxisTicks(t0, t1SameDay, padLeft, plotWidth, 5, "UTC");
      assert.strictEqual(sameDayTicks.length, 5);
      assert.strictEqual(sameDayTicks[0].x, padLeft);
      assert.strictEqual(sameDayTicks[4].x, padLeft + plotWidth);
      assert.deepStrictEqual(
        sameDayTicks.map((t) => t.label),
        ["00:00:00", "01:00:00", "02:00:00", "03:00:00", "04:00:00"]
      );

      // Multi-day range (4d -> dd/MM HH:mm)
      const multiDayTicks = buildXAxisTicks(t0, t1MultiDay, padLeft, plotWidth, 5, "UTC");
      assert.strictEqual(multiDayTicks.length, 5);
      assert.deepStrictEqual(
        multiDayTicks.map((t) => t.label),
        ["01/11 00:00", "02/11 00:00", "03/11 00:00", "04/11 00:00", "05/11 00:00"]
      );
    });
  });

  describe("4. Envelope-preserving min-max bucket downsampling", () => {
    test("returns dataset untouched when length <= DENSE_SERIES_THRESHOLD (60)", () => {
      assert.strictEqual(DENSE_SERIES_THRESHOLD, 60);
      const start = Date.parse("2026-11-08T00:00:00Z");
      const data: TimeSeriesPoint[] = Array.from({ length: 60 }, (_, i) => ({
        id: `pt-${i}`,
        timestamp: start + i * 60_000,
        value: 20 + (i % 10),
      }));

      const res = downsampleMinMax(data);
      assert.strictEqual(res.length, 60);
      assert.deepStrictEqual(res, data);
    });

    test("downsamples 255 and 2000 points to <= 60 while preserving chronology, endpoints, global peak, and global valley", () => {
      const runCase = (count: number, peakIndex: number, valleyIndex: number) => {
        const start = Date.parse("2026-11-01T00:00:00Z");
        const data: TimeSeriesPoint[] = Array.from({ length: count }, (_, i) => {
          let value = 50 + Math.round(Math.sin(i / 7) * 15);
          if (i === peakIndex) value = 9999;
          if (i === valleyIndex) value = -42;
          return {
            id: `ev-${i}`,
            timestamp: start + i * 30_000,
            value,
          };
        });

        const sampled = downsampleMinMax(data, DENSE_SERIES_THRESHOLD);
        assert.ok(
          sampled.length <= DENSE_SERIES_THRESHOLD,
          `expected <= ${DENSE_SERIES_THRESHOLD}, got ${sampled.length}`
        );
        assert.ok(sampled.length >= 4);

        // First and last points preserved exactly
        assert.strictEqual(sampled[0].id, data[0].id);
        assert.strictEqual(sampled[sampled.length - 1].id, data[count - 1].id);

        // Global max (peak) and global min (valley) preserved exactly
        assert.ok(
          sampled.some((p) => p.id === `ev-${peakIndex}` && p.value === 9999),
          `peak at index ${peakIndex} must be preserved`
        );
        assert.ok(
          sampled.some((p) => p.id === `ev-${valleyIndex}` && p.value === -42),
          `valley at index ${valleyIndex} must be preserved`
        );

        // Strictly chronological order
        for (let i = 1; i < sampled.length; i++) {
          const prevTs = toTimestampMs(sampled[i - 1].timestamp);
          const currTs = toTimestampMs(sampled[i].timestamp);
          assert.ok(currTs >= prevTs, "downsampled series must stay chronological");
        }
      };

      runCase(255, 113, 187);
      runCase(2000, 777, 1423);
    });

    test("falls back to index buckets when all timestamps are identical", () => {
      const sameTs = Date.parse("2026-11-08T10:00:00Z");
      const data: TimeSeriesPoint[] = Array.from({ length: 150 }, (_, i) => ({
        id: `same-${i}`,
        timestamp: sameTs,
        value: i === 75 ? 500 : i === 120 ? 1 : 25,
      }));

      const sampled = downsampleMinMax(data, 60);
      assert.ok(sampled.length <= 60);
      assert.strictEqual(sampled[0].id, "same-0");
      assert.strictEqual(sampled[sampled.length - 1].id, "same-149");
      assert.ok(sampled.some((p) => p.id === "same-75" && p.value === 500));
      assert.ok(sampled.some((p) => p.id === "same-120" && p.value === 1));
    });
  });

  describe("5. Full-dataset stats & nearest-point hover lookup", () => {
    test("computeTimeSeriesStats returns safe defaults on empty array and exact stats on full dataset", () => {
      const empty = computeTimeSeriesStats([]);
      assert.deepStrictEqual(empty, {
        min: 0,
        max: 100,
        rawMin: 0,
        rawMax: 0,
        avg: 0,
        latest: 0,
        total: 0,
        minTsMs: 0,
        maxTsMs: 0,
      });

      const start = Date.parse("2026-11-01T00:00:00Z");
      const fullData: TimeSeriesPoint[] = Array.from({ length: 255 }, (_, i) => ({
        id: i,
        timestamp: start + i * 60_000,
        value: i === 100 ? 1000 : i === 200 ? 5 : 50,
      }));
      const stats = computeTimeSeriesStats(fullData);
      assert.strictEqual(stats.total, 255);
      assert.strictEqual(stats.rawMax, 1000);
      assert.strictEqual(stats.rawMin, 5);
      assert.strictEqual(stats.latest, 50);
      assert.strictEqual(stats.minTsMs, start);
      assert.strictEqual(stats.maxTsMs, start + 254 * 60_000);
      assert.ok(stats.min < stats.rawMin);
      assert.ok(stats.max > stats.rawMax);
    });

    test("findNearestPointByX locates closest point and handles empty/invalid input", () => {
      assert.strictEqual(findNearestPointByX([], 100), null);

      const plotted = [
        { id: "a", x: 55, value: 1 },
        { id: "b", x: 200, value: 2 },
        { id: "c", x: 500, value: 3 },
        { id: "d", x: 770, value: 4 },
      ];

      assert.strictEqual(findNearestPointByX(plotted, Number.NaN), null);
      assert.strictEqual(findNearestPointByX(plotted, 10)?.id, "a");
      assert.strictEqual(findNearestPointByX(plotted, 195)?.id, "b");
      assert.strictEqual(findNearestPointByX(plotted, 360)?.id, "c");
      assert.strictEqual(findNearestPointByX(plotted, 900)?.id, "d");
    });
  });
});
