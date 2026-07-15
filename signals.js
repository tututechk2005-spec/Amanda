import database from './database.js';
import logger from './logger.js';
import { CONFIG } from './config.js';

/**
 * Attempts to register a brand-new signal for a symbol/mode.
 * Enforces "one active signal per symbol" duplicate protection.
 * Returns { created: boolean, id, duplicate }
 */
export function registerSignal(analysis, mode) {
  const { symbol } = analysis;

  if (database.hasActiveSignal(symbol, mode)) {
    database.incrementScannerCounter(mode, 'duplicates_prevented_today', 1);
    logger.info('SIGNAL', `Duplicate signal ignored for ${symbol} (${mode})`);
    return { created: false, duplicate: true };
  }

  const id = database.createSignal({
    symbol,
    mode,
    direction: analysis.direction,
    confidence: analysis.confidence,
    entry: analysis.entry,
    sl: analysis.sl,
    tp: analysis.tp,
    rr: analysis.rr,
    reasons: JSON.stringify(analysis.reasons || []),
    status: 'PENDING',
  });

  database.incrementScannerCounter(mode, 'signals_today', 1);
  logger.success(
    'SIGNAL',
    `New signal found: ${symbol} ${analysis.direction} (${analysis.confidence}% confidence, RR ${analysis.rr})`
  );

  return { created: true, id, duplicate: false };
}

export function ignoreSignal(symbol, mode, reason) {
  database.incrementScannerCounter(mode, 'signals_ignored_today', 1);
  logger.info('SIGNAL', `Signal ignored for ${symbol} (${mode}): ${reason}`);
}

export function queueSignal(signalId) {
  database.updateSignalStatus(signalId, 'QUEUED');
  logger.info('SIGNAL', `Signal #${signalId} queued (max active trades reached)`);
}

export function markSignalOpened(signalId) {
  database.updateSignalStatus(signalId, 'OPENED');
}

export function markSignalIgnoredAfterCreation(signalId) {
  database.updateSignalStatus(signalId, 'IGNORED');
}

export function getNextQueuedSignal(mode) {
  const queued = database.getQueuedSignals(mode);
  return queued.length ? queued[0] : null;
}

export function cleanupExpiredSignals(mode) {
  const cutoff = new Date(Date.now() - CONFIG.SIGNAL_EXPIRY_MS).toISOString();
  const expired = database.expireOldQueuedSignals(mode, cutoff);
  if (expired > 0) {
    logger.info('SIGNAL', `${expired} queued signal(s) expired for ${mode}`);
  }
  return expired;
}
