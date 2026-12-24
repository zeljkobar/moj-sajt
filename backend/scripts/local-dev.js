// Loaded only by npm run dev. Do not start against a different database or service.
if (process.env.SUMMA_LOCAL !== 'true' || !process.env.SESSION_SECRET ||
    process.env.NODE_ENV !== 'development' || process.env.PORT !== '3101') {
  throw new Error('Provjerite lokalnu konfiguraciju u backend/.env.');
}
require('../src/config/runtime').databaseOptions();
