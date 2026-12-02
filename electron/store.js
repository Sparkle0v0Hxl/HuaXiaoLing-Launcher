'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function mergeDefaults(defaults, loaded) {
  if (!isPlainObject(defaults)) return loaded === undefined ? defaults : loaded;
  const result = { ...defaults };
  if (!isPlainObject(loaded)) return result;
  for (const [key, value] of Object.entries(loaded)) {
    if (isPlainObject(value) && isPlainObject(defaults[key])) {
      result[key] = mergeDefaults(defaults[key], value);
    } else {
      result[key] = value;
    }
  }
  return result;
}

class JsonStore {
  constructor(file, defaults) {
    this.file = file;
    this.defaults = defaults;
    this.data = structuredClone(defaults);
    this.timer = null;
    this.writeChain = Promise.resolve();
  }

  async load() {
    try {
      const raw = await fsp.readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw);
      this.data = mergeDefaults(this.defaults, parsed);
    } catch (error) {
      if (error.code !== 'ENOENT') {
        console.warn('读取数据失败，使用默认数据：', error.message);
        try {
          const backup = `${this.file}.broken-${Date.now()}`;
          await fsp.copyFile(this.file, backup);
        } catch {
          /* ignore */
        }
      }
      this.data = structuredClone(this.defaults);
      await this.saveNow();
    }
    return this.data;
  }

  save() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.saveNow().catch((error) => console.warn('保存数据失败：', error.message));
    }, 400);
  }

  saveNow() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const payload = JSON.stringify(this.data, null, 2);
    const file = this.file;
    this.writeChain = this.writeChain
      .catch(() => {})
      .then(async () => {
        await writeAtomic(file, payload);
      });
    return this.writeChain;
  }

  flushSync() {
    try {
      if (this.timer) {
        clearTimeout(this.timer);
        this.timer = null;
      }
      /*
       * 以前这里直接 writeFileSync 到正式文件，为的是「退出前一定落盘」，
       * 但那样绕开了 tmp + rename 的全部保护 —— 退出瞬间断电会留下半截 JSON，
       * 下次启动读失败当空、再保存就把整份设置写没了。
       * 现在改走同一套原子写：先写临时文件、fsync、再改名。
       */
      writeAtomicSync(this.file, JSON.stringify(this.data, null, 2));
    } catch (error) {
      console.warn('退出时保存失败：', error.message);
    }
  }
}

/* 临时名必须唯一：固定 `.tmp` 时两个流程同 tick 保存会共用同一句柄 */
function tempName(file) {
  return `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
}

async function writeAtomic(file, payload) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = tempName(file);
  try {
    await fsp.writeFile(tmp, payload, 'utf8');
    await fsp.rename(tmp, file);
  } catch (error) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
}

function writeAtomicSync(file, payload) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = tempName(file);
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'w');
    fs.writeFileSync(fd, payload, 'utf8');
    try {
      fs.fsyncSync(fd);
    } catch {
      /* 某些文件系统不支持 fsync */
    }
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, file);
  } catch (error) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* ignore */
    }
    throw error;
  }
}

module.exports = { JsonStore };
