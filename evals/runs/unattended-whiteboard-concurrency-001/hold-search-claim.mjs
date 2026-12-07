import { Database } from 'bun:sqlite';
import { existsSync, writeFileSync } from 'node:fs';

const query = Database.prototype.query;
const timer = new Int32Array(new SharedArrayBuffer(4));
Database.prototype.query = function (sql) {
  const statement = query.call(this, sql);
  if (sql.startsWith('INSERT INTO write_owners ')) {
    queueMicrotask(() => {
      writeFileSync(process.env.F007_CLAIM_READY, String(process.pid));
      const deadline = Date.now() + 25_000;
      while (!existsSync(process.env.F007_CLAIM_RELEASE)) {
        if (Date.now() > deadline) throw new Error('F007 claim gate timed out.');
        Atomics.wait(timer, 0, 0, 10);
      }
    });
  }
  return statement;
};
