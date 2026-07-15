import database from './database.js';
import logger from './logger.js';
import { BinanceClient } from './binance.js';
import { decrypt, notify, roundStep } from './utils.js';
import { CONFIG, MODES, ADMIN_CHAT_ID } from './config.js';
import { queueSignal, markSignalOpened, markSignalIgnoredAfterCreation } from './signals.js';

const symbolFiltersCache = new Map(); // `${mode}:${symbol}` -> { stepSize, tickSize, minQty }

async function getSymbolFilters(client, symbol, mode) {
  const cacheKey = `${mode}:${symbol}`;
  if (symbolFiltersCache.has(cacheKey)) return symbolFiltersCache.get(cacheKey);

  const info = await client.exchangeInfo();
  const symInfo = info.symbols.find((s) => s.symbol === symbol);
  if (!symInfo) return { stepSize: 0.001, tickSize: 0.01, minQty: 0.001 };

  const lotFilter = symInfo.filters.find((f) => f.filterType === 'LOT_SIZE' || f.filterType === 'MARKET_LOT_SIZE');
  const priceFilter = symInfo.filters.find((f) => f.filterType === 'PRICE_FILTER');

  const result = {
    stepSize: lotFilter ? Number(lotFilter.stepSize) : 0.001,
    tickSize: priceFilter ? Number(priceFilter.tickSize) : 0.01,
    minQty: lotFilter ? Number(lotFilter.minQty) : 0.001,
  };
  symbolFiltersCache.set(cacheKey, result);
  return result;
}

function determineLeverage(confidence, rr) {
  const base = CONFIG.DEFAULT_LEVERAGE;
  const bonus = Math.floor((confidence - CONFIG.MIN_CONFIDENCE) / 3) + Math.floor(rr);
  return Math.max(CONFIG.MIN_LEVERAGE, Math.min(CONFIG.MAX_LEVERAGE, base + bonus));
}

/**
 * Attempts to open a trade for the given signal, respecting the admin's
 * Max Active Trades limit (per mode). If the limit is reached the signal
 * is placed in the waiting queue instead and will be retried automatically
 * once capacity frees up (see scheduler.js processQueue).
 */
export async function tryExecuteSignal(signal) {
  const { mode, symbol } = signal;
  const maxActive = database.getMaxActiveTrades(mode) ?? CONFIG.DEFAULT_MAX_ACTIVE_TRADES;
  const openCount = database.countOpenTrades(mode);

  if (openCount >= maxActive) {
    queueSignal(signal.id);
    notify(
      ADMIN_CHAT_ID,
      `⏳ *Signal Queued*\n${symbol} ${signal.direction} (${signal.confidence}%)\nMax active trades (${maxActive}) reached for ${mode}. Waiting for a slot.`
    );
    return { opened: 0, queued: true };
  }

  const users = database.getUsersWithVerifiedApi(mode);
  if (users.length === 0) {
    markSignalIgnoredAfterCreation(signal.id);
    notify(
      ADMIN_CHAT_ID,
      `⚠️ *Signal Found but not executed*\n${symbol} ${signal.direction} (${signal.confidence}%)\nNo users with a verified API connected in ${mode} mode.\nEntry: ${signal.entry}\nSL: ${signal.sl}\nTP: ${signal.tp}`
    );
    return { opened: 0, queued: false };
  }

  let openedCount = 0;
  for (const user of users) {
    if (database.countOpenTrades(mode) >= maxActive) {
      queueSignal(signal.id);
      break;
    }
    try {
      const opened = await openTradeForUser(user, signal);
      if (opened) openedCount++;
    } catch (err) {
      logger.error('TRADE', `Failed to open trade for ${user.chat_id} on ${symbol}: ${err.message}`);
      notify(user.chat_id, `❌ Failed to open trade for ${symbol}: ${err.message}`);
    }
  }

  if (openedCount > 0) {
    markSignalOpened(signal.id);
  } else {
    markSignalIgnoredAfterCreation(signal.id);
  }

  return { opened: openedCount, queued: false };
}

async function openTradeForUser(user, signal) {
  const { mode, symbol, direction, entry, sl, tp, confidence, rr } = signal;
  const apiKey = decrypt(user.api_key_enc);
  const apiSecret = decrypt(user.api_secret_enc);
  const client = new BinanceClient({ apiKey, apiSecret, mode });

  const isFutures = mode === MODES.FUTURES_TESTNET || mode === MODES.FUTURES_REAL;
  const filters = await getSymbolFilters(client, symbol, mode);

  const balance = await client.availableBalance('USDT');
  if (balance <= 0) {
    notify(user.chat_id, `⚠️ Skipped ${symbol}: no available USDT balance.`);
    return false;
  }

  const riskAmount = balance * (CONFIG.RISK_PER_TRADE_PCT / 100);
  const riskPerUnit = Math.abs(entry - sl);
  if (riskPerUnit <= 0) return false;

  let leverage = 1;
  let rawQty = riskAmount / riskPerUnit;

  if (isFutures) {
    leverage = determineLeverage(confidence, rr);
    try {
      await client.setMarginType(symbol, 'ISOLATED');
      await client.setLeverage(symbol, leverage);
    } catch (err) {
      logger.warn('TRADE', `Leverage/margin setup warning for ${symbol}: ${err.message}`);
    }
    rawQty = (riskAmount * leverage) / riskPerUnit;
  }

  let qty = roundStep(rawQty, filters.stepSize);
  if (qty < filters.minQty) qty = filters.minQty;
  if (qty <= 0) {
    notify(user.chat_id, `⚠️ Skipped ${symbol}: computed quantity too small for account size.`);
    return false;
  }

  const side = direction === 'LONG' ? 'BUY' : 'SELL';
  let entryOrder;
  let slOrderId = null;
  let tpOrderId = null;

  if (isFutures) {
    entryOrder = await client.futuresMarketOrder(symbol, side, qty);
    const closeSide = direction === 'LONG' ? 'SELL' : 'BUY';
    const slOrder = await client.futuresStopMarket(symbol, closeSide, roundStep(sl, filters.tickSize));
    const tpOrder = await client.futuresTakeProfitMarket(symbol, closeSide, roundStep(tp, filters.tickSize));
    slOrderId = slOrder.orderId;
    tpOrderId = tpOrder.orderId;
  } else {
    if (direction === 'SHORT') {
      notify(user.chat_id, `⚠️ Skipped ${symbol}: SHORT signals are not tradable on Spot.`);
      return false;
    }
    entryOrder = await client.spotMarketBuy(symbol, qty);
    try {
      const oco = await client.spotOco(
        symbol,
        qty,
        roundStep(tp, filters.tickSize),
        roundStep(sl, filters.tickSize),
        roundStep(sl * 0.999, filters.tickSize)
      );
      const stopLeg = oco.orderReports?.find((o) => o.type === 'STOP_LOSS_LIMIT');
      const limitLeg = oco.orderReports?.find((o) => o.type === 'LIMIT_MAKER' || o.type === 'LIMIT');
      slOrderId = stopLeg?.orderId || null;
      tpOrderId = limitLeg?.orderId || null;
    } catch (err) {
      logger.warn('TRADE', `Spot OCO placement failed for ${symbol}, will manage TP/SL manually: ${err.message}`);
    }
  }

  const tradeId = database.createTrade({
    signal_id: signal.id,
    chat_id: user.chat_id,
    symbol,
    mode,
    side,
    entry_price: entry,
    qty,
    leverage,
    sl,
    tp,
    entry_order_id: String(entryOrder.orderId || ''),
    sl_order_id: slOrderId ? String(slOrderId) : null,
    tp_order_id: tpOrderId ? String(tpOrderId) : null,
  });

  logger.success('TRADE', `Trade #${tradeId} opened: ${symbol} ${direction} qty=${qty} lev=${leverage}x`, {
    entry,
    sl,
    tp,
  });

  notify(
    user.chat_id,
    `✅ *Trade Opened*\n\n*${symbol}* — ${direction}\nEntry: \`${entry}\`\nSL: \`${sl}\`\nTP: \`${tp}\`\nQty: \`${qty}\`\nLeverage: \`${leverage}x\`\nConfidence: \`${confidence}%\`\nRR: \`${rr}\`\nMode: ${mode}`
  );

  return true;
}

export async function closeTradeManually(tradeId, reason = 'MANUAL_CLOSE') {
  const trade = database.getTrade(tradeId);
  if (!trade || trade.status !== 'OPEN') throw new Error('Trade not open or not found');

  const apiRow = database.getApiKeys(trade.chat_id);
  const apiKey = decrypt(apiRow.api_key_enc);
  const apiSecret = decrypt(apiRow.api_secret_enc);
  const client = new BinanceClient({ apiKey, apiSecret, mode: trade.mode });
  const isFutures = trade.mode === MODES.FUTURES_TESTNET || trade.mode === MODES.FUTURES_REAL;

  const currentPrice = await client.price(trade.symbol);

  if (isFutures) {
    const closeSide = trade.side === 'BUY' ? 'SELL' : 'BUY';
    await client.futuresClosePosition(trade.symbol, closeSide, trade.qty);
    try {
      if (trade.sl_order_id) await client.cancelOrder(trade.symbol, trade.sl_order_id);
      if (trade.tp_order_id) await client.cancelOrder(trade.symbol, trade.tp_order_id);
    } catch {
      /* orders may already be filled/cancelled */
    }
  } else {
    await client.spotMarketSell(trade.symbol, trade.qty);
  }

  finalizeClosedTrade(trade, currentPrice, reason);
  return currentPrice;
}

export function finalizeClosedTrade(trade, closePrice, reason) {
  const direction = trade.side === 'BUY' ? 'LONG' : 'SHORT';
  const priceDiff = direction === 'LONG' ? closePrice - trade.entry_price : trade.entry_price - closePrice;
  const pnl = priceDiff * trade.qty * (trade.leverage || 1);
  const marginUsed = (trade.entry_price * trade.qty) / (trade.leverage || 1);
  const roi = marginUsed > 0 ? (pnl / marginUsed) * 100 : 0;

  database.closeTrade(trade.id, { close_price: closePrice, pnl, roi, close_reason: reason });
  database.recordTradeResult(trade.mode, pnl > 0, pnl > 0 ? pnl : 0, pnl < 0 ? pnl : 0);

  logger.info('TRADE', `Trade #${trade.id} closed (${reason}): PnL ${pnl.toFixed(2)} USDT, ROI ${roi.toFixed(2)}%`);

  notify(
    trade.chat_id,
    `🔒 *Trade Closed*\n\n*${trade.symbol}* — ${direction}\nClose Price: \`${closePrice}\`\nPnL: \`${pnl.toFixed(
      2
    )} USDT\`\nROI: \`${roi.toFixed(2)}%\`\nReason: ${reason}`
  );
}

export async function closeAllTradesForUser(chatId) {
  const trades = database.getOpenTradesForUser(chatId);
  let closed = 0;
  for (const trade of trades) {
    try {
      await closeTradeManually(trade.id, 'MANUAL_CLOSE_ALL');
      closed++;
    } catch (err) {
      logger.error('TRADE', `Failed closing trade #${trade.id}: ${err.message}`);
    }
  }
  return closed;
}

export async function moveTakeProfit(tradeId, newTp) {
  const trade = database.getTrade(tradeId);
  if (!trade || trade.status !== 'OPEN') throw new Error('Trade not open');
  const apiRow = database.getApiKeys(trade.chat_id);
  const apiKey = decrypt(apiRow.api_key_enc);
  const apiSecret = decrypt(apiRow.api_secret_enc);
  const client = new BinanceClient({ apiKey, apiSecret, mode: trade.mode });
  const isFutures = trade.mode === MODES.FUTURES_TESTNET || trade.mode === MODES.FUTURES_REAL;
  const closeSide = trade.side === 'BUY' ? 'SELL' : 'BUY';

  if (isFutures) {
    if (trade.tp_order_id) {
      try {
        await client.cancelOrder(trade.symbol, trade.tp_order_id);
      } catch {
        /* ignore */
      }
    }
    const order = await client.futuresTakeProfitMarket(trade.symbol, closeSide, newTp);
    database.rawConnection().prepare('UPDATE trades SET tp = ?, tp_order_id = ? WHERE id = ?').run(
      newTp,
      String(order.orderId),
      tradeId
    );
  } else {
    database.rawConnection().prepare('UPDATE trades SET tp = ? WHERE id = ?').run(newTp, tradeId);
  }
  logger.info('TRADE', `Trade #${tradeId} TP moved to ${newTp}`);
}

export async function moveStopLoss(tradeId, newSl) {
  const trade = database.getTrade(tradeId);
  if (!trade || trade.status !== 'OPEN') throw new Error('Trade not open');
  const apiRow = database.getApiKeys(trade.chat_id);
  const apiKey = decrypt(apiRow.api_key_enc);
  const apiSecret = decrypt(apiRow.api_secret_enc);
  const client = new BinanceClient({ apiKey, apiSecret, mode: trade.mode });
  const isFutures = trade.mode === MODES.FUTURES_TESTNET || trade.mode === MODES.FUTURES_REAL;
  const closeSide = trade.side === 'BUY' ? 'SELL' : 'BUY';

  if (isFutures) {
    if (trade.sl_order_id) {
      try {
        await client.cancelOrder(trade.symbol, trade.sl_order_id);
      } catch {
        /* ignore */
      }
    }
    const order = await client.futuresStopMarket(trade.symbol, closeSide, newSl);
    database.rawConnection().prepare('UPDATE trades SET sl = ?, sl_order_id = ? WHERE id = ?').run(
      newSl,
      String(order.orderId),
      tradeId
    );
  } else {
    database.rawConnection().prepare('UPDATE trades SET sl = ? WHERE id = ?').run(newSl, tradeId);
  }
  logger.info('TRADE', `Trade #${tradeId} SL moved to ${newSl}`);
}

/**
 * Called periodically by scheduler.js for every OPEN trade.
 * Handles: break-even shift, trailing stop, and detection of TP/SL fills
 * that happened directly on the exchange (so local DB stays in sync).
 */
export async function monitorTrade(trade) {
  const apiRow = database.getApiKeys(trade.chat_id);
  if (!apiRow) return;
  const apiKey = decrypt(apiRow.api_key_enc);
  const apiSecret = decrypt(apiRow.api_secret_enc);
  const client = new BinanceClient({ apiKey, apiSecret, mode: trade.mode });
  const isFutures = trade.mode === MODES.FUTURES_TESTNET || trade.mode === MODES.FUTURES_REAL;
  const direction = trade.side === 'BUY' ? 'LONG' : 'SHORT';

  let currentPrice;
  try {
    currentPrice = await client.price(trade.symbol);
  } catch (err) {
    logger.warn('TRADE', `Price fetch failed for ${trade.symbol}: ${err.message}`);
    return;
  }

  if (isFutures) {
    try {
      const pos = await client.positionRisk(trade.symbol);
      const amt = pos ? Number(pos.positionAmt) : 0;
      if (Math.abs(amt) < 1e-9) {
        const hitTp =
          direction === 'LONG' ? currentPrice >= trade.tp * 0.999 : currentPrice <= trade.tp * 1.001;
        finalizeClosedTrade(trade, currentPrice, hitTp ? 'TP_HIT' : 'SL_HIT');
        return;
      }
    } catch (err) {
      logger.warn('TRADE', `Position check failed for ${trade.symbol}: ${err.message}`);
    }
  } else {
    const hitTp = direction === 'LONG' && currentPrice >= trade.tp;
    const hitSl = direction === 'LONG' && currentPrice <= trade.sl;
    if (hitTp || hitSl) {
      finalizeClosedTrade(trade, currentPrice, hitTp ? 'TP_HIT' : 'SL_HIT');
      return;
    }
  }

  const risk = Math.abs(trade.entry_price - trade.sl);
  if (risk <= 0) return;
  const profitDistance = direction === 'LONG' ? currentPrice - trade.entry_price : trade.entry_price - currentPrice;
  const rMultiple = profitDistance / risk;

  if (!trade.break_even_applied && rMultiple >= CONFIG.BREAK_EVEN_TRIGGER_RR) {
    try {
      const newSl = trade.entry_price;
      if (isFutures) {
        const closeSide = trade.side === 'BUY' ? 'SELL' : 'BUY';
        if (trade.sl_order_id) {
          try {
            await client.cancelOrder(trade.symbol, trade.sl_order_id);
          } catch {
            /* ignore */
          }
        }
        const order = await client.futuresStopMarket(trade.symbol, closeSide, newSl);
        database.rawConnection().prepare('UPDATE trades SET sl_order_id = ? WHERE id = ?').run(String(order.orderId), trade.id);
      }
      database.updateTradeManagement(trade.id, { sl: newSl, trailing_active: trade.trailing_active, break_even_applied: true });
      logger.info('TRADE', `Trade #${trade.id} moved to break-even (${newSl})`);
      notify(trade.chat_id, `⚖️ *Break-even applied* on ${trade.symbol}. SL moved to entry (${newSl}).`);
      trade.sl = newSl;
      trade.break_even_applied = 1;
    } catch (err) {
      logger.warn('TRADE', `Break-even update failed for #${trade.id}: ${err.message}`);
    }
  }

  if (rMultiple >= CONFIG.TRAILING_ACTIVATION_RR) {
    const atrEstimate = risk / 1.5;
    const trailDistance = atrEstimate * CONFIG.TRAILING_STEP_ATR_MULT;
    const candidateSl = direction === 'LONG' ? currentPrice - trailDistance : currentPrice + trailDistance;
    const improved = direction === 'LONG' ? candidateSl > trade.sl : candidateSl < trade.sl;

    if (improved) {
      try {
        if (isFutures) {
          const closeSide = trade.side === 'BUY' ? 'SELL' : 'BUY';
          if (trade.sl_order_id) {
            try {
              await client.cancelOrder(trade.symbol, trade.sl_order_id);
            } catch {
              /* ignore */
            }
          }
          const order = await client.futuresStopMarket(trade.symbol, closeSide, candidateSl);
          database.rawConnection().prepare('UPDATE trades SET sl_order_id = ? WHERE id = ?').run(String(order.orderId), trade.id);
        }
        database.updateTradeManagement(trade.id, { sl: candidateSl, trailing_active: true, break_even_applied: trade.break_even_applied });
        logger.info('TRADE', `Trade #${trade.id} trailing stop updated to ${candidateSl}`);
      } catch (err) {
        logger.warn('TRADE', `Trailing stop update failed for #${trade.id}: ${err.message}`);
      }
    }
  }
}
