# 🤖 Binance AI Auto Trading Telegram Bot

A production-ready, self-hosted Telegram bot that continuously scans Binance **Spot**, **Futures Testnet**, and **Futures Real** markets using a multi-timeframe, multi-confirmation technical strategy, and automatically executes trades with full risk management (dynamic SL/TP, trailing stop, break-even) — all controlled from Telegram.

Built with **Node.js (ES Modules)**, **grammY**, and **SQLite** (via `better-sqlite3`). No external database service required — everything is stored locally in `database.sqlite`, created automatically on first run.

---

## ✨ Features

- **Per-user API connection** — each Telegram user connects their own Binance API key/secret (AES-256-GCM encrypted at rest, never stored in plaintext, never re-displayed).
- **3 trading modes** — Spot, Futures Testnet, Futures Real — selectable per user.
- **Continuous AI scanner** — scans every liquid USDT pair every 5 seconds in a rotating batch, never stops, immediately starts a new cycle after finishing one.
- **Multi-timeframe confluence engine** (1m, 3m, 5m, 15m, 1h) combining: EMA 20/50/200, RSI, MACD, ATR, ADX, VWAP, volume, support/resistance, liquidity sweeps, order blocks, fair value gaps, break of structure, change of character, market structure shifts, and candle confirmation.
- **90%+ confidence threshold** — trades are only opened when the weighted multi-timeframe confidence score is ≥ 90% and reward:risk ≥ 1.5, both computed dynamically (never fixed).
- **Duplicate protection** — only one active signal and one active trade per symbol/mode at a time.
- **Full auto-trading** — automatic position sizing (risk-based), leverage, take-profit, stop-loss, trailing stop, and break-even — no manual steps required.
- **Max Active Trades control** — admin sets a cap (1/2/3/5/10/Unlimited) independently for Spot, Futures Testnet, and Futures Real. Extra high-quality signals are queued and auto-opened the instant a slot frees up.
- **Full Telegram dashboard** — Home, Balance, Trade, Scanner, Signals, History, Statistics, API, Settings, Profile, Admin — all inline-button driven.
- **Admin Panel** (visible only to `ADMIN_CHAT_ID`) — live logs, scanner status, running trades, user count, connected APIs, DB size, CPU/memory, uptime, start/stop/restart scanner, restart bot, backup & export database, export logs, broadcast messages.
- **Resilient by design** — automatic retries on network errors, exchange-side TP/SL fill detection, graceful shutdown, continuous scanning even after individual pair errors.

> **Note on "AI":** the engine is a deterministic, rules-based multi-indicator + market-structure confluence scoring system (not a black-box ML model). This makes every decision explainable and auditable — every signal is logged with the exact confirmations that triggered it.

---

## 📁 Project Structure

```
project/
├── index.js         # Entry point — boots DB, bot, scanners, scheduler
├── bot.js           # grammY bot instance, session, error handling
├── telegram.js      # Dashboard menus, API/settings/trade UI
├── admin.js         # Admin-only control panel
├── scanner.js       # Continuous multi-symbol scanner (never stops)
├── strategy.js      # Indicators + multi-timeframe AI confluence engine
├── signals.js       # Signal lifecycle & duplicate protection
├── trade.js         # Order execution, TP/SL/trailing/break-even
├── binance.js       # Signed REST client (Spot / Futures Testnet / Futures Real)
├── database.js      # SQLite schema + data access layer (better-sqlite3)
├── scheduler.js      # Background jobs: trade monitor, queue processor
├── logger.js        # File + console + live in-app logging
├── config.js        # Environment & tunable constants
├── utils.js          # Encryption, formatting, retry helpers
├── package.json
├── .env.example
├── .gitignore
├── railway.json     # Railway deployment config (build/start/restart policy)
├── logs/            # Daily log files (auto-created)
├── backups/         # Database backups (auto-created)
└── database.sqlite  # Auto-created on first run
```

---

## 🚀 Installation

### Prerequisites
- Node.js 18.18+ (LTS recommended, e.g. Node 20 or 22)
- A Telegram bot token from [@BotFather](https://t.me/BotFather)
- Your Telegram numeric chat ID (message [@userinfobot](https://t.me/userinfobot) to get it)

### Steps

```bash
# 1. Clone or extract the project
cd binance-ai-autotrade-telegram-bot

# 2. Install dependencies
npm install

# 3. Configure environment
cp .env.example .env
# then edit .env and fill in BOT_TOKEN and ADMIN_CHAT_ID

# 4. Run the bot
npm start
```

On first run, `database.sqlite` is created automatically with the full schema — no manual setup required.

---

## ⚙️ Configuration

`.env` only ever needs two values:

```env
BOT_TOKEN=123456789:AAExample-Your-Bot-Token-Here
ADMIN_CHAT_ID=123456789
```

Binance API keys are **never** stored in `.env`. Every user (including the admin) connects their own API key/secret directly through the Telegram bot via **🔐 API → Connect API**. Keys are encrypted with AES-256-GCM (key derived from your `BOT_TOKEN` via scrypt) before being written to SQLite.

All other tuning parameters (scan interval, confidence threshold, risk %, leverage bounds, trailing/break-even triggers, etc.) live in `config.js` and can be adjusted without touching any other file.

### Required Binance API permissions
When creating your API key on Binance, enable:
- ✅ Enable Reading
- ✅ Enable Spot & Margin Trading (for Spot mode)
- ✅ Enable Futures (for Futures Testnet/Real mode)
- ❌ Do **not** enable withdrawals

For **Futures Testnet**, generate your key at https://testnet.binancefuture.com (separate account from the real Binance site).

---

## ▶️ Running

```bash
npm start
```

The bot will:
1. Create/verify the SQLite database schema.
2. Launch the Telegram bot (long polling).
3. Start all three scanners (Spot, Futures Testnet, Futures Real) — continuously, every 5 seconds, forever.
4. Start the background scheduler (trade monitoring, signal queue processing).

Send `/start` to your bot in Telegram to open the dashboard. If your chat ID matches `ADMIN_CHAT_ID`, you'll also see the **🛠 Admin Panel** button.

For development with auto-restart on file changes:
```bash
npm run dev
```

---

## ☁️ Deployment

### Railway / Render
1. Push this project to a GitHub repository.
2. Create a new service from the repo on Railway or Render.
3. The included `railway.json` already pins the correct config for Railway: Nixpacks builder, `npm start` as the start command, `numReplicas: 1` (important — running more than one instance against the same `BOT_TOKEN` causes Telegram "terminated by other getUpdates request" conflicts), `sleepApplication: false` (so the scanner and bot never go idle), and an `ON_FAILURE` restart policy with 10 retries. Render doesn't read `railway.json`; just set its start command to `npm start` manually.
4. Add environment variables `BOT_TOKEN` and `ADMIN_CHAT_ID` in the platform's dashboard.
5. Because SQLite is a local file, attach a **persistent volume/disk** mounted at the project root (e.g. `/app` on Railway) so `database.sqlite` and `logs/` survive restarts and deploys.

### VPS (Ubuntu)
```bash
sudo apt update && sudo apt install -y nodejs npm
git clone <your-repo-url>
cd binance-ai-autotrade-telegram-bot
npm install
cp .env.example .env && nano .env
npm install -g pm2
pm2 start index.js --name binance-ai-bot
pm2 save
pm2 startup
```

### Windows
```powershell
git clone <your-repo-url>
cd binance-ai-autotrade-telegram-bot
npm install
copy .env.example .env
notepad .env
npm start
```

No code changes are required for any of the above environments.

---

## 🕹 Using the Bot

1. **`/start`** — opens the dashboard.
2. **🔐 API → Connect API** — send your API Key, then your Secret Key. The bot verifies them against Binance immediately.
3. **⚙️ Settings** — choose your trading mode (Spot / Futures Testnet / Futures Real) and toggle Auto-Trade on/off.
4. Once your API is verified and Auto-Trade is on, the bot will automatically open trades whenever a ≥90% confidence signal is found in your selected mode (subject to the admin's Max Active Trades limit).
5. **📊 Trade** — view open positions with live PNL/ROI, and close/move TP/move SL/close all with one tap.
6. **📜 History**, **📈 Statistics**, **📡 Signals**, **🛰 Scanner** — monitor performance and scanner activity at any time.

### Admin Panel (`ADMIN_CHAT_ID` only)
- Live Logs, Scanner Status, Running Trades, Users, System (CPU/memory/uptime).
- **📈 Max Active Trades** — set 1 / 2 / 3 / 5 / 10 / Unlimited independently for each mode. Changes apply immediately, no restart needed, and are logged (`[ADMIN] Max Active Trades changed from X to Y`).
- Start/Stop/Restart Scanner, Restart Bot, Backup Database, Export Logs, Export Database, Broadcast a message to all users.

---

## 🧠 How the Strategy Works

For every scanned symbol, the bot pulls candles on 1m/3m/5m/15m/1h and computes, per timeframe:
EMA20/50/200 stack, RSI, MACD, ATR, ADX/DI, VWAP, volume vs. average, swing-based support/resistance, market structure (trend, Break of Structure, Change of Character), liquidity sweeps, order blocks, and fair value gaps.

Each confirmation contributes to a **long score** and a **short score**. Scores are weighted more heavily on higher timeframes (1h > 15m > 5m > 3m > 1m) and combined into a single 0–100% confidence value. A trade is only ever proposed when:
- confidence ≥ 90%, **and**
- reward:risk ≥ 1.5 (both entry, stop-loss and take-profit are computed dynamically from live ATR and market structure — never a fixed pip/percent value).

---

## 🛡 Security

- API keys/secrets are encrypted with **AES-256-GCM** before ever touching disk.
- Secret keys are never redisplayed, logged, or sent back to the user after saving.
- All user text input (API keys, prices) is validated before use.
- No withdrawal permission is ever requested or required.

---

## 🔧 Troubleshooting

| Symptom | Fix |
|---|---|
| Bot doesn't respond to `/start` | Check `BOT_TOKEN` is correct and the process is running (`npm start` logs "Telegram bot is now polling"). |
| `❌ API Verification Failed` | Re-check the key/secret, make sure Reading + Trading permissions are enabled, and that you used a **Futures Testnet** key for Futures Testnet mode. |
| No signals appearing | The scanner requires the confidence to reach 90% — this is intentionally strict. Check **🛰 Scanner** to confirm pairs are being scanned and see the current best opportunity score. |
| `Signal Queued` messages | The admin's Max Active Trades limit has been reached for that mode. The signal will auto-open as soon as a slot frees up. |
| Database locked errors | Ensure only one instance of the bot is running against the same `database.sqlite` file. |
| Need to reset everything | Stop the bot, delete `database.sqlite` (and `-wal`/`-shm` files), restart — the schema is recreated automatically. |

---

## ⚠️ Disclaimer

Cryptocurrency trading carries significant financial risk. This software is provided for educational purposes. Always test extensively on **Futures Testnet** before connecting a real-money account. You are solely responsible for any funds traded through this bot.

## 📄 License

MIT
