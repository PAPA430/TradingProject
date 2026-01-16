// src/services/cleaner.js
const { findInactiveUsers, deleteUser } = require('../models/user');
const riskManager = require('./riskManager');

// ⚙️ НАСТРОЙКИ ВРЕМЕНИ
const CHECK_INTERVAL = 60 * 60 * 1000; // Проверка раз в 1 час
const INACTIVITY_LIMIT = 14 * 24 * 60 * 60 * 1000; // 14 дней в миллисекундах

// ДЛЯ ТЕСТА (раскомментируй, если хочешь проверить удаление через 1 минуту):
//const CHECK_INTERVAL = 10 * 1000; // Проверка каждые 10 сек
//const INACTIVITY_LIMIT = 60 * 1000; // Удалять, если молчал 1 минуту

async function startCleaner(bot) {
    console.log("🧹 Сервис очистки (Cleaner) запущен...");

    setInterval(async () => {
        try {
            const now = Date.now();
            const threshold = now - INACTIVITY_LIMIT;

            // 1. Ищем кандидатов на удаление
            const inactiveUsers = await findInactiveUsers(threshold);

            if (inactiveUsers.length === 0) return; // Никого нет, спим дальше

            console.log(`🧹 Найдено ${inactiveUsers.length} заброшенных аккаунтов. Очистка...`);

            // 2. Обрабатываем каждого
            for (const user of inactiveUsers) {
                await processDeletion(bot, user);
            }

        } catch (err) {
            console.error("🔥 Ошибка в Cleaner:", err.message);
        }
    }, CHECK_INTERVAL);
}

async function processDeletion(bot, user) {
    const tgId = user.tg_id;

    try {
        // А. Пробуем попрощаться
        try {
            await bot.sendMessage(tgId, 
                "⏳ **Автоматическое отключение**\n" +
                "Мы заметили, что ты не пользовался ботом более 2 недель.\n" +
                "В целях безопасности и экономии ресурсов твои данные удалены.\n\n" +
                "Если захочешь вернуться — просто нажми /start 👋"
            );
        } catch (e) {
            // Если пользователь заблокировал бота сам, сообщение не уйдет.
            // Игнорируем ошибку и удаляем молча.
            console.log(`Не удалось отправить прощание юзеру ${tgId} (возможно, бот в блоке).`);
        }

        // Б. Удаляем из памяти Риск-менеджера
        riskManager.unblockTrading(tgId);

        // В. Удаляем из Базы Данных
        await deleteUser(tgId);

        console.log(`✅ Пользователь ${user.username || tgId} удален за неактивность.`);

    } catch (err) {
        console.error(`Ошибка при удалении юзера ${tgId}:`, err.message);
    }
}

module.exports = { startCleaner };