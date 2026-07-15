import fs from 'fs';
import path from 'path';
import os from 'os';
import { InlineKeyboard, InputFile } from 'grammy';
import database from './database.js';
import logger, { logBus } from './logger.js';
import { ADMIN_CHAT_ID, ADMIN_MAX_TRADE_OPTIONS, MODES, CONFIG } from './config.js';
import { startAllScanners, stopAllScanners, restartAllScanners, getScanner } from './scanner.js';
import { isAdmin, safeEditOrReply } from './telegram.js';
import { bytesToMb, nowIso } from './utils.js';

const START_TIME = Date.now();
const BACKUP_DIR = path.resolve('./backups');
if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });

function guard(ctx) {
  return isAdmin(ctx.chat.id);
}

function adminHomeKeyboard() {
  return new InlineKeyboard()
    .text('📡 Live Logs', 'admin:logs')
    .text('🛰 Scanner Status', 'admin:scanner')
    .row()
    .text('📊 Running Trades', 'admin:trades')
    .text('👥 Users', 'admin:users')
    .row()
    .text('📈 Max Active Trades', 'admin:maxtrades')
    .text('🖥 System', 'admin:system')
    .row()
    .text('▶️ Start Scanner', 'admin:scanner:start')
    .text('⏹ Stop Scanner', 'admin:scanner:stop')
    .row()
    .text('🔁 Restart Scanner', 'admin:scanner:restart')
    .text('♻️ Restart Bot', 'admin:restartbot')
    .row()
    .text('💾 Backup Database', 'admin:backup')
    .text('📤 Export Logs', 'admin:exportlogs')
    .row()
    .text('📢 Broadcast', 'admin:broadcast')
    .row()
    .text('⬅️ Back', 'menu:home');
}

function formatUptime(ms) {
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${d}d ${h}h ${m}m ${sec}s`;
}

async function showAdminHome(ctx) {
  const totalUsers = database.countUsers();
  const connectedApis = database.countConnectedApis();
  const states = database.getAllScannerStates();
  const runningTrades = database.getOpenTrades().length;
  const dbSize = bytesToMb(database.getDbSizeBytes());

  let signalsToday = 0;
  for (const s of states) signalsToday += s.signals_today;

  const text =
    `🛠 *Admin Panel*\n\n` +
    `Total Users: *${totalUsers}*\n` +
    `Connected APIs: *${connectedApis}*\n` +
    `Running Trades: *${runningTrades}*\n` +
    `Signals Today: *${signalsToday}*\n` +
    `Database Size: *${dbSize} MB*\n` +
    `Bot Uptime: *${formatUptime(Date.now() - START_TIME)}*\n\n` +
    `Use the buttons below for full control.`;

  await safeEditOrReply(ctx, text, adminHomeKeyboard());
}

async function showLiveLogs(ctx) {
  const recent = logger.recent(20);
  let text = `📡 *Live Logs* (last 20)\n\n`;
  if (recent.length === 0) {
    text += '_No logs yet._';
  } else {
    for (const l of recent) {
      text += `\`${l.ts.slice(11, 19)}\` [${l.level}] [${l.category}] ${l.message}\n`;
    }
  }
  if (text.length > 3900) text = text.slice(0, 3900) + '\n...';
  await safeEditOrReply(ctx, text, new InlineKeyboard().text('🔄 Refresh', 'admin:logs').row().text('⬅️ Back', 'admin:home'));
}

async function showScannerDetail(ctx) {
  const states = database.getAllScannerStates();
  let text = `🛰 *Scanner Detail*\n\n`;
  for (const s of states) {
    text +=
      `*${s.mode}*\n` +
      `Status: ${s.status}\n` +
      `Pairs Scanned: ${s.pairs_scanned} / ${s.total_pairs}\n` +
      `Last Scan: ${s.last_scan_at || 'N/A'}\n` +
      `Last Full Cycle: ${s.last_full_cycle_at || 'N/A'}\n` +
      `Best Opportunity: ${s.best_symbol || 'N/A'} (${(s.best_score || 0).toFixed(1)}%)\n` +
      `Signals Today: ${s.signals_today}\n` +
      `Ignored Today: ${s.signals_ignored_today}\n` +
      `Duplicates Prevented: ${s.duplicates_prevented_today}\n\n`;
  }
  await safeEditOrReply(ctx, text, new InlineKeyboard().text('🔄 Refresh', 'admin:scanner').row().text('⬅️ Back', 'admin:home'));
}

async function showRunningTrades(ctx) {
  const trades = database.getOpenTrades();
  if (trades.length === 0) {
    await safeEditOrReply(ctx, '📊 *Running Trades*\n\nNo open trades currently.', new InlineKeyboard().text('⬅️ Back', 'admin:home'));
    return;
  }
  let text = `📊 *Running Trades* (${trades.length})\n\n`;
  for (const t of trades) {
    const direction = t.side === 'BUY' ? 'LONG' : 'SHORT';
    text += `#${t.id} *${t.symbol}* ${direction} — ${t.mode} — Entry ${t.entry_price}\n`;
  }
  await safeEditOrReply(ctx, text, new InlineKeyboard().text('🔄 Refresh', 'admin:trades').row().text('⬅️ Back', 'admin:home'));
}

async function showUsers(ctx) {
  const users = database.getAllUsers();
  let text = `👥 *Users* (${users.length})\n\n`;
  for (const u of users.slice(0, 30)) {
    const apiRow = database.getApiKeys(u.chat_id);
    text += `\`${u.chat_id}\` — ${u.mode} — API: ${apiRow ? (apiRow.verified ? '✅' : '⚠️') : '❌'}\n`;
  }
  if (users.length > 30) text += `\n_...and ${users.length - 30} more_`;
  await safeEditOrReply(ctx, text, new InlineKeyboard().text('⬅️ Back', 'admin:home'));
}

async function showSystem(ctx) {
  const mem = process.memoryUsage();
  const load = os.loadavg();
  const text =
    `🖥 *System*\n\n` +
    `CPU Load (1m/5m/15m): ${load.map((l) => l.toFixed(2)).join(' / ')}\n` +
    `Memory (RSS): ${bytesToMb(mem.rss)} MB\n` +
    `Heap Used: ${bytesToMb(mem.heapUsed)} MB\n` +
    `Database Size: ${bytesToMb(database.getDbSizeBytes())} MB\n` +
    `Bot Uptime: ${formatUptime(Date.now() - START_TIME)}\n` +
    `Node Version: ${process.version}`;
  await safeEditOrReply(ctx, text, new InlineKeyboard().text('🔄 Refresh', 'admin:system').row().text('⬅️ Back', 'admin:home'));
}

function maxTradesModeKeyboard() {
  return new InlineKeyboard()
    .text('💰 Spot', 'admin:maxtrades:mode:SPOT')
    .row()
    .text('🧪 Futures Testnet', 'admin:maxtrades:mode:FUTURES_TESTNET')
    .row()
    .text('🔥 Futures Real', 'admin:maxtrades:mode:FUTURES_REAL')
    .row()
    .text('⬅️ Back', 'admin:home');
}

async function showMaxTradesMenu(ctx) {
  let text = `📈 *Max Active Trades*\n\nCurrent limits:\n\n`;
  for (const mode of Object.values(MODES)) {
    const val = database.getMaxActiveTrades(mode);
    const display = val === null ? CONFIG.DEFAULT_MAX_ACTIVE_TRADES : val === Infinity ? 'Unlimited' : val;
    const openCount = database.countOpenTrades(mode);
    text += `*${mode}*: ${display} (currently ${openCount} open)\n`;
  }
  text += `\nSelect a mode to change its limit:`;
  await safeEditOrReply(ctx, text, maxTradesModeKeyboard());
}

function maxTradesValueKeyboard(mode) {
  const kb = new InlineKeyboard();
  for (const val of ADMIN_MAX_TRADE_OPTIONS) {
    const label = val === 0 ? 'Unlimited' : String(val);
    kb.text(label, `admin:maxtrades:set:${mode}:${val}`).row();
  }
  kb.text('⬅️ Back', 'admin:maxtrades');
  return kb;
}

async function showMaxTradesValues(ctx, mode) {
  const current = database.getMaxActiveTrades(mode);
  const display = current === null ? CONFIG.DEFAULT_MAX_ACTIVE_TRADES : current === Infinity ? 'Unlimited' : current;
  await safeEditOrReply(
    ctx,
    `📈 *Max Active Trades — ${mode}*\n\nCurrent: *${display}*\n\nChoose a new limit:`,
    maxTradesValueKeyboard(mode)
  );
}

async function setMaxTrades(ctx, mode, value) {
  const current = database.getMaxActiveTrades(mode);
  const currentDisplay = current === null ? CONFIG.DEFAULT_MAX_ACTIVE_TRADES : current === Infinity ? 'Unlimited' : current;
  const newDisplay = value === 0 ? 'Unlimited' : value;

  database.setMaxActiveTrades(mode, value);
  logger.success('ADMIN', `[ADMIN] Max Active Trades changed from ${currentDisplay} to ${newDisplay} (${mode})`);

  await ctx.answerCallbackQuery({ text: `Max active trades for ${mode} set to ${newDisplay}` });
  await showMaxTradesMenu(ctx);
}

async function doBackup(ctx) {
  const filename = `backup-${nowIso().replace(/[:.]/g, '-')}.sqlite`;
  const destPath = path.join(BACKUP_DIR, filename);
  try {
    database.vacuumBackup(destPath);
    logger.success('ADMIN', `Database backup created: ${filename}`);
    await ctx.replyWithDocument(new InputFile(destPath), { caption: `💾 Database backup: ${filename}` });
  } catch (err) {
    logger.error('ADMIN', `Database backup failed: ${err.message}`);
    await ctx.reply(`❌ Backup failed: ${err.message}`);
  }
}

async function doExportLogs(ctx) {
  const today = new Date();
  const name = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}.log`;
  const logPath = path.resolve('./logs', name);
  if (!fs.existsSync(logPath)) {
    await ctx.reply('⚠️ No log file found for today yet.');
    return;
  }
  await ctx.replyWithDocument(new InputFile(logPath), { caption: `📤 Logs export: ${name}` });
}

async function doExportDatabase(ctx) {
  const dbPath = path.resolve('./database.sqlite');
  await ctx.replyWithDocument(new InputFile(dbPath), { caption: '📤 Live database export' });
}

export function registerAdminHandlers(bot) {
  bot.command('admin', async (ctx) => {
    if (!guard(ctx)) return;
    await showAdminHome(ctx);
  });

  bot.callbackQuery('admin:home', async (ctx) => {
    await ctx.answerCallbackQuery();
    if (!guard(ctx)) return;
    await showAdminHome(ctx);
  });

  bot.callbackQuery('admin:logs', async (ctx) => {
    await ctx.answerCallbackQuery();
    if (!guard(ctx)) return;
    await showLiveLogs(ctx);
  });

  bot.callbackQuery('admin:scanner', async (ctx) => {
    await ctx.answerCallbackQuery();
    if (!guard(ctx)) return;
    await showScannerDetail(ctx);
  });

  bot.callbackQuery('admin:trades', async (ctx) => {
    await ctx.answerCallbackQuery();
    if (!guard(ctx)) return;
    await showRunningTrades(ctx);
  });

  bot.callbackQuery('admin:users', async (ctx) => {
    await ctx.answerCallbackQuery();
    if (!guard(ctx)) return;
    await showUsers(ctx);
  });

  bot.callbackQuery('admin:system', async (ctx) => {
    await ctx.answerCallbackQuery();
    if (!guard(ctx)) return;
    await showSystem(ctx);
  });

  bot.callbackQuery('admin:maxtrades', async (ctx) => {
    await ctx.answerCallbackQuery();
    if (!guard(ctx)) return;
    await showMaxTradesMenu(ctx);
  });

  bot.callbackQuery(/^admin:maxtrades:mode:(.+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    if (!guard(ctx)) return;
    await showMaxTradesValues(ctx, ctx.match[1]);
  });

  bot.callbackQuery(/^admin:maxtrades:set:(.+):(\d+)$/, async (ctx) => {
    if (!guard(ctx)) return ctx.answerCallbackQuery();
    await setMaxTrades(ctx, ctx.match[1], Number(ctx.match[2]));
  });

  bot.callbackQuery('admin:scanner:start', async (ctx) => {
    await ctx.answerCallbackQuery({ text: 'Starting scanner...' });
    if (!guard(ctx)) return;
    startAllScanners();
    await showAdminHome(ctx);
  });

  bot.callbackQuery('admin:scanner:stop', async (ctx) => {
    await ctx.answerCallbackQuery({ text: 'Stopping scanner...' });
    if (!guard(ctx)) return;
    stopAllScanners();
    await showAdminHome(ctx);
  });

  bot.callbackQuery('admin:scanner:restart', async (ctx) => {
    await ctx.answerCallbackQuery({ text: 'Restarting scanner...' });
    if (!guard(ctx)) return;
    restartAllScanners();
    await showAdminHome(ctx);
  });

  bot.callbackQuery('admin:restartbot', async (ctx) => {
    await ctx.answerCallbackQuery({ text: 'Restarting bot process...' });
    if (!guard(ctx)) return;
    logger.warn('ADMIN', 'Admin triggered full bot restart');
    await ctx.reply('♻️ Restarting bot process now...');
    setTimeout(() => process.exit(0), 500); // process manager (pm2/docker/systemd) should auto-restart
  });

  bot.callbackQuery('admin:backup', async (ctx) => {
    await ctx.answerCallbackQuery({ text: 'Creating backup...' });
    if (!guard(ctx)) return;
    await doBackup(ctx);
  });

  bot.callbackQuery('admin:exportlogs', async (ctx) => {
    await ctx.answerCallbackQuery({ text: 'Exporting logs...' });
    if (!guard(ctx)) return;
    await doExportLogs(ctx);
  });

  bot.callbackQuery('admin:exportdb', async (ctx) => {
    await ctx.answerCallbackQuery({ text: 'Exporting database...' });
    if (!guard(ctx)) return;
    await doExportDatabase(ctx);
  });

  bot.callbackQuery('admin:broadcast', async (ctx) => {
    await ctx.answerCallbackQuery();
    if (!guard(ctx)) return;
    ctx.session.step = 'AWAITING_BROADCAST';
    await ctx.reply('📢 Send the message you want to broadcast to all users:');
  });

  bot.on('message:text', async (ctx, next) => {
    if (ctx.session.step === 'AWAITING_BROADCAST' && guard(ctx)) {
      ctx.session.step = null;
      const users = database.getAllUsers();
      let sent = 0;
      for (const u of users) {
        try {
          await ctx.api.sendMessage(u.chat_id, `📢 *Announcement*\n\n${ctx.message.text}`, { parse_mode: 'Markdown' });
          sent++;
        } catch (err) {
          logger.warn('ADMIN', `Broadcast failed to ${u.chat_id}: ${err.message}`);
        }
      }
      logger.success('ADMIN', `Broadcast sent to ${sent}/${users.length} users`);
      await ctx.reply(`✅ Broadcast sent to ${sent}/${users.length} users.`);
      return;
    }
    return next();
  });

  logBus.on('log', (entry) => {
    if (entry.level === 'ERROR') {
      bot.api.sendMessage(ADMIN_CHAT_ID, `🚨 *Error*: [${entry.category}] ${entry.message}`, { parse_mode: 'Markdown' }).catch(() => {});
    }
  });
}
