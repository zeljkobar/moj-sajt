'use strict';

const local = process.env.SUMMA_LOCAL === 'true';
const sessionCookieName = local ? 'summa.dev.sid' : 'summa.sid';

function databaseOptions(env = process.env) {
  const options = {
    host: env.DB_HOST || 'localhost',
    port: Number(env.DB_PORT || 3306),
    user: env.DB_USER || 'root',
    password: env.DB_PASSWORD || '',
    database: env.DB_NAME || 'summasum_',
  };
  if (env.SUMMA_LOCAL === 'true') {
    // Never fall back to a network connection or an administrative account.
    if (env.NODE_ENV === 'production' || options.host !== '127.0.0.1' ||
        options.database !== 'summaweb_dev' || options.user !== 'summaweb_dev_app' ||
        !env.DB_SOCKET?.startsWith('/') || !options.password) {
      throw new Error('Lokalni režim zahtijeva lokalni MySQL socket i bazu summaweb_dev.');
    }
    options.socketPath = env.DB_SOCKET;
  }
  return options;
}

module.exports = { local, sessionCookieName, databaseOptions };
