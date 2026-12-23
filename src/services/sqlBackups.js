'use strict';

const { constants, promises: fs } = require('node:fs');
const path = require('node:path');
const mysqldump = require('mysqldump');

const pattern = /^database_backup_\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}(?:-\d{3})?\.sql$/;
const validId = id => typeof id === 'string' && pattern.test(id + '.sql');
const owned = stat => !process.getuid || stat.uid === process.getuid();
const validFile = stat => stat.isFile() && owned(stat) && stat.nlink === 1 &&
  stat.size > 0 && !(stat.mode & 0o077);

function createStore(dir) {
  // Outside all static roots. The only writer is the service account.
  async function directory() {
    try {
      await fs.mkdir(dir, { mode: 0o700 });
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
    const stat = await fs.lstat(dir);
    if (!stat.isDirectory() || !owned(stat) || (stat.mode & 0o027)) {
      throw new Error('Neispravan direktorijum za kopije.');
    }
  }

  async function list() {
    await directory();
    const result = [];
    for (const name of await fs.readdir(dir)) {
      if (!pattern.test(name)) continue;
      try {
        const stat = await fs.lstat(path.join(dir, name));
        if (validFile(stat)) result.push({ name, date: stat.mtime, bytes: stat.size });
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
    }
    return result.sort((a, b) => b.date - a.date);
  }

  async function open(id) {
    if (!validId(id)) throw new Error('Neispravna oznaka kopije.');
    await directory();
    const name = id + '.sql';
    const file = await fs.open(path.join(dir, name),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!validFile(stat)) throw new Error('Neispravna kopija.');
      return { file, name, stat };
    } catch (err) {
      await file.close();
      throw err;
    }
  }

  async function remove(id) {
    const { file, name, stat } = await open(id);
    try {
      const filename = path.join(dir, name);
      const current = await fs.lstat(filename);
      if (!validFile(current) || current.dev !== stat.dev || current.ino !== stat.ino) {
        throw new Error('Kopija je promijenjena.');
      }
      await fs.unlink(filename);
    } finally {
      await file.close();
    }
  }

  let busy = false;
  async function create() {
    if (busy) return null;
    busy = true;
    let temp;
    try {
      const { DB_HOST, DB_USER, DB_PORT, DB_PASSWORD, DB_NAME } = process.env;
      if (!DB_NAME || !DB_USER || !DB_PASSWORD) throw new Error('Nedostaju postavke baze.');
      await directory();
      temp = await fs.mkdtemp(path.join(dir, '.private-'));
      const tempFile = path.join(temp, 'export.sql');
      await mysqldump({
        connection: {
          host: DB_HOST || 'localhost', port: Number(DB_PORT || 3306),
          user: DB_USER, password: DB_PASSWORD, database: DB_NAME,
        },
        dumpToFile: tempFile,
      });
      await fs.chmod(tempFile, 0o600);
      if (!validFile(await fs.lstat(tempFile))) throw new Error('Nepotpuna kopija.');
      const name = 'database_backup_' + new Date().toISOString().slice(0, -1).replace(/[:.]/g, '-') + '.sql';
      // Publish atomically without replacing an existing backup.
      await fs.link(tempFile, path.join(dir, name));
      return name;
    } finally {
      try {
        if (temp) {
          await fs.unlink(path.join(temp, 'export.sql')).catch(err => {
            if (err.code !== 'ENOENT') throw err;
          });
          await fs.rmdir(temp);
        }
      } finally {
        busy = false;
      }
    }
  }

  return { list, create, open, remove };
}

module.exports = { validId, createStore };
