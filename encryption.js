// src/services/encryption.js
require('dotenv').config();
const crypto = require('crypto');

// Проверка наличия ключа
if (!process.env.MASTER_KEY) {
  throw new Error('❌ MASTER_KEY is not defined in .env');
}

// === НАСТРОЙКИ (Как в старом файле) ===
const ALGORITHM = 'aes-256-cbc'; 
const IV_LENGTH = 16;

// Создаем ключ из пароля (как было в старом коде)
// Это позволяет использовать любой пароль в .env, а не только HEX
const MASTER_KEY = crypto
  .createHash('sha256')
  .update(process.env.MASTER_KEY)
  .digest();

// Функция шифрования
function encrypt(text) {
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, MASTER_KEY, iv);

  let encrypted = cipher.update(text, 'utf8', 'hex');
  encrypted += cipher.final('hex');

  // Возвращаем IV:Encrypted (2 части)
  return iv.toString('hex') + ':' + encrypted;
}

// Функция расшифровки
function decrypt(encryptedText) {
  try {
      const parts = encryptedText.split(':');
      // Защита от старых или битых данных
      if (parts.length < 2) throw new Error('Invalid format');

      const [ivHex, encrypted] = parts;
      const iv = Buffer.from(ivHex, 'hex');

      const decipher = crypto.createDecipheriv(ALGORITHM, MASTER_KEY, iv);

      let decrypted = decipher.update(encrypted, 'hex', 'utf8');
      decrypted += decipher.final('utf8');

      return decrypted;
  } catch (err) {
      console.error('Ошибка расшифровки:', err.message);
      return null; // Или выбросить ошибку, если нужно
  }
}

module.exports = { encrypt, decrypt };