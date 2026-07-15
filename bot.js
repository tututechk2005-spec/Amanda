import { Bot, session } from 'grammy';
import { BOT_TOKEN, ADMIN_CHAT_ID } from './config.js';
import logger from './logger.js';
import { notifyBus } from './utils.js';
import { registerTelegramHandlers } from './telegram.js';
import { registerAdminHandlers } from './admin.js';

export const bot = new Bot(BOT_TOKEN);

bot.use(
  session({
    initial: () => ({ step: null, tempApiKey: null }),
  })
);

registerTelegramHandlers(bot);
registerAdminHandlers(bot);

bot.catch((err) => {
  const ctx = err.ctx;
  logger.error('TELEGRAM', `Unhandled bot error for update ${ctx?.update?.update_id}: ${err.error?.message || err.message}`);
});

notifyBus.on('notify', ({ chatId, text }) => {
  bot.api.sendMessage(chatId, text, { parse_mode: 'Markdown' }).catch((err) => {
    logger.warn('TELEGRAM', `Failed to deliver notification to ${chatId}: ${err.message}`);
  });
});

export async function launchBot() {
  logger.success('SYSTEM', 'Telegram bot launching...');
  bot.start({
    onStart: () => {
      logger.success('SYSTEM', 'Telegram bot is now polling for updates');
      notifyBus.emit('notify', {
        chatId: ADMIN_CHAT_ID,
        text: '🤖 *Bot Started*\n\nThe Binance AI Auto Trading Bot is now online and scanning the market.',
      });
    },
  });
}
