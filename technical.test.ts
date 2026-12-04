import test from "node:test";
import assert from "node:assert/strict";
import { calculateTechnical, type Candle } from "./technical";

function makeCandles(count: number, closeAt: (index: number) => number): Candle[] {
  return Array.from({ length: count }, (_, index) => {
    const close = closeAt(index);
    return {
      openTime: index * 60_000,
      open: close,
      high: close + 1,
      low: close - 1,
      close,
      volume: 100,
    };
  });
}

test("flat market returns NO_TRADE with neutral RSI and rolling VWAP", () => {
  const result = calculateTechnical(makeCandles(500, () => 100));
  assert.equal(result.recommendation, "NO_TRADE");
  assert.equal(result.technicalIndicators.rsi, 50);
  assert.equal(result.technicalIndicators.rollingVwap20, 100);
  assert.equal(result.tradePlan.stopLoss, null);
});

test("rejects insufficient candle history", () => {
  assert.throws(() => calculateTechnical(makeCandles(499, () => 100)));
});

test("rejects malformed OHLC candles and non-increasing timestamps", () => {
  const malformed = makeCandles(500, () => 100);
  malformed[20] = { ...malformed[20], high: 90 };
  assert.throws(() => calculateTechnical(malformed));
  const unordered = makeCandles(500, () => 100);
  unordered[20] = { ...unordered[20], openTime: unordered[19].openTime };
  assert.throws(() => calculateTechnical(unordered));
});

test("returns finite indicator values for a varying price series", () => {
  const result = calculateTechnical(makeCandles(500, (i) => 100 + Math.sin(i / 5) * 4 + i * 0.02));
  assert.ok(result.technicalIndicators.rsi === null || Number.isFinite(result.technicalIndicators.rsi));
  assert.ok(Number.isFinite(result.technicalIndicators.ema50));
  assert.ok(Number.isFinite(result.technicalIndicators.ema200));
  assert.ok(Number.isFinite(result.technicalIndicators.rollingVwap20));
});
