'use strict';

// Raw database and SMTP errors can include records, statements and secrets.
// Keep the source module and a machine error code in the production journal.
module.exports = function diagnostics(filename) {
  if (process.env.NODE_ENV !== 'production') return console;
  const name = require('node:path').basename(filename);
  const write = level => (...args) => {
    const error = args.find(arg => arg instanceof Error);
    const code = typeof error?.code === 'string' && /^[A-Z0-9_]{2,40}$/.test(error.code)
      ? error.code : 'UNSPECIFIED';
    console[level]('[Summa]', name, level, code);
  };
  return { log() {}, warn: write('warn'), error: write('error') };
};
