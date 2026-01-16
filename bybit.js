// src/services/bybit.js
const axios = require('axios');
const crypto = require('crypto');

const BASE_URL = 'https://api.bybit.com';

function getSignature(parameters, secret) {
    return crypto.createHmac('sha256', secret).update(parameters).digest('hex');
}

async function getBalance(apiKey, apiSecret) {
    const timestamp = Date.now().toString();
    const recvWindow = '5000';
    const params = 'accountType=UNIFIED&coin=USDT';
    const queryString = `${timestamp}${apiKey}${recvWindow}${params}`;
    const signature = getSignature(queryString, apiSecret);

    try {
        const response = await axios.get(`${BASE_URL}/v5/account/wallet-balance?${params}`, {
            headers: {
                'X-BAPI-API-KEY': apiKey,
                'X-BAPI-SIGN': signature,
                'X-BAPI-TIMESTAMP': timestamp,
                'X-BAPI-RECV-WINDOW': recvWindow
            }
        });
        
        const list = response.data.result.list;
        if (list && list.length > 0) {
            const usdt = list[0].coin.find(c => c.coin === 'USDT');
            return usdt ? parseFloat(usdt.equity) : 0; // Берем Equity (с учетом плавающего PnL)
        }
        return 0;
    } catch (error) {
        console.error('Ошибка Bybit Balance:', error.message);
        throw error;
    }
}

async function getOpenPositions(apiKey, apiSecret) {
    const timestamp = Date.now().toString();
    const recvWindow = '5000';
    const params = 'category=linear&settleCoin=USDT';
    const queryString = `${timestamp}${apiKey}${recvWindow}${params}`;
    const signature = getSignature(queryString, apiSecret);

    try {
        const response = await axios.get(`${BASE_URL}/v5/position/list?${params}`, {
            headers: {
                'X-BAPI-API-KEY': apiKey,
                'X-BAPI-SIGN': signature,
                'X-BAPI-TIMESTAMP': timestamp,
                'X-BAPI-RECV-WINDOW': recvWindow
            }
        });
        
        // Фильтруем, оставляем только те, где размер > 0
        return response.data.result.list.filter(p => parseFloat(p.size) > 0);
    } catch (error) {
        console.error('Ошибка Bybit Positions:', error.message);
        return [];
    }
}

async function closeAllPositions(apiKey, apiSecret) {
    const positions = await getOpenPositions(apiKey, apiSecret);
    if (positions.length === 0) return;

    for (const p of positions) {
        const timestamp = Date.now().toString();
        const recvWindow = '5000';
        
        const body = {
            category: 'linear',
            symbol: p.symbol,
            side: p.side === 'Buy' ? 'Sell' : 'Buy',
            orderType: 'Market',
            qty: p.size,
            reduceOnly: true
        };
        
        const jsonBody = JSON.stringify(body);
        const signature = getSignature(`${timestamp}${apiKey}${recvWindow}${jsonBody}`, apiSecret);

        try {
            await axios.post(`${BASE_URL}/v5/order/create`, body, {
                headers: {
                    'X-BAPI-API-KEY': apiKey,
                    'X-BAPI-SIGN': signature,
                    'X-BAPI-TIMESTAMP': timestamp,
                    'X-BAPI-RECV-WINDOW': recvWindow,
                    'Content-Type': 'application/json'
                }
            });
            console.log(`✅ Закрыт ${p.symbol}`);
        } catch (error) {
            console.error(`Ошибка закрытия ${p.symbol}:`, error.response?.data || error.message);
        }
    }
}

// 👇 НОВАЯ ФУНКЦИЯ: Получаем последнюю закрытую сделку
async function getLastClosedPnL(apiKey, apiSecret) {
    const timestamp = Date.now().toString();
    const recvWindow = '5000';
    // Берем последние 5 закрытых сделок, чтобы наверняка найти свежую
    const params = 'category=linear&limit=5'; 
    const queryString = `${timestamp}${apiKey}${recvWindow}${params}`;
    const signature = getSignature(queryString, apiSecret);

    try {
        const response = await axios.get(`${BASE_URL}/v5/position/closed-pnl?${params}`, {
            headers: {
                'X-BAPI-API-KEY': apiKey,
                'X-BAPI-SIGN': signature,
                'X-BAPI-TIMESTAMP': timestamp,
                'X-BAPI-RECV-WINDOW': recvWindow
            }
        });
        
        // Возвращаем список закрытых сделок
        return response.data.result.list || [];
    } catch (error) {
        console.error('Ошибка получения истории PnL:', error.message);
        return [];
    }
}

module.exports = { getBalance, getOpenPositions, closeAllPositions, getLastClosedPnL };