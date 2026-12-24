'use strict';
const diagnostics = require('../utils/diagnostics')(__filename);

const { promises: fs, constants } = require('node:fs');
const path = require('node:path');

// One writer in the Summa service. Keep the log outside the static directories
// and retain the current file plus four older files, up to 2 MiB each.
function securityLog(directory, maxBytes = 2 * 1024 * 1024) {
  const filename = n => path.join(directory, 'admin-security.log' + (n ? '.' + n : ''));
  let writing = Promise.resolve();
  let writeFailed = false;
  let queued = 0;
  const missing = err => { if (err.code !== 'ENOENT') throw err; };

  async function append(row) {
    const line = JSON.stringify(row) + '\n';
    const stat = await fs.lstat(filename(0)).catch(missing);
    if (stat && (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077))) {
      throw new Error('Neispravan fajl evidencije.');
    }
    if (stat && stat.size + Buffer.byteLength(line) > maxBytes) {
      for (let i = 4; i > 0; --i) await fs.rename(filename(i - 1), filename(i)).catch(missing);
    }
    await fs.appendFile(filename(0), line, {
      flag: constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW,
      mode: 0o600,
    });
  }

  function failed() {
    if (!writeFailed) diagnostics.error('Upis bezbjednosne evidencije nije uspio.');
    writeFailed = true;
  }

  function write(row) {
    if (queued >= 1000) {
      failed();
      return writing;
    }
    queued++;
    writing = writing.then(() => append(row)).catch(failed).finally(() => { queued--; });
    return writing;
  }

  async function recent() {
    await writing;
    const result = [];
    const delivery = new Map();
    let incomplete = writeFailed;
    for (let n = 0; n < 5 && result.length < 200; n++) {
      const file = await fs.open(filename(n), constants.O_RDONLY | constants.O_NOFOLLOW |
        constants.O_NONBLOCK).catch(missing);
      if (!file) continue;
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077) || stat.size > maxBytes + 4096) {
          throw new Error('Neispravan fajl evidencije.');
        }
        const lines = (await file.readFile('utf8')).split('\n');
        for (let i = lines.length - 1; i >= 0 && result.length < 200; i--) {
          if (!lines[i]) continue;
          try {
            const row = JSON.parse(lines[i]);
            if (typeof row?.id !== 'string' || !Number.isFinite(Date.parse(row.time)) ||
                !(row.delivery || (row.event && row.outcome))) {
              incomplete = true;
              continue;
            }
            if (row.delivery) delivery.set(row.id, row.delivery);
            else result.push({ ...row, alert: delivery.get(row.id) || row.alert });
          } catch { incomplete = true; }
        }
      } finally {
        await file.close();
      }
    }
    return { events: result, incomplete };
  }

  return { write, recent };
}

module.exports = { securityLog };
