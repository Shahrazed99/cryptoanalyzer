import "dotenv/config";
import express from "express";
import { calculateTechnical, type Candle } from "./technical";

export const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "1mb" }));

// Lightweight deployment check. Does not expose secrets or provider credentials.
app.get("/api/health", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ status: "ok", service: "CryptoAnalyzer API" });
});

// Best-effort per-instance protection. For public production traffic, also enable
// a shared Vercel Firewall rate-limit rule because serverless instances do not share memory.
const requestBuckets = new Map<string, { count: number; resetAt: number }>();
function limitRequests(prefix: string, maxRequests: number, windowMs: number) {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const forwarded = req.headers["x-forwarded-for"];
    const ip = (Array.isArray(forwarded) ? forwarded[0] : forwarded?.split(",")[0])?.trim() || req.socket.remoteAddress || "unknown";
    const key = `${prefix}:${ip}`;
    const now = Date.now();
    const bucket = requestBuckets.get(key);
    if (!bucket || bucket.resetAt <= now) requestBuckets.set(key, { count: 1, resetAt: now + windowMs });
    else if (bucket.count >= maxRequests) {
      res.setHeader("Retry-After", Math.ceil((bucket.resetAt - now) / 1000));
      return res.status(429).json({ error: "تم تجاوز عدد الطلبات المسموح. حاول بعد قليل." });
    } else bucket.count++;
    if (requestBuckets.size > 5000) {
      for (const [entry, value] of requestBuckets) if (value.resetAt <= now) requestBuckets.delete(entry);
    }
    next();
  };
}


  // API: Get live crypto market data from CoinGecko
  app.get("/api/crypto/market", limitRequests("market", 60, 60_000), async (req, res) => {
    try {
      const response = await fetch(
        "https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=12&page=1&sparkline=true&price_change_percentage=24h",
        { signal: AbortSignal.timeout(10000) }
      );
      if (!response.ok) {
        throw new Error(`CoinGecko status ${response.status}`);
      }
      const data = await response.json();
      res.setHeader("Cache-Control", "s-maxage=30, stale-while-revalidate=60");
      res.json(data);
    } catch (err: any) {
      console.error("CoinGecko API error:", err?.message || err);
      res.status(502).json({ error: "تعذر جلب بيانات السوق حالياً. حاول مرة أخرى لاحقاً." });
    }
  });

  // Historical OHLCV candles for real candlestick charts. Binance public market data; no API key required.
  app.get("/api/crypto/chart", limitRequests("chart", 90, 60_000), async (req, res) => {
    try {
      const rawSymbol = typeof req.query.symbol === "string" ? req.query.symbol.toUpperCase() : "";
      const interval = typeof req.query.interval === "string" ? req.query.interval : "4h";
      const requestedLimit = Number(req.query.limit ?? 160);
      const allowedIntervals = new Set(["15m", "1h", "4h", "1d", "1w"]);
      if (!/^[A-Z0-9]{2,15}$/.test(rawSymbol) || !allowedIntervals.has(interval)) {
        return res.status(400).json({ error: "رمز العملة أو الإطار الزمني غير صالح." });
      }
      const limit = Number.isInteger(requestedLimit) ? Math.min(300, Math.max(40, requestedLimit)) : 160;
      const symbol = `${rawSymbol}USDT`;
      const params = new URLSearchParams({ symbol, interval, limit: String(limit) });
      // Binance's market-data-only host is a documented public endpoint; primary API is tried first.
      const hosts = ["https://api.binance.com", "https://data-api.binance.vision"];
      let raw: any = null;
      let lastStatus = 0;
      for (const host of hosts) {
        const response = await fetch(`${host}/api/v3/klines?${params}`, { signal: AbortSignal.timeout(10000), headers: { Accept: "application/json" } });
        if (response.ok) { raw = await response.json(); break; }
        lastStatus = response.status;
        if (![403, 418, 429, 451, 500, 502, 503, 504].includes(response.status)) break;
      }
      if (!Array.isArray(raw)) throw new Error(`Binance chart provider returned ${lastStatus || "an invalid response"}`);
      const candles = raw.map((row: unknown[]) => ({
        time: Number(row[0]), open: Number(row[1]), high: Number(row[2]), low: Number(row[3]), close: Number(row[4]), volume: Number(row[5]),
      })).filter((c: any) => [c.time, c.open, c.high, c.low, c.close, c.volume].every(Number.isFinite) && c.time > 0 && c.low > 0 && c.high >= c.low && c.volume >= 0);
      if (candles.length < 2) return res.status(404).json({ error: `لا تتوفر بيانات شموع لزوج ${symbol} على Binance حالياً.` });
      res.setHeader("Cache-Control", "s-maxage=30, stale-while-revalidate=60");
      res.json({ symbol, interval, provider: "Binance Spot Market Data", candles, updatedAt: new Date().toISOString() });
    } catch (err: any) {
      console.error("Chart data route error:", err?.message || err);
      res.status(502).json({ error: "تعذر تحميل بيانات الرسم من Binance حالياً. قد لا يكون زوج العملة متاحاً على المنصة." });
    }
  });

  // API: Get live Fear & Greed Index from Alternative.me
  app.get("/api/crypto/sentiment", limitRequests("sentiment", 30, 60_000), async (req, res) => {
    try {
      const response = await fetch("https://api.alternative.me/fng/?limit=1", {
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw new Error(`Alternative.me status ${response.status}`);
      const data = await response.json();
      if (data && data.data && data.data[0]) {
        res.setHeader("Cache-Control", "s-maxage=300, stale-while-revalidate=600");
        res.json({
          value: data.data[0].value,
          classification: data.data[0].value_classification,
          source: "Alternative.me Index"
        });
      } else {
        throw new Error("Invalid format");
      }
    } catch (err: any) {
      console.error("Sentiment API error:", err?.message || err);
      res.status(502).json({ error: "تعذر جلب مؤشر الخوف والطمع حالياً." });
    }
  });

  // API: Technical analysis based on real Binance OHLCV candles.
  app.post("/api/crypto/analyze", limitRequests("analyze", 12, 60_000), async (req, res) => {
    try {
      const { coinName, coinSymbol, currentPrice, priceChange24h, volume24h, timeframe } = req.body || {};
      const intervals: Record<string, string> = { "15M": "15m", "1H": "1h", "4H": "4h", "1D": "1d", "1W": "1w" };
      if (typeof coinName !== "string" || coinName.trim().length < 1 || coinName.length > 80 ||
          typeof coinSymbol !== "string" || !/^[A-Z0-9]{2,15}$/.test(coinSymbol.toUpperCase())) {
        return res.status(400).json({ error: "بيانات العملة غير صالحة." });
      }
      if (![currentPrice, priceChange24h, volume24h].every((v: unknown) => Number.isFinite(Number(v))) || Number(currentPrice) <= 0 || Number(volume24h) < 0) {
        return res.status(400).json({ error: "قيم السعر أو التغير أو حجم التداول غير صالحة." });
      }
      if (typeof timeframe !== "string" || !intervals[timeframe]) return res.status(400).json({ error: "الإطار الزمني غير صالح." });

      const symbol = `${coinSymbol.toUpperCase()}USDT`;
      const params = new URLSearchParams({ symbol, interval: intervals[timeframe], limit: "600" });
      const hosts = ["https://api.binance.com", "https://data-api.binance.vision"];
      let raw: unknown = null;
      let providerStatus = 0;
      for (const host of hosts) {
        const response = await fetch(`${host}/api/v3/klines?${params}`, { signal: AbortSignal.timeout(12000), headers: { Accept: "application/json" } });
        if (response.ok) { raw = await response.json(); break; }
        providerStatus = response.status;
        if (![403, 418, 429, 451, 500, 502, 503, 504].includes(response.status)) break;
      }
      if (!Array.isArray(raw)) throw new Error(`Market candle provider returned ${providerStatus || "an invalid response"}`);
      // Exclude the currently forming candle; indicator calculations use closed bars only.
      const closedRows = raw.filter((row: unknown[]) => Array.isArray(row) && Number(row[6]) < Date.now());
      if (closedRows.length < 500) {
        return res.status(502).json({ error: "لا تتوفر 500 شمعة مغلقة لازمة لتهيئة المؤشرات بدقة كافية على هذا الزوج والإطار الزمني." });
      }
      const candles: Candle[] = closedRows.map((row: unknown[]) => ({
        openTime: Number(row[0]), open: Number(row[1]), high: Number(row[2]), low: Number(row[3]), close: Number(row[4]), volume: Number(row[5]),
      }));
      const result = calculateTechnical(candles);
      res.setHeader("Cache-Control", "s-maxage=60, stale-while-revalidate=120");
      res.json({ ...result, marketData: { provider: "Binance public market data", symbol, interval: intervals[timeframe], candleCount: candles.length, lastClosedCandleClose: candles.at(-1)!.close, lastCandleAt: new Date(candles.at(-1)!.openTime).toISOString() } });
    } catch (err: any) {
      console.error("Technical analysis route error:", err?.message || err);
      res.status(502).json({ error: "تعذر جلب الشموع أو حساب المؤشرات حالياً. تحقق من توفر زوج العملة ثم أعد المحاولة." });
    }
  });

  // Multi-provider AI gateway. User-supplied keys are used for this request only
  // and are never persisted or logged. GEMINI_API_KEY remains as a server-side fallback.
  const aiProviders = {
    gemini: { endpoint: "https://generativelanguage.googleapis.com/v1beta/models", defaultModel: process.env.GEMINI_MODEL || "gemini-2.5-flash" },
    openai: { endpoint: "https://api.openai.com/v1/responses", defaultModel: "gpt-4.1-mini" },
    anthropic: { endpoint: "https://api.anthropic.com/v1/messages", defaultModel: "claude-3-5-haiku-latest" },
    openrouter: { endpoint: "https://openrouter.ai/api/v1/chat/completions", defaultModel: "openai/gpt-4.1-mini" },
    deepseek: { endpoint: "https://api.deepseek.com/chat/completions", defaultModel: "deepseek-chat" },
    groq: { endpoint: "https://api.groq.com/openai/v1/chat/completions", defaultModel: "llama-3.3-70b-versatile" },
  } as const;
  type ProviderId = keyof typeof aiProviders;

  async function requestAI(provider: ProviderId, apiKey: string, model: string, message: string, context?: string) {
    const prompt = `${context ? `سياق بيانات التطبيق:\n${context}\n\n` : ""}${message}`;
    const timeout = AbortSignal.timeout(45000);
    if (provider === "gemini") {
      const url = `${aiProviders.gemini.endpoint}/${encodeURIComponent(model)}:generateContent`;
      const response = await fetch(url, { method: "POST", signal: timeout, headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey }, body: JSON.stringify({ systemInstruction: { parts: [{ text: "أنت مساعد CryptoAnalyzer لتحليل أسواق العملات الرقمية. أجب بالعربية بوضوح، وميّز بين بيانات السوق الفعلية والاستنتاجات، ولا تقدم وعوداً بالربح." }] }, contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: { temperature: 0.3, maxOutputTokens: 1400 } }) });
      const data: any = await response.json();
      if (!response.ok) throw new Error(data?.error?.message || `Gemini HTTP ${response.status}`);
      return data?.candidates?.[0]?.content?.parts?.map((part: any) => part.text || "").join("") || "لم يصل رد نصي من النموذج.";
    }
    if (provider === "openai") {
      const response = await fetch(aiProviders.openai.endpoint, { method: "POST", signal: timeout, headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` }, body: JSON.stringify({ model, instructions: "أنت مساعد CryptoAnalyzer لتحليل أسواق العملات الرقمية. أجب بالعربية بوضوح، وميّز بين بيانات السوق الفعلية والاستنتاجات، ولا تقدم وعوداً بالربح.", input: prompt, max_output_tokens: 1400 }) });
      const data: any = await response.json();
      if (!response.ok) throw new Error(data?.error?.message || `OpenAI HTTP ${response.status}`);
      const output = (data.output || []).flatMap((item: any) => item.content || []).filter((part: any) => part.type === "output_text").map((part: any) => part.text).join("\n");
      return output || data.output_text || "لم يصل رد نصي من النموذج.";
    }
    if (provider === "anthropic") {
      const response = await fetch(aiProviders.anthropic.endpoint, { method: "POST", signal: timeout, headers: { "Content-Type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" }, body: JSON.stringify({ model, max_tokens: 1400, system: "أنت مساعد CryptoAnalyzer لتحليل أسواق العملات الرقمية. أجب بالعربية بوضوح، وميّز بين بيانات السوق الفعلية والاستنتاجات، ولا تقدم وعوداً بالربح.", messages: [{ role: "user", content: prompt }] }) });
      const data: any = await response.json();
      if (!response.ok) throw new Error(data?.error?.message || `Anthropic HTTP ${response.status}`);
      return (data.content || []).filter((part: any) => part.type === "text").map((part: any) => part.text).join("\n") || "لم يصل رد نصي من النموذج.";
    }
    const endpoint = provider === "openrouter" ? aiProviders.openrouter.endpoint : provider === "deepseek" ? aiProviders.deepseek.endpoint : aiProviders.groq.endpoint;
    const response = await fetch(endpoint, { method: "POST", signal: timeout, headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}`, ...(provider === "openrouter" ? { "HTTP-Referer": "https://cryptoanalyzer.app", "X-Title": "CryptoAnalyzer" } : {}) }, body: JSON.stringify({ model, messages: [{ role: "system", content: "أنت مساعد CryptoAnalyzer لتحليل أسواق العملات الرقمية. أجب بالعربية بوضوح، وميّز بين بيانات السوق الفعلية والاستنتاجات، ولا تقدم وعوداً بالربح." }, { role: "user", content: prompt }], temperature: 0.3, max_tokens: 1400 }) });
    const data: any = await response.json();
    if (!response.ok) throw new Error(data?.error?.message || `${provider} HTTP ${response.status}`);
    return data?.choices?.[0]?.message?.content || "لم يصل رد نصي من النموذج.";
  }

  app.post("/api/ai/chat", limitRequests("ai-chat", 12, 60_000), async (req, res) => {
    try {
      const { provider, apiKey: suppliedKey, model: requestedModel, message, context } = req.body || {};
      const allowed = ["gemini", "openai", "anthropic", "openrouter", "deepseek", "groq"] as const;
      if (!allowed.includes(provider)) return res.status(400).json({ error: "مزود الذكاء الاصطناعي غير مدعوم." });
      if (typeof message !== "string" || !message.trim() || message.length > 6000) return res.status(400).json({ error: "الرسالة غير صالحة أو طويلة جداً." });
      if (context !== undefined && (typeof context !== "string" || context.length > 10000)) return res.status(400).json({ error: "سياق التحليل غير صالح." });
      const apiKey = typeof suppliedKey === "string" && suppliedKey.trim() ? suppliedKey.trim() : provider === "gemini" ? process.env.GEMINI_API_KEY || "" : "";
      if (!apiKey) return res.status(503).json({ error: "أدخل مفتاح API لهذا المزود من زر ربط مزود الذكاء الاصطناعي." });
      const model = typeof requestedModel === "string" && requestedModel.trim().length <= 120 ? requestedModel.trim() : aiProviders[provider].defaultModel;
      const reply = await requestAI(provider, apiKey, model, message.trim(), context);
      res.setHeader("Cache-Control", "no-store");
      res.json({ reply, provider, model });
    } catch (err: any) {
      // Do not log request bodies or provider credentials.
      console.error("AI provider request failed:", err?.message || "Unknown error");
      res.status(502).json({ error: err?.name === "TimeoutError" ? "انتهت مهلة الاتصال بالمزود. حاول مجدداً." : "تعذر الاتصال بمزود الذكاء الاصطناعي. تحقق من المفتاح واسم النموذج والرصيد المتاح." });
    }
  });


export default app;
