# CryptoAnalyzer

Arabic-first cryptocurrency market dashboard built with React, TypeScript, Vite and Express, with a multi-provider AI assistant.

## Local development

Requirements: Node.js 22 (see `.nvmrc`) and npm.

```bash
npm install
cp .env.example .env
# Optional: add GEMINI_API_KEY to .env for a server-configured Gemini connection
npm run dev
```

Run checks before deployment:

```bash
npm run lint
npm run test:technical
npm run build
```

The development server runs on `http://localhost:3000`.

## Vercel deployment

1. Import this repository into Vercel.
2. Keep the framework preset as **Vite**.
3. Set the build command to `npm run build` and output directory to `dist`.
4. Optionally add `GEMINI_API_KEY` under Project Settings → Environment Variables to provide a default Gemini connection.
5. Deploy. API routes are handled by the serverless function in `api/[...path].ts`.
6. After deployment, open `/api/health`; the expected response is `{"status":"ok","service":"CryptoAnalyzer API"}`.
7. In the app, use **ربط الذكاء الاصطناعي** to select a provider, enter its API key and model name, then test the connection.

Never place provider API keys in frontend source code or variables prefixed with `VITE_`.

## AI providers

The in-app connection dialog supports Google Gemini, OpenAI, Anthropic Claude, OpenRouter, DeepSeek and Groq. Choose a provider, enter its API key and model identifier, and press **اختبار الاتصال**. The key is held in page memory only (not localStorage or a database) and is sent to the server over HTTPS for each request. Reloading the page clears the key, so reconnect after a reload. Gemini can alternatively use the server-side `GEMINI_API_KEY` environment variable. API access and billing are separate from consumer chat subscriptions; each provider account must have API access and available quota. The assistant sends the selected coin, timeframe, available technical analysis and recent conversation turns as context. It does not execute trades.

## Current limitations

- Market prices are provided by CoinGecko and sentiment by Alternative.me; upstream rate limits or outages can temporarily make these features unavailable.
- Technical analysis now downloads 250 OHLCV candles from Binance for the selected symbol/interval and calculates RSI(14), MACD(12,26,9), EMA(50/200), Bollinger Bands(20,2), rolling VWAP(20), ATR(14), and a 50-candle high/low range.
- Signal rules are deterministic screening rules, not a profitable strategy guarantee. No probability/confidence score is supplied because the rules have not been statistically calibrated.
- Binance spot pairs are requested as `SYMBOLUSDT`. Some CoinGecko-listed assets may not have that exact Binance pair and will return a clear availability error.
- The market, sentiment, analysis, and chat API endpoints include a per-instance request limiter as a basic safeguard. It is not globally shared across serverless instances; enable Vercel Firewall rate limiting before public launch.
- News is not integrated. The analysis explicitly reports that no verified news source is attached.
- The trade journal is stored in the visitor's browser (`localStorage`) and is not synchronized across devices.

## Real market charts

- The Analyzer tab now loads real OHLC candlesticks and volume bars for the selected coin.
- Chart intervals: 15m, 1h, 4h, 1d, and 1w.
- Chart candles are fetched server-side from Binance Spot public market-data endpoints. The server tries `api.binance.com` and then Binance's documented market-data-only host `data-api.binance.vision`.
- The market overview remains sourced from CoinGecko aggregated market data. A Binance chart represents the specific `SYMBOL/USDT` trading pair and can differ from CoinGecko's aggregated USD price.
- Some assets in the market list may not have a Binance `SYMBOL/USDT` spot pair. In that case the chart displays an explicit unavailable message; it never fabricates candles or substitutes synthetic prices.
- Chart responses are cached briefly at the edge and the endpoint has a best-effort per-instance rate limit.


### Indicator calculation notes

The technical module uses SMA-seeded EMA, Wilder RSI and ATR smoothing, a 20-candle rolling typical-price VWAP, and population-standard-deviation Bollinger Bands. Signals require aligned trend, MACD direction and momentum, RSI bounds, and price relative to rolling VWAP. At least 500 closed candles are required to reduce EMA200 initialization effects. These rules are heuristic and are not a validated trading strategy; backtesting with fees, spread, slippage, and out-of-sample data is still required.
