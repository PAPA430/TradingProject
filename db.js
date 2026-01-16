// src/config/db.js
const sqlite3 = require('sqlite3').verbose();
const path = require('path');

// 1. ИСПРАВЛЕНИЕ: Указываем путь к файлу БАЗЫ ДАННЫХ (risk.db), а не к файлу скрипта!
// Мы выходим из папки config (..), потом из src (..), и ищем файл risk.db в корне
const dbPath = path.resolve(__dirname, '../../risk.db'); 

const db = new sqlite3.Database(dbPath, (err) => {
    if (err) {
        console.error('❌ Ошибка подключения к БД:', err.message);
    } else {
        console.log('🗄️ Подключено к базе данных SQLite (risk.db)');
    }
});

// 2. ВАЖНО: Переносим создание таблицы из старого файла сюда.
// Это гарантирует, что если базы нет, она создастся с нужными колонками.
db.serialize(() => {
  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      tg_id INTEGER PRIMARY KEY,
      username TEXT,

      api_key TEXT,
      api_secret TEXT,

      risk_limit_usd REAL DEFAULT 50,
      risk_limit_streak INTEGER DEFAULT 3,

      current_pnl REAL DEFAULT 0,
      consecutive_losses INTEGER DEFAULT 0,

      is_blocked INTEGER DEFAULT 0,

      exchange TEXT DEFAULT 'bybit',

      last_active INTEGER DEFAULT 0,

      sub_expires_at TEXT,
      role TEXT DEFAULT 'user',

      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `, (err) => {
      if (err) console.error("Ошибка создания таблицы:", err.message);
  });
});

module.exports = db;