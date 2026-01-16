// src/models/user.js
const db = require('../config/db');

// --- 1. ФУНКЦИИ ---

const getAllActiveUsers = () => {
    return new Promise((resolve, reject) => {
        const sql = "SELECT * FROM users WHERE api_key IS NOT NULL";
        db.all(sql, [], (err, rows) => {
            if (err) reject(err);
            else resolve(rows);
        });
    });
};

const createUser = (tgId, username, apiKey, apiSecret, maxLosses, maxDailyLoss) => {
    return new Promise((resolve, reject) => {
        const sql = `
            INSERT OR REPLACE INTO users 
            (tg_id, username, api_key, api_secret, risk_limit_streak, risk_limit_usd, last_active) 
            VALUES (?, ?, ?, ?, ?, ?, ?)
        `;
        
        db.run(sql, [
            tgId, 
            username, 
            apiKey, 
            apiSecret, 
            maxLosses,
            maxDailyLoss,
            Date.now()
        ], function(err) {
            if (err) reject(err);
            else resolve(this.lastID);
        });
    });
};

const updateRiskProgress = (tgId, streak, pnl) => {
    return new Promise((resolve, reject) => {
        const sql = `UPDATE users SET consecutive_losses = ?, current_pnl = ? WHERE tg_id = ?`;
        db.run(sql, [streak, pnl, tgId], (err) => {
            if (err) reject(err);
            else resolve();
        });
    });
};

const findUserByTelegramId = (tgId) => {
    return new Promise((resolve, reject) => {
        db.get("SELECT * FROM users WHERE tg_id = ?", [tgId], (err, row) => {
            if (err) reject(err);
            else resolve(row);
        });
    });
};

const deleteUser = (tgId) => {
    return new Promise((resolve, reject) => {
        db.run("DELETE FROM users WHERE tg_id = ?", [tgId], function(err) {
            if (err) reject(err);
            else resolve();
        });
    });
};

const updateLastActive = (tgId) => {
    db.run("UPDATE users SET last_active = ? WHERE tg_id = ?", [Date.now(), tgId]);
};

// Вот эта функция, которая вызывала ошибку
const findInactiveUsers = (thresholdDate) => {
    return new Promise((resolve, reject) => {
        const sql = "SELECT * FROM users WHERE last_active < ?";
        db.all(sql, [thresholdDate], (err, rows) => {
            if (err) reject(err);
            else resolve(rows);
        });
    });
};

// --- 2. ЭКСПОРТ (Самое важное!) ---
module.exports = { 
    getAllActiveUsers, 
    createUser, 
    findUserByTelegramId, 
    deleteUser, 
    updateLastActive,
    updateRiskProgress,
    findInactiveUsers // <--- Теперь она здесь есть, и cleaner.js её увидит!
};