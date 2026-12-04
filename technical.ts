export type Candle = { openTime: number; open: number; high: number; low: number; close: number; volume: number };

const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;

// Seed EMA with the first period's SMA to reduce initialization bias.
function ema(values: number[], period: number): number[] {
  if (values.length < period) return [];
  const out = Array<number>(values.length).fill(NaN);
  const k = 2 / (period + 1);
  let previous = mean(values.slice(0, period));
  out[period - 1] = previous;
  for (let i = period; i < values.length; i++) {
    previous = values[i] * k + previous * (1 - k);
    out[i] = previous;
  }
  return out;
}

function rsi(values: number[], period = 14): number | null {
  if (values.length <= period) return null;
  let gain = 0, loss = 0;
  for (let i = 1; i <= period; i++) {
    const change = values[i] - values[i - 1];
    gain += Math.max(change, 0);
    loss += Math.max(-change, 0);
  }
  let averageGain = gain / period, averageLoss = loss / period;
  for (let i = period + 1; i < values.length; i++) {
    const change = values[i] - values[i - 1];
    averageGain = (averageGain * (period - 1) + Math.max(change, 0)) / period;
    averageLoss = (averageLoss * (period - 1) + Math.max(-change, 0)) / period;
  }
  if (averageLoss === 0) return averageGain === 0 ? 50 : 100;
  return 100 - 100 / (1 + averageGain / averageLoss);
}

// Wilder's smoothed ATR, seeded with the first period's mean true range.
function atr(candles: Candle[], period = 14): number | null {
  if (candles.length <= period) return null;
  const trueRanges = candles.slice(1).map((candle, index) => Math.max(
    candle.high - candle.low,
    Math.abs(candle.high - candles[index].close),
    Math.abs(candle.low - candles[index].close),
  ));
  let value = mean(trueRanges.slice(0, period));
  for (let i = period; i < trueRanges.length; i++) value = (value * (period - 1) + trueRanges[i]) / period;
  return value;
}

const n = (value: number) => Number(value.toPrecision(8));

export function calculateTechnical(candles: Candle[]) {
  if (!Array.isArray(candles) || candles.length < 500) throw new Error("At least 500 closed candles are required for stable indicator warm-up.");
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (![c.openTime, c.open, c.high, c.low, c.close, c.volume].every(Number.isFinite) ||
      c.openTime <= 0 || c.open <= 0 || c.high <= 0 || c.low <= 0 || c.close <= 0 || c.volume < 0 ||
      c.high < Math.max(c.open, c.close, c.low) || c.low > Math.min(c.open, c.close)) {
      throw new Error("Invalid OHLCV candle data.");
    }
    if (i > 0 && c.openTime <= candles[i - 1].openTime) throw new Error("Candle timestamps must be strictly increasing.");
  }

  const closes = candles.map(c => c.close), last = candles.at(-1)!;
  const e50Series = ema(closes, 50), e200Series = ema(closes, 200);
  const e50 = e50Series.at(-1)!, e200 = e200Series.at(-1)!;
  const ema12 = ema(closes, 12), ema26 = ema(closes, 26);
  const macdLine = closes.map((_, i) => ema12[i] - ema26[i]).filter(Number.isFinite);
  const macdSignal = ema(macdLine, 9).at(-1)!;
  const macd = macdLine.at(-1)!;
  const previousMacd = macdLine.at(-2)!;
  const currentRsi = rsi(closes), currentAtr = atr(candles);
  const last20 = candles.slice(-20), totalVolume = last20.reduce((sum, c) => sum + c.volume, 0);
  const vwap = totalVolume > 0 ? last20.reduce((sum, c) => sum + ((c.high + c.low + c.close) / 3) * c.volume, 0) / totalVolume : null;
  const bbValues = closes.slice(-20), bbMean = mean(bbValues);
  const bbStd = Math.sqrt(mean(bbValues.map(value => (value - bbMean) ** 2)));
  const recent = candles.slice(-50), support = Math.min(...recent.map(c => c.low)), resistance = Math.max(...recent.map(c => c.high));
  const emaTrend = last.close > e50 && e50 > e200 ? "اتجاه صاعد" : last.close < e50 && e50 < e200 ? "اتجاه هابط" : "اتجاه مختلط";
  const macdStatus = macd > macdSignal ? "إيجابي (الخط فوق الإشارة)" : macd < macdSignal ? "سلبي (الخط تحت الإشارة)" : "محايد (الخط يساوي الإشارة)";
  const buy = last.close > e50 && e50 > e200 && macd > macdSignal && macd > previousMacd && currentRsi !== null && currentRsi >= 50 && currentRsi <= 68 && vwap !== null && last.close > vwap;
  const sell = last.close < e50 && e50 < e200 && macd < macdSignal && macd < previousMacd && currentRsi !== null && currentRsi <= 50 && currentRsi >= 32 && vwap !== null && last.close < vwap;
  const recommendation = buy ? "BUY" : sell ? "SELL" : "NO_TRADE";
  let stopLoss: number | null = null, tp1: number | null = null, tp2: number | null = null, tp3: number | null = null;
  if (recommendation !== "NO_TRADE" && currentAtr !== null && currentAtr > 0) {
    const risk = currentAtr * 1.5;
    stopLoss = buy ? last.close - risk : last.close + risk;
    tp1 = buy ? last.close + risk * 2 : last.close - risk * 2;
    tp2 = buy ? last.close + risk * 3 : last.close - risk * 3;
    tp3 = buy ? last.close + risk * 4 : last.close - risk * 4;
  }
  return {
    recommendation, recommendationArabic: buy ? "شراء" : sell ? "بيع" : "عدم التداول",
    confidenceScore: null,
    summaryArabic: recommendation === "NO_TRADE" ? "المؤشرات الفنية غير متوافقة بما يكفي لتأكيد فرصة تداول." : "تتوافق شروط الاتجاه والزخم المحددة مع الإشارة الحالية؛ تبقى إدارة المخاطر ضرورية.",
    technicalIndicators: {
      rsi: currentRsi === null ? null : Number(currentRsi.toFixed(2)), macdStatus,
      macd: n(macd), macdSignal: n(macdSignal), macdHistogram: n(macd - macdSignal),
      supportLevel: n(support), resistanceLevel: n(resistance), emaTrend, ema50: n(e50), ema200: n(e200),
      bollingerUpper: n(bbMean + 2 * bbStd), bollingerLower: n(bbMean - 2 * bbStd),
      rollingVwap20: vwap === null ? null : n(vwap), atr: currentAtr === null ? null : n(currentAtr),
    },
    fundamentalNews: "لم يتم ربط مصدر أخبار موثوق؛ لا تُستخدم الأخبار في هذه النتيجة.",
    tradePlan: { entryZone: recommendation === "NO_TRADE" ? "لا توجد إشارة تداول مؤكدة" : n(last.close).toString(), tp1: tp1 === null ? null : n(tp1), tp2: tp2 === null ? null : n(tp2), tp3: tp3 === null ? null : n(tp3), stopLoss: stopLoss === null ? null : n(stopLoss), riskRewardRatio: recommendation === "NO_TRADE" ? "غير متاح" : "1:2 (الهدف الأول)" },
    rationalePoints: [`اتجاه المتوسطات الأسية: ${emaTrend}.`, `حالة MACD: ${macdStatus}.`, `قيمة RSI (14): ${currentRsi === null ? "غير متاحة" : currentRsi.toFixed(2)}.`, `VWAP المتحرك لآخر 20 شمعة: ${vwap === null ? "غير متاح" : n(vwap)}.`, recommendation === "NO_TRADE" ? "لم تجتمع شروط الاتجاه والزخم؛ لا توجد إشارة تداول." : "احتُسب وقف الخسارة من ATR بطريقة Wilder."],
  };
}
