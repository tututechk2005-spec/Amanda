import 'dotenv/config';

function required(name) {
  const value = process.env[name];
  if (!value || String(value).trim() === '') {
    console.error(`[CONFIG ERROR] Missing required environment variable: ${name}`);
    process.exit(1);
  }
  return value.trim();
}

export const BOT_TOKEN = required('BOT_TOKEN');
export const ADMIN_CHAT_ID = String(required('ADMIN_CHAT_ID'));

export const MODES = {
  SPOT: 'SPOT',
  FUTURES_TESTNET: 'FUTURES_TESTNET',
  FUTURES_REAL: 'FUTURES_REAL',
};

export const BASE_URLS = {
  [MODES.SPOT]: 'https://api.binance.com',
  [MODES.FUTURES_TESTNET]: 'https://testnet.binancefuture.com',
  [MODES.FUTURES_REAL]: 'https://fapi.binance.com',
};

export const TIMEFRAMES = ['1m', '3m', '5m', '15m', '1h'];

export const CONFIG = {
  // Scanner
  SCAN_INTERVAL_MS: 5000,
  SYMBOLS_REFRESH_MS: 15 * 60 * 1000, // refresh tradable symbol list every 15 min
  SYMBOLS_PER_TICK: 8, // how many symbols get fully analyzed per 5s tick (rate-limit friendly)
  MIN_QUOTE_VOLUME_USDT: 5_000_000, // ignore low liquidity pairs
  KLINES_LIMIT: 220,

  // Strategy
  MIN_CONFIDENCE: 90,
  MIN_RR: 1.5,

  // Risk management
  RISK_PER_TRADE_PCT: 1, // % of available balance risked per trade
  DEFAULT_LEVERAGE: 5,
  MAX_LEVERAGE: 20,
  MIN_LEVERAGE: 1,

  // Trade monitor
  TRADE_MONITOR_INTERVAL_MS: 4000,
  BREAK_EVEN_TRIGGER_RR: 1, // move SL to entry once price reaches 1R profit
  TRAILING_ACTIVATION_RR: 1.5, // start trailing after 1.5R profit
  TRAILING_STEP_ATR_MULT: 1.0,

  // Defaults
  DEFAULT_MAX_ACTIVE_TRADES: 3,

  // Housekeeping
  STATS_UPDATE_INTERVAL_MS: 60 * 1000,
  SIGNAL_EXPIRY_MS: 10 * 60 * 1000, // queued signals expire after 10 minutes if unopened
};

export const ADMIN_MAX_TRADE_OPTIONS = [1, 2, 3, 5, 10, 0]; // 0 = Unlimited
