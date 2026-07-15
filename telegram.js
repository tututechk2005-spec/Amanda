import { InlineKeyboard } from 'grammy';
import database from './database.js';
import logger from './logger.js';
import { encrypt, decrypt, maskKey, isValidBinanceKey, fmtPrice, fmtUsd, fmtPct, bytesToMb } from './utils.js';
import { verifyApiKeys, BinanceClient } from './binance.js';
import { MODES, ADMIN_CHAT_ID, CONFIG } from './config.js';
import { closeTradeManually, closeAllTradesForUser, moveTakeProfit, moveStopLoss } from './trade.js';

const MODE_LABELS = {
  [MODES.SPOT]: '💰 Spot',
  [MODES.FUTURES_TESTNET]: '🧪 Futures Testnet',
  [MODES.FUTURES_REAL]: '🔥 Futures Real',
};

export function isAdmin(chatId) {
  return String(chatId) === String(ADMIN_CHAT_ID);
}

function mainMenuKeyboard(chatId) {
  const kb = new InlineKeyboard()
    .text('🏠 Home', 'menu:home')
    .text('💵 Balance', 'menu:balance')
    .row()
    .text('📊 Trade', 'menu:trade')
    .text('🛰 Scanner', 'menu:scanner')
    .row()
    .text('📡 Signals', 'menu:signals')
    .text('📜 History', 'menu:history')
    .row()
    .text('📈 Statistics', 'menu:stats')
    .text('🔐 API', 'menu:api')
    .row()
    .text('⚙️ Settings', 'menu:settings')
    .text('👤 Profile', 'menu:profile')
    .row();
  if (isAdmin(chatId)) {
    kb.text('🛠 Admin Panel', 'admin:home').row();
  }
  return kb;
}

function homeText(user) {
  return (
    `🤖 *Binance AI Auto Trading Bot*\n\n` +
    `Welcome${user?.username ? `, ${user.username}` : ''}!\n\n` +
    `Current Mode: *${MODE_LABELS[user?.mode] || user?.mode}*\n` +
    `Auto-Trade: *${user?.auto_trade ? 'ON ✅' : 'OFF ⛔'}*\n\n` +
    `Use the menu below to manage your account, view live signals, control open trades, and monitor performance.`
  );
}

async function safeEditOrReply(ctx, text, keyboard) {
  try {
    await ctx.editMessageText(text, { reply_markup: keyboard, parse_mode: 'Markdown' });
  } catch {
    await ctx.reply(text, { reply_markup: keyboard, parse_mode: 'Markdown' });
  }
}

// ============================================================
// API management
// ============================================================

function apiMenuKeyboard() {
  return new InlineKeyboard()
    .text('🔐 Connect API', 'api:connect')
    .text('🔄 Update API', 'api:connect')
    .row()
    .text('❌ Remove API', 'api:remove')
    .text('✅ Check API', 'api:check')
    .row()
    .text('⬅️ Back', 'menu:home');
}

async function showApiMenu(ctx) {
  const chatId = ctx.chat.id;
  const row = database.getApiKeys(chatId);
  const status = row ? (row.verified ? '✅ Connected & Verified' : '⚠️ Saved but not verified') : '❌ Not connected';
  const text =
    `🔐 *API Management*\n\n` +
    `Status: ${status}\n\n` +
    `Your API keys are encrypted with AES-256-GCM before being stored. Your Secret Key is never shown again after saving.\n\n` +
    `Choose an action:`;
  await safeEditOrReply(ctx, text, apiMenuKeyboard());
}

async function beginConnectApi(ctx) {
  ctx.session.step = 'AWAITING_API_KEY';
  await ctx.reply(
    '🔐 Please send your Binance *API Key* now.\n\n(You can generate one at binance.com → API Management)',
    { parse_mode: 'Markdown' }
  );
}

async function handleApiKeyInput(ctx) {
  const key = ctx.message.text.trim();
  if (!isValidBinanceKey(key)) {
    await ctx.reply('⚠️ That does not look like a valid API key. Please send a valid Binance API Key.');
    return;
  }
  ctx.session.tempApiKey = key;
  ctx.session.step = 'AWAITING_API_SECRET';
  await ctx.reply('🔑 Now please send your Binance *Secret Key*.', { parse_mode: 'Markdown' });
}

async function handleApiSecretInput(ctx) {
  const secret = ctx.message.text.trim();
  if (!isValidBinanceKey(secret)) {
    await ctx.reply('⚠️ That does not look like a valid Secret Key. Please send a valid Binance Secret Key.');
    return;
  }
  const chatId = ctx.chat.id;
  const apiKey = ctx.session.tempApiKey;
  ctx.session.tempApiKey = null;
  ctx.session.step = null;

  database.saveApiKeys(chatId, encrypt(apiKey), encrypt(secret));
  logger.info('API', `API keys saved for chat ${chatId} (pending verification)`);

  await ctx.reply('🔎 Verifying your API keys with Binance, please wait...');

  const user = database.getUser(chatId);
  const mode = user?.mode || MODES.FUTURES_TESTNET;
  const result = await verifyApiKeys(apiKey, secret, mode);

  if (result.ok) {
    database.setApiVerified(chatId, true);
    logger.success('API', `API verified for chat ${chatId} in mode ${mode}`);
    await ctx.reply(
      `✅ *API Connected & Verified!*\n\nMode: ${MODE_LABELS[mode]}\nKey: \`${maskKey(apiKey)}\`\n\nAuto trading is now active for your account.`,
      { parse_mode: 'Markdown', reply_markup: mainMenuKeyboard(chatId) }
    );
  } else {
    database.setApiVerified(chatId, false);
    logger.warn('API', `API verification failed for chat ${chatId}: ${result.error}`);
    await ctx.reply(
      `❌ *API Verification Failed*\n\nReason: ${result.error}\n\nPlease double-check your keys and permissions (Enable Reading + Enable Spot/Futures Trading), then try again via 🔄 Update API.`,
      { parse_mode: 'Markdown', reply_markup: apiMenuKeyboard() }
    );
  }
}

async function removeApi(ctx) {
  const chatId = ctx.chat.id;
  database.removeApiKeys(chatId);
  logger.info('API', `API keys removed for chat ${chatId}`);
  await safeEditOrReply(ctx, '🗑 Your API keys have been removed.', apiMenuKeyboard());
}

async function checkApi(ctx) {
  const chatId = ctx.chat.id;
  const row = database.getApiKeys(chatId);
  if (!row) {
    await safeEditOrReply(ctx, '❌ No API keys connected yet. Tap 🔐 Connect API to get started.', apiMenuKeyboard());
    return;
  }
  const user = database.getUser(chatId);
  const apiKey = decrypt(row.api_key_enc);
  const apiSecret = decrypt(row.api_secret_enc);
  const result = await verifyApiKeys(apiKey, apiSecret, user.mode);
  database.setApiVerified(chatId, result.ok);
  const text = result.ok
    ? `✅ *API is valid and working* for mode ${MODE_LABELS[user.mode]}.`
    : `❌ *API check failed*: ${result.error}`;
  await safeEditOrReply(ctx, text, apiMenuKeyboard());
}

// ============================================================
// Settings (mode / auto-trade)
// ============================================================

function settingsKeyboard(user) {
  return new InlineKeyboard()
    .text(`${user.mode === MODES.SPOT ? '✅ ' : ''}💰 Spot`, 'settings:mode:SPOT')
    .row()
    .text(`${user.mode === MODES.FUTURES_TESTNET ? '✅ ' : ''}🧪 Futures Testnet`, 'settings:mode:FUTURES_TESTNET')
    .row()
    .text(`${user.mode === MODES.FUTURES_REAL ? '✅ ' : ''}🔥 Futures Real`, 'settings:mode:FUTURES_REAL')
    .row()
    .text(user.auto_trade ? '⛔ Turn Auto-Trade OFF' : '✅ Turn Auto-Trade ON', 'settings:autotrade:toggle')
    .row()
    .text('⬅️ Back', 'menu:home');
}

async function showSettings(ctx) {
  const chatId = ctx.chat.id;
  const user = database.getUser(chatId);
  const text =
    `⚙️ *Settings*\n\n` +
    `Select your trading mode. Each mode requires its own verified API connection.\n\n` +
    `Current mode: *${MODE_LABELS[user.mode]}*\n` +
    `Auto-Trade: *${user.auto_trade ? 'ON' : 'OFF'}*`;
  await safeEditOrReply(ctx, text, settingsKeyboard(user));
}

// ============================================================
// Balance
// ============================================================

async function showBalance(ctx) {
  const chatId = ctx.chat.id;
  const user = database.getUser(chatId);
  const row = database.getApiKeys(chatId);
  if (!row || !row.verified) {
    await safeEditOrReply(
      ctx,
      '⚠️ Connect and verify your API key first (🔐 API menu) to view your balance.',
      mainMenuKeyboard(chatId)
    );
    return;
  }
  try {
    const client = new BinanceClient({ apiKey: decrypt(row.api_key_enc), apiSecret: decrypt(row.api_secret_enc), mode: user.mode });
    const balance = await client.availableBalance('USDT');
    const openTrades = database.getOpenTradesForUser(chatId);
    const text =
      `💵 *Balance* (${MODE_LABELS[user.mode]})\n\n` +
      `Available: *${fmtPrice(balance)} USDT*\n` +
      `Open Trades: *${openTrades.length}*`;
    await safeEditOrReply(ctx, text, mainMenuKeyboard(chatId));
  } catch (err) {
    await safeEditOrReply(ctx, `❌ Failed to fetch balance: ${err.message}`, mainMenuKeyboard(chatId));
  }
}

// ============================================================
// Trade management
// ============================================================

function tradeCardText(trade, currentPrice) {
  const direction = trade.side === 'BUY' ? 'LONG' : 'SHORT';
  const priceDiff = direction === 'LONG' ? currentPrice - trade.entry_price : trade.entry_price - currentPrice;
  const pnl = priceDiff * trade.qty * (trade.leverage || 1);
  const marginUsed = (trade.entry_price * trade.qty) / (trade.leverage || 1);
  const roi = marginUsed > 0 ? (pnl / marginUsed) * 100 : 0;

  return (
    `*${trade.symbol}* — ${direction} (#${trade.id})\n` +
    `Entry: \`${fmtPrice(trade.entry_price)}\`  Current: \`${fmtPrice(currentPrice)}\`\n` +
    `SL: \`${fmtPrice(trade.sl)}\`  TP: \`${fmtPrice(trade.tp)}\`\n` +
    `Qty: \`${trade.qty}\`  Leverage: \`${trade.leverage}x\`\n` +
    `PNL: *${fmtUsd(pnl)}*  ROI: *${fmtPct(roi)}*\n`
  );
}

async function showOpenTrades(ctx) {
  const chatId = ctx.chat.id;
  const user = database.getUser(chatId);
  const trades = database.getOpenTradesForUser(chatId);

  if (trades.length === 0) {
    await safeEditOrReply(ctx, '📊 *Open Trades*\n\nYou have no open trades right now.', mainMenuKeyboard(chatId));
    return;
  }

  const row = database.getApiKeys(chatId);
  let client = null;
  if (row) {
    client = new BinanceClient({ apiKey: decrypt(row.api_key_enc), apiSecret: decrypt(row.api_secret_enc), mode: user.mode });
  }

  let text = `📊 *Open Trades* (${trades.length})\n\n`;
  const kb = new InlineKeyboard();

  for (const trade of trades) {
    let currentPrice = trade.entry_price;
    try {
      if (client) currentPrice = await client.price(trade.symbol);
    } catch {
      /* keep entry price as fallback */
    }
    text += tradeCardText(trade, currentPrice) + '\n';
    kb.text(`Close #${trade.id}`, `trade:close:${trade.id}`).row();
    kb.text(`Move TP #${trade.id}`, `trade:movetp:${trade.id}`).text(`Move SL #${trade.id}`, `trade:movesl:${trade.id}`).row();
  }

  kb.text('❌ Close All', 'trade:closeall').text('🔄 Refresh', 'menu:trade').row();
  kb.text('⬅️ Back', 'menu:home');

  await safeEditOrReply(ctx, text, kb);
}

async function handleCloseTrade(ctx, tradeId) {
  await ctx.answerCallbackQuery({ text: 'Closing trade...' });
  try {
    await closeTradeManually(tradeId);
    await ctx.reply(`✅ Trade #${tradeId} closed.`);
  } catch (err) {
    await ctx.reply(`❌ Failed to close trade #${tradeId}: ${err.message}`);
  }
  await showOpenTrades(ctx);
}

async function handleCloseAll(ctx) {
  await ctx.answerCallbackQuery({ text: 'Closing all trades...' });
  const chatId = ctx.chat.id;
  const closed = await closeAllTradesForUser(chatId);
  await ctx.reply(`✅ Closed ${closed} trade(s).`);
  await showOpenTrades(ctx);
}

// ============================================================
// History & Statistics
// ============================================================

async function showHistory(ctx) {
  const chatId = ctx.chat.id;
  const trades = database.getClosedTradesForUser(chatId, 15);
  if (trades.length === 0) {
    await safeEditOrReply(ctx, '📜 *Trade History*\n\nNo closed trades yet.', mainMenuKeyboard(chatId));
    return;
  }
  let text = `📜 *Trade History* (last ${trades.length})\n\n`;
  for (const t of trades) {
    const direction = t.side === 'BUY' ? 'LONG' : 'SHORT';
    text += `*${t.symbol}* ${direction} — PNL: ${fmtUsd(t.pnl)} (${fmtPct(t.roi)}) — ${t.close_reason}\n`;
  }
  await safeEditOrReply(ctx, text, mainMenuKeyboard(chatId));
}

async function showStats(ctx) {
  const all = database.getAllTimeStats();
  const totalTrades = all.total_trades || 0;
  const wins = all.wins || 0;
  const losses = all.losses || 0;
  const winRate = totalTrades > 0 ? (wins / totalTrades) * 100 : 0;
  const openTrades = database.getOpenTrades().length;

  const text =
    `📈 *Statistics*\n\n` +
    `Total Trades: *${totalTrades}*\n` +
    `Running: *${openTrades}*\n` +
    `Closed: *${totalTrades}*\n` +
    `Win Rate: *${winRate.toFixed(1)}%*\n` +
    `Total Profit: *${fmtUsd(all.total_profit || 0)}*\n` +
    `Total Loss: *${fmtUsd(all.total_loss || 0)}*\n` +
    `Net PNL: *${fmtUsd((all.total_profit || 0) + (all.total_loss || 0))}*`;

  await safeEditOrReply(ctx, text, mainMenuKeyboard(ctx.chat.id));
}

async function showSignals(ctx) {
  const signals = database.getRecentSignals(10);
  if (signals.length === 0) {
    await safeEditOrReply(ctx, '📡 *Recent Signals*\n\nNo signals yet. The scanner is still searching for high-probability setups.', mainMenuKeyboard(ctx.chat.id));
    return;
  }
  let text = `📡 *Recent Signals*\n\n`;
  for (const s of signals) {
    text += `*${s.symbol}* ${s.direction} — ${s.confidence}% conf, RR ${s.rr} — _${s.status}_\n`;
  }
  await safeEditOrReply(ctx, text, mainMenuKeyboard(ctx.chat.id));
}

async function showScannerStatus(ctx) {
  const states = database.getAllScannerStates();
  let text = `🛰 *Scanner Status*\n\n`;
  for (const s of states) {
    text += (
      `*${MODE_LABELS[s.mode] || s.mode}*: ${s.status}\n` +
      `Pairs scanned: ${s.pairs_scanned} / ${s.total_pairs}\n` +
      `Last scan: ${s.last_scan_at || 'N/A'}\n` +
      `Best opportunity: ${s.best_symbol || 'N/A'} (${(s.best_score || 0).toFixed(0)}%)\n\n`
    );
  }
  await safeEditOrReply(ctx, text, mainMenuKeyboard(ctx.chat.id));
}

async function showProfile(ctx) {
  const chatId = ctx.chat.id;
  const user = database.getUser(chatId);
  const apiRow = database.getApiKeys(chatId);
  const text =
    `👤 *Profile*\n\n` +
    `Chat ID: \`${chatId}\`\n` +
    `Mode: *${MODE_LABELS[user.mode]}*\n` +
    `Auto-Trade: *${user.auto_trade ? 'ON' : 'OFF'}*\n` +
    `API Status: *${apiRow ? (apiRow.verified ? 'Verified ✅' : 'Unverified ⚠️') : 'Not connected ❌'}*\n` +
    `Member since: ${user.created_at}`;
  await safeEditOrReply(ctx, text, mainMenuKeyboard(chatId));
}

// ============================================================
// Registration
// ============================================================

export function registerTelegramHandlers(bot) {
  bot.command('start', async (ctx) => {
    const user = database.upsertUser(ctx.chat.id, ctx.from?.username || ctx.from?.first_name);
    logger.info('SYSTEM', `User started bot: ${ctx.chat.id} (${user.username || 'unknown'})`);
    await ctx.reply(homeText(user), { parse_mode: 'Markdown', reply_markup: mainMenuKeyboard(ctx.chat.id) });
  });

  bot.callbackQuery('menu:home', async (ctx) => {
    await ctx.answerCallbackQuery();
    const user = database.getUser(ctx.chat.id) || database.upsertUser(ctx.chat.id, ctx.from?.username);
    await safeEditOrReply(ctx, homeText(user), mainMenuKeyboard(ctx.chat.id));
  });

  bot.callbackQuery('menu:balance', async (ctx) => {
    await ctx.answerCallbackQuery();
    await showBalance(ctx);
  });

  bot.callbackQuery('menu:trade', async (ctx) => {
    await ctx.answerCallbackQuery();
    await showOpenTrades(ctx);
  });

  bot.callbackQuery('menu:scanner', async (ctx) => {
    await ctx.answerCallbackQuery();
    await showScannerStatus(ctx);
  });

  bot.callbackQuery('menu:signals', async (ctx) => {
    await ctx.answerCallbackQuery();
    await showSignals(ctx);
  });

  bot.callbackQuery('menu:history', async (ctx) => {
    await ctx.answerCallbackQuery();
    await showHistory(ctx);
  });

  bot.callbackQuery('menu:stats', async (ctx) => {
    await ctx.answerCallbackQuery();
    await showStats(ctx);
  });

  bot.callbackQuery('menu:api', async (ctx) => {
    await ctx.answerCallbackQuery();
    await showApiMenu(ctx);
  });

  bot.callbackQuery('menu:settings', async (ctx) => {
    await ctx.answerCallbackQuery();
    await showSettings(ctx);
  });

  bot.callbackQuery('menu:profile', async (ctx) => {
    await ctx.answerCallbackQuery();
    await showProfile(ctx);
  });

  bot.callbackQuery('api:connect', async (ctx) => {
    await ctx.answerCallbackQuery();
    await beginConnectApi(ctx);
  });

  bot.callbackQuery('api:remove', async (ctx) => {
    await ctx.answerCallbackQuery();
    await removeApi(ctx);
  });

  bot.callbackQuery('api:check', async (ctx) => {
    await ctx.answerCallbackQuery({ text: 'Checking...' });
    await checkApi(ctx);
  });

  bot.callbackQuery(/^settings:mode:(.+)$/, async (ctx) => {
    const mode = ctx.match[1];
    await ctx.answerCallbackQuery({ text: `Mode set to ${mode}` });
    database.setUserMode(ctx.chat.id, mode);
    database.setApiVerified(ctx.chat.id, false);
    logger.info('SYSTEM', `User ${ctx.chat.id} switched mode to ${mode}`);
    await showSettings(ctx);
  });

  bot.callbackQuery('settings:autotrade:toggle', async (ctx) => {
    const user = database.getUser(ctx.chat.id);
    database.setAutoTrade(ctx.chat.id, !user.auto_trade);
    await ctx.answerCallbackQuery({ text: `Auto-Trade ${!user.auto_trade ? 'enabled' : 'disabled'}` });
    await showSettings(ctx);
  });

  bot.callbackQuery(/^trade:close:(\d+)$/, async (ctx) => {
    await handleCloseTrade(ctx, Number(ctx.match[1]));
  });

  bot.callbackQuery('trade:closeall', async (ctx) => {
    await handleCloseAll(ctx);
  });

  bot.callbackQuery(/^trade:movetp:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    ctx.session.step = `AWAITING_NEW_TP:${ctx.match[1]}`;
    await ctx.reply(`Send the new Take Profit price for trade #${ctx.match[1]}:`);
  });

  bot.callbackQuery(/^trade:movesl:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    ctx.session.step = `AWAITING_NEW_SL:${ctx.match[1]}`;
    await ctx.reply(`Send the new Stop Loss price for trade #${ctx.match[1]}:`);
  });

  // Text input router (handles multi-step conversations)
  bot.on('message:text', async (ctx, next) => {
    const step = ctx.session.step;
    if (!step) return next();

    if (step === 'AWAITING_API_KEY') return handleApiKeyInput(ctx);
    if (step === 'AWAITING_API_SECRET') return handleApiSecretInput(ctx);

    if (step.startsWith('AWAITING_NEW_TP:')) {
      const tradeId = Number(step.split(':')[1]);
      const value = Number(ctx.message.text.trim());
      ctx.session.step = null;
      if (Number.isNaN(value) || value <= 0) return ctx.reply('⚠️ Invalid price.');
      try {
        await moveTakeProfit(tradeId, value);
        await ctx.reply(`✅ TP for trade #${tradeId} updated to ${value}`);
      } catch (err) {
        await ctx.reply(`❌ Failed to update TP: ${err.message}`);
      }
      return;
    }

    if (step.startsWith('AWAITING_NEW_SL:')) {
      const tradeId = Number(step.split(':')[1]);
      const value = Number(ctx.message.text.trim());
      ctx.session.step = null;
      if (Number.isNaN(value) || value <= 0) return ctx.reply('⚠️ Invalid price.');
      try {
        await moveStopLoss(tradeId, value);
        await ctx.reply(`✅ SL for trade #${tradeId} updated to ${value}`);
      } catch (err) {
        await ctx.reply(`❌ Failed to update SL: ${err.message}`);
      }
      return;
    }

    return next();
  });
}

export { mainMenuKeyboard, safeEditOrReply, MODE_LABELS };
