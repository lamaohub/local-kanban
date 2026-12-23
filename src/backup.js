import { cpSync, mkdirSync, existsSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { db, DATA_DIR, dropSnapshot, logError, sidecarOrphans } from './db.js';
import { localStamp, stampTime, zonedStamp, ZONED } from './stamp.js';

const DIR = join(DATA_DIR, 'backups');

const KEEP_DAILY = 7;
const KEEP_MANUAL = 5;
const DAILY_RE = /^kanban-\d{4}-\d{2}-\d{2}\.db$/;
const MANUAL_RE = new RegExp(String.raw`^kanban-(?:\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}|${ZONED})\.db$`);
const manualMoment = (name) => stampTime(name.slice('kanban-'.length, -'.db'.length));
const byMoment = (a, b) => manualMoment(a) - manualMoment(b) || (a < b ? -1 : a > b ? 1 : 0);

function backupFiles(re) {
  if (!existsSync(DIR)) return [];
  return readdirSync(DIR).filter((f) => re.test(f)).sort();
}

function rotate(re, keep, order) {
  const files = order ? backupFiles(re).sort(order) : backupFiles(re);
  while (files.length > keep) dropSnapshot(DIR, files.shift()); // with its -wal and -shm, if someone opened it
  // and the pairs a rotation before this one left behind
  for (const f of sidecarOrphans(readdirSync(DIR), (base) => re.test(base))) rmSync(join(DIR, f), { force: true });
}

let tmpSeq = 0;
let running = null;
async function snapshot(path) {
  while (running) { try { await running; } catch {  } }
  const done = (async () => {
    const tmp = `${path}.${process.pid}.${++tmpSeq}.part`;
    rmSync(tmp, { force: true });
    try {
      await db.backup(tmp);
      renameSync(tmp, path);
    } catch (e) {
      rmSync(tmp, { force: true });
      throw e;
    }
    return path;
  })();
  running = done;
  try { return await done; } finally { if (running === done) running = null; }
}

export const ATTACH_MIRROR = join(DIR, 'attachments');
function mirrorAttachments() {
  const src = join(DATA_DIR, 'attachments');
  if (!existsSync(src)) return;
  cpSync(src, ATTACH_MIRROR, { recursive: true, force: false, errorOnExist: false });
}

export function listBackups() {
  const rows = [
    ...backupFiles(DAILY_RE).map((name) => ({ name, kind: 'daily' })),
    ...backupFiles(MANUAL_RE).map((name) => ({ name, kind: 'manual' })),
  ];
  return rows
    .map(({ name, kind }) => {
      const s = statSync(join(DIR, name));
      return { name, kind, size: s.size, mtime: s.mtime.toISOString() };
    })
    .sort((a, b) => b.mtime.localeCompare(a.mtime));
}

export function backupPath(name) {
  const found = listBackups().find((b) => b.name === name);
  return found ? join(DIR, found.name) : null;
}

export const backupState = { last_ok: null, last_error: null, last_error_at: null };

export async function backupNow() {
  mkdirSync(DIR, { recursive: true });
  const path = join(DIR, `kanban-${zonedStamp(new Date())}.db`);
  await snapshot(path);
  mirrorAttachments();
  rotate(MANUAL_RE, KEEP_MANUAL, byMoment);
  backupState.last_ok = new Date().toISOString();
  return path;
}

const PART_RE = /\.part(?:-journal|-wal|-shm)?$/;
const OWN_PART_RE = /\.(\d+)\.\d+\.part(?:-journal|-wal|-shm)?$/;
export function sweepPartials() {
  let swept = 0;
  for (const dir of [DIR, join(DIR, 'pre-migrate')]) {
    let names = [];
    try { names = readdirSync(dir); } catch { continue; }
    for (const f of names) {
      if (!PART_RE.test(f) || Number(OWN_PART_RE.exec(f)?.[1]) === process.pid) continue;
      try { rmSync(join(dir, f), { force: true }); swept++; } catch {  }
    }
  }
  return swept;
}

const BACKUP_EVERY_MS = 6 * 3600 * 1000;
const BACKUP_RETRY_MS = 10 * 60 * 1000;
export function startBackups() {
  mkdirSync(DIR, { recursive: true });
  const swept = sweepPartials();
  if (swept) console.log(`backup: swept ${swept} unfinished snapshot file${swept === 1 ? '' : 's'}`);
  let timer = null;
  const again = (ms) => { clearTimeout(timer); timer = setTimeout(run, ms); timer.unref?.(); };
  function failed(e) {
    backupState.last_error = e.message;
    backupState.last_error_at = new Date().toISOString();
    logError('server', 'backup', `daily backup failed: ${e.message}`, e.stack);
    console.error('backup failed:', e.message);
    again(BACKUP_RETRY_MS);
  }
  function run() {
    const path = join(DIR, `kanban-${localStamp(new Date(), false)}.db`);
    if (existsSync(path)) {
      // in a try: this runs at the start and from a timer, and an attachment that could not be copied (no right to read it, a
      // full disk) threw out of both — the board exited, and pm2 started it into the same end over and over
      try { mirrorAttachments(); } catch (e) { failed(e); return; }
      backupState.last_ok = backupState.last_ok || statSync(path).mtime.toISOString();
      backupState.last_error = null;
      again(BACKUP_EVERY_MS);
      return;
    }
    snapshot(path)
      .then(() => {
        mirrorAttachments();
        rotate(DAILY_RE, KEEP_DAILY);
        backupState.last_ok = new Date().toISOString();
        backupState.last_error = null;
        console.log(`backup: ${path}`);
        again(BACKUP_EVERY_MS);
      })
      .catch(failed);
  }
  run();
}
