/** The database of Burgut. Emails and settings are sealed; session, invitation and server keys are kept only as hashes. */
import { rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS staff (
  id TEXT PRIMARY KEY,
  email_find TEXT NOT NULL UNIQUE,
  email BLOB NOT NULL,
  role TEXT NOT NULL,                 -- 'owner', or the id of a role
  added_at INTEGER NOT NULL,
  gone INTEGER NOT NULL DEFAULT 0,    -- removed, kept only so the action log can name them
  alarms INTEGER NOT NULL DEFAULT 1,  -- gets alarm emails about what the role covers
  password TEXT                       -- scrypt hash; empty: passkeys only
) STRICT;
CREATE TABLE IF NOT EXISTS roles (     -- what people who are not owners may do, and where
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  rights TEXT NOT NULL,               -- { area: [read, add, edit, delete] }, as JSON
  servers TEXT NOT NULL,              -- "all", or a list of server ids, as JSON
  apps TEXT NOT NULL,                 -- "all" (on those servers), or a list of app ids, as JSON
  added_at INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS passkeys (
  id TEXT PRIMARY KEY,
  staff TEXT NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  public_key BLOB NOT NULL,
  counter INTEGER NOT NULL,
  label TEXT NOT NULL,
  added_at INTEGER NOT NULL,
  used_at INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS recovery (  -- each works once
  code TEXT PRIMARY KEY,
  staff TEXT NOT NULL REFERENCES staff(id) ON DELETE CASCADE
) STRICT;
CREATE TABLE IF NOT EXISTS staff_sessions (
  id TEXT PRIMARY KEY,
  staff TEXT NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  made_at INTEGER NOT NULL,
  used_at INTEGER NOT NULL,
  fresh_at INTEGER NOT NULL,          -- last time a passkey was used
  limited INTEGER NOT NULL DEFAULT 0  -- came in with a recovery code: may only add a passkey
) STRICT;
CREATE TABLE IF NOT EXISTS sign_codes ( -- six numbers sent by email after a right password; 10 minutes, 5 tries
  id TEXT PRIMARY KEY,                -- hash of the ticket the browser holds
  staff TEXT NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  use TEXT NOT NULL,                  -- 'login', or 'again ' and the session
  code TEXT NOT NULL,                 -- keyed hash
  at INTEGER NOT NULL,
  tries INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE IF NOT EXISTS sign_links ( -- links sent by email: a new password, or a new email address; each works once
  token TEXT PRIMARY KEY,             -- hash
  staff TEXT NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  use TEXT NOT NULL CHECK (use IN ('password', 'email')),
  email BLOB,                         -- the new address, sealed
  at INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS invites (
  token TEXT PRIMARY KEY,
  email_find TEXT NOT NULL UNIQUE,
  email BLOB NOT NULL,
  role TEXT NOT NULL,                 -- 'owner', or the id of a role
  by TEXT,                            -- the owner who made it; empty when made on the server
  at INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS log (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  staff TEXT,
  what TEXT NOT NULL,
  about TEXT                          -- a server, website or staff id, never an email
) STRICT;
CREATE TABLE IF NOT EXISTS settings (
  name TEXT PRIMARY KEY,
  value BLOB NOT NULL                 -- encrypted
) STRICT;

CREATE TABLE IF NOT EXISTS mail_queue ( -- notices that wait for the next summary email
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  area TEXT,                          -- with about: whose role covers it; without: the owners
  about TEXT,
  subject TEXT NOT NULL,
  text TEXT NOT NULL,
  at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS servers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  key TEXT UNIQUE,                    -- the helper's key; empty until it joins
  code TEXT UNIQUE,                   -- works once, to join
  code_at INTEGER,
  added_at INTEGER NOT NULL,
  seen_at INTEGER,
  report TEXT,                        -- the last one, as JSON
  limits TEXT                         -- when to send an alarm, as JSON; empty: the usual ones
) STRICT;
-- The same readings at four sizes of step, so a month needs no more room than a day.
CREATE TABLE IF NOT EXISTS readings (
  server TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  step INTEGER NOT NULL,              -- seconds
  at INTEGER NOT NULL,                -- start of the step, in seconds
  n INTEGER NOT NULL,
  busy REAL NOT NULL, memory REAL NOT NULL, disk REAL NOT NULL, -- shares, 0 to 1
  came REAL NOT NULL, went REAL NOT NULL,                       -- network, bytes a second
  PRIMARY KEY (server, step, at)
) STRICT, WITHOUT ROWID;

-- Errors found in the logs, with personal details already hidden by the server they come from.
CREATE TABLE IF NOT EXISTS errors (
  id TEXT PRIMARY KEY,
  server TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  service TEXT NOT NULL,
  shape TEXT NOT NULL,                -- the text without numbers: the same for the same kind of error
  text TEXT NOT NULL,
  more TEXT NOT NULL,                 -- the lines after it, as JSON
  n INTEGER NOT NULL,
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'solved', 'ignored')),
  back INTEGER NOT NULL DEFAULT 0,    -- it was solved and came back
  told INTEGER NOT NULL DEFAULT 0,
  often_at INTEGER,                   -- the last email that it happens much more often
  UNIQUE (server, service, shape)
) STRICT;
CREATE TABLE IF NOT EXISTS error_hours (
  error TEXT NOT NULL REFERENCES errors(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (error, at)
) STRICT, WITHOUT ROWID;

-- Each service, and each app as "app:name", at the same four sizes of step.
CREATE TABLE IF NOT EXISTS service_readings (
  server TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  service TEXT NOT NULL,
  step INTEGER NOT NULL,
  at INTEGER NOT NULL,
  n INTEGER NOT NULL,
  busy REAL NOT NULL, memory REAL NOT NULL, came REAL NOT NULL, went REAL NOT NULL,
  restarts INTEGER NOT NULL,          -- in this step
  PRIMARY KEY (server, service, step, at)
) STRICT, WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS apps (
  id TEXT PRIMARY KEY,
  server TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  grp TEXT NOT NULL,                  -- apps of one group reach each other, under their alias
  alias TEXT NOT NULL,
  live INTEGER,                       -- the release that runs
  added_at INTEGER NOT NULL,
  UNIQUE (server, name)
) STRICT;
CREATE TABLE IF NOT EXISTS releases (
  app TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  n INTEGER NOT NULL,
  spec BLOB NOT NULL,                 -- sealed: it holds the secrets of the app
  digest TEXT NOT NULL,               -- exactly which image it was
  state TEXT NOT NULL CHECK (state IN ('waiting', 'pulling', 'starting', 'checking', 'live', 'old', 'failed')),
  text BLOB NOT NULL,                 -- why it failed, sealed: it can hold lines of its log
  back INTEGER,                       -- the earlier release it repeats
  at INTEGER NOT NULL,
  done_at INTEGER,
  PRIMARY KEY (app, n)
) STRICT;
CREATE TABLE IF NOT EXISTS visits (    -- only how many, how they ended and how long they took
  app TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  step INTEGER NOT NULL,
  at INTEGER NOT NULL,
  n INTEGER NOT NULL,
  wrong INTEGER NOT NULL,             -- 4xx
  bad INTEGER NOT NULL,               -- 5xx
  times TEXT NOT NULL,                -- how many in each group of answer times, as JSON
  PRIMARY KEY (app, step, at)
) STRICT, WITHOUT ROWID;

-- Backups of the folders an app keeps. The files are on its server and, when there is one, in the storage.
CREATE TABLE IF NOT EXISTS backup_plans (
  app TEXT PRIMARY KEY REFERENCES apps(id) ON DELETE CASCADE,
  at TEXT NOT NULL,                   -- when it repeats, as JSON
  keep INTEGER NOT NULL,
  next_at INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS backups (
  id TEXT PRIMARY KEY,
  app TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  done_at INTEGER,
  state TEXT NOT NULL CHECK (state IN ('running', 'good', 'failed')),
  why TEXT NOT NULL CHECK (why IN ('timer', 'hand', 'restore')), -- restore: made right before one
  name TEXT,                          -- of the file
  bytes INTEGER, files INTEGER, size INTEGER, -- of the file; what is in it
  still REAL,                         -- seconds the app stood still
  away INTEGER NOT NULL DEFAULT 0,    -- it is in the storage too
  looked INTEGER NOT NULL DEFAULT 0,  -- and was fetched from there and read to its end
  text BLOB NOT NULL,                 -- sealed
  links INTEGER NOT NULL DEFAULT 0,   -- storage links given out while it was being made
  sent INTEGER NOT NULL DEFAULT 0     -- the whole file reached the storage; it may be read back before it counts as good
) STRICT;
CREATE INDEX IF NOT EXISTS backups_app ON backups (app, at);
CREATE TABLE IF NOT EXISTS storage_drops ( -- old backups that still have to leave the storage
  folder TEXT NOT NULL, name TEXT NOT NULL,
  PRIMARY KEY (folder, name)
) STRICT;
CREATE TABLE IF NOT EXISTS jobs (      -- commands on a timer
  id TEXT PRIMARY KEY,
  app TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  spec BLOB NOT NULL,                 -- sealed: the command can hold a secret
  at TEXT NOT NULL,
  active INTEGER NOT NULL,
  next_at INTEGER NOT NULL,
  UNIQUE (app, name)
) STRICT;
CREATE TABLE IF NOT EXISTS job_runs (
  id TEXT PRIMARY KEY,
  job TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  done_at INTEGER,
  state TEXT NOT NULL CHECK (state IN ('running', 'good', 'failed')),
  why TEXT NOT NULL CHECK (why IN ('timer', 'hand')),
  text BLOB NOT NULL                  -- sealed: the end of what it said
) STRICT;
CREATE INDEX IF NOT EXISTS job_runs_job ON job_runs (job, at);

CREATE TABLE IF NOT EXISTS sites (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  added_at INTEGER NOT NULL,
  at INTEGER,                         -- the last check
  fails INTEGER NOT NULL DEFAULT 0,   -- in a row
  answer TEXT,                        -- "200", or why not
  ms INTEGER
) STRICT;
CREATE TABLE IF NOT EXISTS checks (
  site TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  step INTEGER NOT NULL,
  at INTEGER NOT NULL,
  n INTEGER NOT NULL,
  good INTEGER NOT NULL,
  ms REAL NOT NULL,                   -- of the good ones
  PRIMARY KEY (site, step, at)
) STRICT, WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS problems (
  id TEXT PRIMARY KEY,
  about TEXT NOT NULL,                -- a server or site id
  text TEXT NOT NULL,                 -- for owners; may hold what a server said
  plain TEXT,                         -- for emails and viewers: only words of Burgut and names people typed
  since INTEGER NOT NULL,
  told INTEGER NOT NULL DEFAULT 0
) STRICT;
`;

/** What viewers could do before there were roles: see servers, apps, their backups and jobs, and websites. */
export const VIEWER = { servers: ['read'], apps: ['read'], backups: ['read'], jobs: ['read'], alarms: ['read'] };

/**
 * Version 1 brought roles. The old tables allowed only "owner" and "viewer" as a role; they are made again without that
 * rule, and viewers keep what they could do, as the role "Viewer". Runs once, before the schema.
 */
function roles(db) {
  if (db.prepare('PRAGMA user_version').get().user_version >= 1) return;
  const old = (table) => db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)?.sql ?? '';
  const redo = ['staff', 'invites'].filter((t) => old(t).includes('CHECK (role IN'));
  db.exec('PRAGMA foreign_keys = OFF'); // else dropping the old table would delete everyone's passkeys
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const t of redo) {
      const sql = old(t).replace(/CHECK \(role IN \('owner', 'viewer'\)\)/, '').replace(/CREATE TABLE "?\w+"?/, `CREATE TABLE ${t}_new`);
      db.exec(sql);
      db.exec(`INSERT INTO ${t}_new SELECT * FROM ${t}; DROP TABLE ${t}; ALTER TABLE ${t}_new RENAME TO ${t};`);
    }
    db.exec(SCHEMA);
    db.prepare("INSERT OR IGNORE INTO roles (id, name, rights, servers, apps, added_at) VALUES ('viewer', 'Viewer', ?, '\"all\"', '\"all\"', ?)").run(JSON.stringify(VIEWER), Date.now());
    db.exec('PRAGMA user_version = 1; COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

export function openStore(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON; PRAGMA busy_timeout = 5000;');
  roles(db);
  db.exec(SCHEMA);
  // Columns that came after the first version of a table.
  for (const [table, column, kind] of [['releases', 'files', 'INTEGER'], ['backups', 'links', 'INTEGER NOT NULL DEFAULT 0'], ['backups', 'sent', 'INTEGER NOT NULL DEFAULT 0'], ['problems', 'plain', 'TEXT'], ['staff', 'alarms', 'INTEGER NOT NULL DEFAULT 1'], ['staff', 'password', 'TEXT']]) {
    if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${kind}`);
  }
  const ready = new Map();
  const q = (sql) => ready.get(sql) ?? ready.set(sql, db.prepare(sql)).get(sql);
  return {
    get: (sql, ...args) => q(sql).get(...args),
    all: (sql, ...args) => q(sql).all(...args),
    run: (sql, ...args) => q(sql).run(...args).changes,
    /** All or nothing. `work` must not wait for anything. */
    together(work) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const out = work();
        db.exec('COMMIT');
        return out;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    /** A whole copy in a new file, also while others write. */
    copy: (to) => { rmSync(to, { force: true }); db.prepare('VACUUM INTO ?').run(to); },
    close: () => db.close(),
  };
}
