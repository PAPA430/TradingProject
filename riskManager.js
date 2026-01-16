// src/services/riskManager.js
const { getAllActiveUsers, updateLastActive, updateRiskProgress } = require('../models/user');
const { decrypt } = require('./encryption'); 
const { getBalance, closeAllPositions, getOpenPositions, getLastClosedPnL } = require('./bybit'); 

// Хранилище состояния
let usersRiskState = {}; 

async function startRiskMonitoring(bot, chatId) { 
    console.log("🕵️ Риск-мониторинг: Запущен (Режим точной истории)...");

    setInterval(async () => {
        try {
            const users = await getAllActiveUsers();
            if (!users || users.length === 0) return;

            for (const user of users) {
                await checkUserRisk(bot, user);
            }
        } catch (err) {
            if (err.message && !err.message.includes("ECONNRESET")) {
                console.error("🔥 Ошибка цикла:", err.message);
            }
        }
    }, 10000); 
}

async function checkUserRisk(bot, user) {
    const tgId = user.tg_id;
    const now = new Date();
    const currentDay = now.getUTCDate(); 

    // --- 1. ИНИЦИАЛИЗАЦИЯ (ИСПРАВЛЕННАЯ) ---
    // Срабатывает один раз при запуске бота для каждого юзера
    if (!usersRiskState[tgId]) {
        
        // 👇 ГЛАВНОЕ ИЗМЕНЕНИЕ: Проверяем дату ВСЕГДА, а не только если user.is_blocked
        const lastActiveDate = new Date(user.last_active);
        const isDataOutdated = lastActiveDate.getUTCDate() !== currentDay;

        if (isDataOutdated) {
            console.log(`🌞 Новый день (был офлайн)! Сброс статистики для ${user.username}`);
            
            // Если данные старые — сразу обнуляем в базе
            await unblockTrading(tgId);
            await updateRiskProgress(tgId, 0, 0);
            
            // И используем чистые данные для старта
            usersRiskState[tgId] = { 
                dailyLoss: 0,
                streak: 0,
                startBalance: 0, 
                lastPositionsCount: -1,
                tradeHighEquity: 0, 
                isBlocked: false, 
                lastResetDay: currentDay,
                lastCheckedTradeTime: Date.now() 
            };
        } else {
            // Если бот перезапустили в тот же день — грузим старые данные
            usersRiskState[tgId] = { 
                dailyLoss: user.current_pnl || 0,
                streak: user.consecutive_losses || 0,
                startBalance: 0, 
                lastPositionsCount: -1,
                tradeHighEquity: 0, 
                isBlocked: user.is_blocked === 1,
                lastResetDay: currentDay,
                lastCheckedTradeTime: Date.now() 
            };
        }
    }
    
    const state = usersRiskState[tgId];

    // --- 2. СМЕНА ДНЯ (В ОНЛАЙНЕ) ---
    if (state.lastResetDay !== currentDay) {
        console.log(`🌞 Новый день! Сброс для ${user.username}`);
        unblockTrading(tgId); 
        await updateRiskProgress(tgId, 0, 0); 
        state.lastResetDay = currentDay;
    }

    if (state.isBlocked) return;

    try {
        const apiKey = decrypt(user.api_key);
        const apiSecret = decrypt(user.api_secret);
        
        const currentEquity = await getBalance(apiKey, apiSecret);
        const positions = await getOpenPositions(apiKey, apiSecret);
        const currentCount = positions.length;

        // --- 3. СТАРТ ---
        if (state.startBalance === 0) {
            if (currentEquity > 0) {
                state.startBalance = currentEquity - state.dailyLoss;
                state.lastPositionsCount = currentCount;
            } else {
                return; 
            }
        }

        // --- 4. ДНЕВНОЙ ЛИМИТ ---
        const pnl = currentEquity - state.startBalance;         
        if (Math.abs(pnl - state.dailyLoss) > 0.5) { 
            state.dailyLoss = pnl;
            await updateRiskProgress(tgId, state.streak, state.dailyLoss);
        }

        // --- 5. ЛОГИКА СЕРИЙ (ИСТОРИЯ) ---
        let streakChanged = false;

        if (state.lastPositionsCount !== -1 && currentCount < state.lastPositionsCount) {
            console.log("📉 Обнаружено закрытие позиции. Проверяем историю...");
            await new Promise(r => setTimeout(r, 1000));

            const closedTrades = await getLastClosedPnL(apiKey, apiSecret);
            const freshTrades = closedTrades.filter(t => parseInt(t.updatedTime) > state.lastCheckedTradeTime);

            if (freshTrades.length > 0) {
                for (const trade of freshTrades) {
                    const realizedPnl = parseFloat(trade.closedPnl);
                    console.log(`🧾 Сделка ${trade.symbol}: PnL ${realizedPnl}$`);

                    if (realizedPnl < -0.1) { 
                        state.streak += 1;
                        streakChanged = true;
                        console.log(`❌ ЭТО МИНУС! Серия: ${state.streak}`);
                    } else if (realizedPnl >= 0) {
                        state.streak = 0; 
                        streakChanged = true;
                        console.log(`✅ ЭТО ПЛЮС. Серия сброшена.`);
                    }
                    
                    if (parseInt(trade.updatedTime) > state.lastCheckedTradeTime) {
                        state.lastCheckedTradeTime = parseInt(trade.updatedTime);
                    }
                }
            } else {
                state.lastCheckedTradeTime = Date.now();
            }
        }
        
        state.lastPositionsCount = currentCount;
        
        if (streakChanged) {
            await updateRiskProgress(tgId, state.streak, state.dailyLoss);
        }

        // --- 6. БЛОКИРОВКИ ---
        if (state.streak >= user.risk_limit_streak && user.risk_limit_streak > 0) {
            await blockUser(bot, tgId, `🚫 Серия из ${state.streak} убыточных сделок подряд!`, apiKey, apiSecret);
        }
        
        if (pnl <= -Math.abs(user.risk_limit_usd) && user.risk_limit_usd > 0) {
            await blockUser(bot, tgId, `💸 Дневной лимит убытка (${pnl.toFixed(2)}$) превышен!`, apiKey, apiSecret);
        }
        
        updateLastActive(tgId);

    } catch (err) {
        if (err.message && !err.message.includes("ECONNRESET")) {
            console.error(`Ошибка проверки ${user.username}:`, err.message);
        }
    }
}

async function blockUser(bot, tgId, reason, apiKey, apiSecret) {
    if (usersRiskState[tgId].isBlocked) return; 

    usersRiskState[tgId].isBlocked = true;
    
    try {
        await bot.sendMessage(tgId, 
            `🛑 **STOP TRADING**\n\n${reason}\n\n⚠️ Позиции закрыты. Бот уходит в защиту до 00:00 UTC.`, 
            { parse_mode: 'Markdown' }
        );
    } catch (e) {}
    
    console.log(`⛔ БЛОКИРОВКА ${tgId}`);
    try {
        await closeAllPositions(apiKey, apiSecret);
    } catch(e) {}
}

function getRiskStatus(tgId) {
    return usersRiskState[tgId] || { isBlocked: false, dailyLoss: 0, streak: 0 };
}

async function forceBlock(tgId) {
    if (!usersRiskState[tgId]) usersRiskState[tgId] = {};
    usersRiskState[tgId].isBlocked = true;
}

function unblockTrading(tgId) {
    if (usersRiskState[tgId]) {
        usersRiskState[tgId].isBlocked = false;
        usersRiskState[tgId].dailyLoss = 0;
        usersRiskState[tgId].streak = 0;
        usersRiskState[tgId].startBalance = 0; 
        usersRiskState[tgId].lastPositionsCount = -1;
        usersRiskState[tgId].lastCheckedTradeTime = Date.now(); 
        usersRiskState[tgId].lastResetDay = new Date().getUTCDate(); 
    }
}

module.exports = { 
    startRiskMonitoring, 
    getRiskStatus, 
    unblockTrading, 
    forceBlock
};