import database from './database.js';
import logger from './logger.js';
import { getPublicClient } from './binance.js';
import { analyzeSymbol, passesFilters } from './strategy.js';
import { registerSignal, ignoreSignal } from './signals.js';
import { tryExecuteSignal } from './trade.js';
import { CONFIG, MODES, TIMEFRAMES } from './config.js';

class Scanner {
  constructor(mode) {
    this.mode = mode;
    this.client = getPublicClient(mode);
    this.symbols = [];
    this.cursor = 0;
    this.running = false;
    this.timer = null;
    this.lastSymbolsRefresh = 0;
  }

  async start() {
    if (this.running) return;
    this.running = true;
    database.updateScannerState(this.mode, { status: 'RUNNING' });
    logger.success('SCANNER', `Scanner started for ${this.mode}`);
    await this.refreshSymbols();
    this.scheduleNextTick(0);
  }

  stop() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    database.updateScannerState(this.mode, { status: 'STOPPED' });
    logger.warn('SCANNER', `Scanner stopped for ${this.mode}`);
  }

  scheduleNextTick(delay = CONFIG.SCAN_INTERVAL_MS) {
    if (!this.running) return;
    this.timer = setTimeout(() => {
      this.tick().finally(() => this.scheduleNextTick());
    }, delay);
  }

  async refreshSymbols() {
    try {
      const info = await this.client.exchangeInfo();
      const tickers = await this.client.tickers24hr();
      const volumeBySymbol = new Map(tickers.map((t) => [t.symbol, Number(t.quoteVolume)]));

      const isFutures = this.mode === MODES.FUTURES_TESTNET || this.mode === MODES.FUTURES_REAL;

      this.symbols = info.symbols
        .filter((s) => {
          if (isFutures) {
            if (s.status !== 'TRADING' || s.contractType !== 'PERPETUAL') return false;
          } else if (s.status !== 'TRADING') {
            return false;
          }
          if (!s.symbol.endsWith('USDT')) return false;
          const vol = volumeBySymbol.get(s.symbol) || 0;
          return vol >= CONFIG.MIN_QUOTE_VOLUME_USDT;
        })
        .map((s) => s.symbol);

      this.cursor = 0;
      this.lastSymbolsRefresh = Date.now();
      database.updateScannerState(this.mode, { total_pairs: this.symbols.length });
      logger.info('SCANNER', `${this.mode}: symbol universe refreshed (${this.symbols.length} tradable pairs)`);
    } catch (err) {
      logger.error('SCANNER', `${this.mode}: failed to refresh symbols: ${err.message}`);
    }
  }

  async tick() {
    if (!this.running) return;

    if (Date.now() - this.lastSymbolsRefresh > CONFIG.SYMBOLS_REFRESH_MS || this.symbols.length === 0) {
      await this.refreshSymbols();
      if (this.symbols.length === 0) return;
    }

    const batch = [];
    for (let i = 0; i < CONFIG.SYMBOLS_PER_TICK && this.symbols.length > 0; i++) {
      batch.push(this.symbols[this.cursor]);
      this.cursor = (this.cursor + 1) % this.symbols.length;
      if (this.cursor === 0) {
        // completed a full cycle through the symbol universe
        database.updateScannerState(this.mode, { last_full_cycle_at: new Date().toISOString() });
        logger.info('SCANNER', `${this.mode}: full scan cycle completed — starting new scan`);
      }
    }

    for (const symbol of batch) {
      await this.analyzeOne(symbol);
    }

    const state = database.getScannerState(this.mode);
    database.updateScannerState(this.mode, {
      pairs_scanned: state.pairs_scanned + batch.length,
      last_scan_at: new Date().toISOString(),
    });
  }

  async analyzeOne(symbol) {
    try {
      const klinesByTf = {};
      for (const tf of TIMEFRAMES) {
        klinesByTf[tf] = await this.client.klines(symbol, tf, CONFIG.KLINES_LIMIT);
      }

      const analysis = analyzeSymbol(symbol, klinesByTf);
      if (!analysis) return;

      const state = database.getScannerStateRaw(this.mode);
      if (analysis.confidence > state.best_score) {
        database.updateScannerState(this.mode, { best_score: analysis.confidence, best_symbol: symbol });
      }

      if (!passesFilters(analysis)) {
        ignoreSignal(symbol, this.mode, `confidence ${analysis.confidence}% or RR ${analysis.rr} below threshold`);
        return;
      }

      const { created, id } = registerSignal(analysis, this.mode);
      if (!created) return;

      const signal = database.getSignal(id);
      await tryExecuteSignal(signal);
    } catch (err) {
      logger.error('SCANNER', `${this.mode}: error analyzing ${symbol}: ${err.message}`);
    }
  }
}

const scanners = {
  [MODES.SPOT]: new Scanner(MODES.SPOT),
  [MODES.FUTURES_TESTNET]: new Scanner(MODES.FUTURES_TESTNET),
  [MODES.FUTURES_REAL]: new Scanner(MODES.FUTURES_REAL),
};

export function startAllScanners() {
  for (const mode of Object.keys(scanners)) scanners[mode].start();
}

export function stopAllScanners() {
  for (const mode of Object.keys(scanners)) scanners[mode].stop();
}

export function restartAllScanners() {
  stopAllScanners();
  setTimeout(() => startAllScanners(), 1000);
}

export function getScanner(mode) {
  return scanners[mode];
}

export default scanners;
