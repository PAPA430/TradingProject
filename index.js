require('dotenv').config();
const TelegramBot = require('node-telegram-bot-api');

// --- ПОДКЛЮЧЕНИЯ ---
require('./src/config/db'); // 1. База
const { createUser, findUserByTelegramId, deleteUser, updateLastActive } = require('./src/models/user');
const { encrypt } = require('./src/services/encryption'); // 3. Шифрование
const { getBalance, getOpenPositions } = require('./src/services/bybit'); // 4. Биржа
const { decrypt } = require('./src/services/encryption');


// 👇 НОВОЕ: Подключаем Риск-менеджер
const riskManager = require('./src/services/riskManager');
const cleaner = require('./src/services/cleaner'); //

// --- НАСТРОЙКИ ---
const userStates = {};
const CHAT_ID = process.env.CHAT_ID;
const ADMIN_ID = Number(process.env.ADMIN_ID);

// === TELEGRAM BOT ===
const bot = new TelegramBot(process.env.BOT_TOKEN, {
  polling: { interval: 3000, autoStart: true, params: { timeout: 10 } }
});

bot.on('polling_error', (err) => console.error('⚠️ Polling:', err.message));
console.log('🚀 Бот запускается...');

// --- ЗАПУСК РИСК-МЕНЕДЖЕРА ---
// Передаем бота и CHAT_ID, чтобы сервис мог слать уведомления
riskManager.startRiskMonitoring(bot, CHAT_ID);
cleaner.startCleaner(bot);

function isNumber(text) { return !isNaN(text) && Number(text) > 0; }
function isValidApiKey(text) { return /^[A-Za-z0-9_-]+$/.test(text); } // Твоя старая проверка

// 👇 ДИНАМИЧЕСКОЕ МЕНЮ
function getMainMenu(userId) {
    // Сравниваем ID того, кто пишет, с ID из .env
    const isAdmin = userId === ADMIN_ID;

    // 1. Базовые кнопки (их видят ВСЕ)
    const keyboard = [
        ['💰 Баланс', '📊 Позиции'],
        ['🛡 Статус Риска', '🚪 Выйти'] // Кнопка "Выйти" теперь всегда здесь
    ];

    // 2. Дополнительные кнопки (только для АДМИНА)
    if (isAdmin) {
        // Добавляем новую строку снизу, вместо того чтобы затирать кнопку Выхода
        keyboard.push(['🔓 Разблок', '🛑 ПАНИКА']);
    }

    return {
        reply_markup: {
            keyboard: keyboard,
            resize_keyboard: true
        }
    };
}
// === /start ===
bot.onText(/\/start/, async (msg) => {
  const chatId = msg.chat.id;
  try {
      const user = await findUserByTelegramId(msg.from.id);
      if (user) {
        // 👇 ДОБАВЛЯЕМ mainMenu ЗДЕСЬ
        return bot.sendMessage(chatId, '✅ Ты уже в системе.', getMainMenu(msg.from.id));
      }
      
      // Если юзера нет, кнопок пока не даем (пусть вводит ключи)
      userStates[msg.from.id] = { step: 'WAIT_API_KEY', username: msg.from.username };
      bot.sendMessage(chatId, '👋 Привет! Введи API KEY от Bybit:', {
          reply_markup: { remove_keyboard: true } // Убираем старые кнопки, если были
      });
  } catch (err) {
      console.error(err);
      bot.sendMessage(chatId, '❌ Ошибка базы данных.');
  }
});

// Временная команда для отладки
bot.onText(/\/debug/, async (msg) => {
    try {
        const users = await require('./src/models/user').getAllActiveUsers();
        if (users.length === 0) {
            bot.sendMessage(msg.chat.id, "🐞 База данных пуста (или у юзеров нет ключей).");
        } else {
            const list = users.map(u => `${u.username} (ID: ${u.tg_id})`).join('\n');
            bot.sendMessage(msg.chat.id, `🐞 Нашел в базе:\n${list}`);
        }
    } catch (err) {
        bot.sendMessage(msg.chat.id, `Ошибка: ${err.message}`);
    }
});
// === РЕГИСТРАЦИЯ ===
function isValidApiKey(text) { return /^[A-Za-z0-9_-]+$/.test(text); }

bot.on('message', async (msg) => {
  const tgId = msg.from.id;
  const text = msg.text?.trim();
  
  // Игнорируем команды (/start) и тех, кто не в процессе регистрации
  if (!userStates[tgId] || !text || text.startsWith('/')) return;

  const state = userStates[tgId];

  // ШАГ 1: Ввод API KEY
  if (state.step === 'WAIT_API_KEY') {
    if (!isValidApiKey(text)) return bot.sendMessage(msg.chat.id, '❌ Неверный формат ключа.');
    
    state.apiKey = text;
    state.step = 'WAIT_API_SECRET';
    return bot.sendMessage(msg.chat.id, '🔐 Введи API SECRET:');
  }

  // ШАГ 2: Ввод API SECRET
  if (state.step === 'WAIT_API_SECRET') {
    if (!isValidApiKey(text)) return bot.sendMessage(msg.chat.id, '❌ Неверный формат секрета.');
    
    state.apiSecret = text;
    
    // 👇 ВОТ ЧЕГО НЕ ХВАТАЛО: Мы не сохраняем, а идем к следующему вопросу
    state.step = 'WAIT_RISK_COUNT';
    return bot.sendMessage(msg.chat.id, 
        '🛡 <b>Настройка Риска (1/2)</b>\n\n' +
        'Сколько убыточных сделок подряд допустить до блокировки?\n' +
        '_(Например: введи 3 или 5)_', 
        { parse_mode: 'HTML' }
    );
  }

  // ШАГ 3: Ввод КОЛИЧЕСТВА УБЫТОЧНЫХ СДЕЛОК (НОВОЕ)
  if (state.step === 'WAIT_RISK_COUNT') {
      if (!isNumber(text)) return bot.sendMessage(msg.chat.id, '❌ Введи целое число (например, 3).');
      
      state.maxLosses = parseInt(text);
      state.step = 'WAIT_RISK_AMOUNT';
      return bot.sendMessage(msg.chat.id, 
          '💸 <b>Настройка Риска (2/2)</b>\n\n' +
          'Какой максимальный убыток в $ (USDT) за день допустим?\n\n' +
          '💡 <i>Рекомендуем ставить не более 2-5% от твоего депозита.\n' +
          '(Например, для депозита 1000$ введи 50)</i>',
          { parse_mode: 'HTML' }
      );
  }

  // ШАГ 4: Ввод СУММЫ УБЫТКА и ФИНАЛ (НОВОЕ)
  if (state.step === 'WAIT_RISK_AMOUNT') {
      if (!isNumber(text)) return bot.sendMessage(msg.chat.id, '❌ Введи число (например, 100).');
      
      state.maxDailyLoss = parseFloat(text);

      try {
          // Сохраняем пользователя со всеми настройками
          await createUser(
              tgId, 
              state.username, 
              encrypt(state.apiKey), 
              encrypt(state.apiSecret),
              state.maxLosses,    // <-- Передаем лимит сделок
              state.maxDailyLoss  // <-- Передаем лимит денег
          );
          
          delete userStates[tgId]; 
          
          // Показываем меню и подтверждение
          bot.sendMessage(msg.chat.id, 
              `✅ <b>Регистрация завершена!</b>\n\n` +
              `🎯 Лимит серии минусов: <b>${state.maxLosses}</b>\n` +
              `💸 Лимит убытка в день: <b>${state.maxDailyLoss}$</b>\n\n` +
              `Бот начал следить за твоей торговлей.`, 
              { parse_mode: 'HTML', ...getMainMenu(tgId) }
          );
      } catch (err) {
          console.error(err);
          bot.sendMessage(msg.chat.id, '❌ Ошибка сохранения в базу данных.');
      }
  }
});



// === КОМАНДЫ БИРЖИ ===
bot.onText(/\/balance|💰 Баланс/, async (msg) => {
  try {
    const user = await findUserByTelegramId(msg.from.id);
    if (!user) return bot.sendMessage(msg.chat.id, '❌ Сначала нажми /start и введи ключи.');

    updateLastActive(msg.from.id);
    
    // Расшифровываем ключи перед запросом
    const apiKey = decrypt(user.api_key);
    const apiSecret = decrypt(user.api_secret);

    // Передаем ключи в функцию
    const usdt = await getBalance(apiKey, apiSecret); 
    bot.sendMessage(msg.chat.id, `💰 Баланс: ${usdt} USDT`);
  } catch (err) {
    bot.sendMessage(msg.chat.id, '❌ Ошибка получения баланса.');
  }
});

bot.onText(/\/positions|📊 Позиции/, async (msg) => {
  try {
    const user = await findUserByTelegramId(msg.from.id);
    if (!user) return bot.sendMessage(msg.chat.id, '❌ Нет регистрации.');

    const apiKey = decrypt(user.api_key);
    const apiSecret = decrypt(user.api_secret);

    // Передаем ключи
    const positions = await getOpenPositions(apiKey, apiSecret);
    
    if (positions.length === 0) return bot.sendMessage(msg.chat.id, '📭 Позиций нет.');
    
    let text = '📊 Позиции:\n';
    positions.forEach(p => {
        // 👇 ИСПРАВЛЕНИЕ: unrealisedPnl (через 's')
        text += `\n📌 ${p.symbol} (${p.side})\n💰 PnL: ${p.unrealisedPnl} $\n`;
    });
    bot.sendMessage(msg.chat.id, text);
  } catch (err) {
    bot.sendMessage(msg.chat.id, '❌ Ошибка получения позиций.');
  }
});

// === КОМАНДЫ РИСК-МЕНЕДЖМЕНТА ===
// Теперь мы берем данные из нашего сервиса

// === КОМАНДЫ РИСК-МЕНЕДЖМЕНТА ===

bot.onText(/\/limits|🛡 Статус Риска/, async (msg) => {
    const tgId = msg.from.id;
    
    const state = riskManager.getRiskStatus(tgId); 
    const user = await findUserByTelegramId(tgId);
    
    const statusIcon = state.isBlocked ? "🔴 БЛОК (до завтра)" : "🟢 ТОРГОВЛЯ РАЗРЕШЕНА";
    
    // Считаем время до сброса (до 00:00 UTC)
    const now = new Date();
    const hoursLeft = 23 - now.getUTCHours();
    const minutesLeft = 59 - now.getUTCMinutes();
    const timeToReset = `${hoursLeft}ч ${minutesLeft}м`;

    const text = 
        `🛡 **Ваш Статус Риска**\n\n` +
        `**Состояние:** ${statusIcon}\n` +
        `⏳ **Сброс через:** ${timeToReset}\n` +
        `---------------------------\n` +
        `📉 **PnL сегодня:** ${state.dailyLoss ? state.dailyLoss.toFixed(2) : '0.00'} $\n` +
        `🛑 **Лимит убытка:** ${user.risk_limit_usd} $\n\n` +
        `❌ **Серия минусов:** ${state.streak || 0}\n` +
        `🎯 **Лимит серии:** ${user.risk_limit_streak}\n` +
        `---------------------------\n` +
        `_Статистика сбрасывается в 00:00 UTC_`;

    bot.sendMessage(msg.chat.id, text, { parse_mode: 'Markdown' });
});
// === ВЫХОД ИЗ СИСТЕМЫ ===
bot.onText(/\/logout|🚪 Выйти/, async (msg) => {
    const chatId = msg.chat.id;
    try {
        const user = await findUserByTelegramId(msg.from.id);
        if (!user) {
            return bot.sendMessage(chatId, '🤷‍♂️ Ты и так не зарегистрирован.');
        }

        // Удаляем из базы
        await deleteUser(msg.from.id);
        
        // 👇 ИСПРАВЛЕНИЕ: Передаем ID пользователя, чтобы очистить его из памяти
        riskManager.unblockTrading(msg.from.id); 

        bot.sendMessage(chatId, '👋 Твои данные удалены из базы. Бот больше не следит за тобой.\nУдачи в торговле! Если передумаешь — жми /start.');
        console.log(`Пользователь ${msg.from.username} удалился.`);
        
    } catch (err) {
        bot.sendMessage(msg.chat.id, '👋 Данные удалены. Удачи!', {
        reply_markup: { remove_keyboard: true }
    });
        console.error(err);
    }
});


bot.onText(/\/unblock|🔓 Разблок/, (msg) => {
    if (msg.from.id !== ADMIN_ID) return; // Просто игнорируем чужаков или шлем ошибку
    
    riskManager.unblockTrading(msg.from.id); 
    bot.sendMessage(msg.chat.id, "🔓 Бот разблокирован.");
});

bot.onText(/\/panic|🛑 ПАНИКА/, (msg) => {
    if (msg.from.id !== ADMIN_ID) return; // Игнорируем чужаков

    riskManager.forceBlock(msg.from.id); 
    bot.sendMessage(msg.chat.id, "😱 РЕЖИМ ПАНИКИ АКТИВИРОВАН!");
});

// === ЗАЩИТА ОТ ВЫЛЕТОВ ===
process.on('uncaughtException', (err) => {
    console.error('🔥 CRITICAL ERROR:', err.message);
    // Не даем боту упасть, просто логируем
});

process.on('unhandledRejection', (reason, promise) => {
    console.error('🔥 UNHANDLED REJECTION:', reason);
});