import { DatabaseSync } from 'node:sqlite';

export function openDatabase(path = ':memory:') {
  const database = new DatabaseSync(path);
  database.exec('PRAGMA foreign_keys = ON');
  database.exec(`
    CREATE TABLE IF NOT EXISTS appointments (
      id TEXT PRIMARY KEY,
      idempotency_key TEXT NOT NULL UNIQUE,
      request_hash TEXT NOT NULL,
      patient_name TEXT NOT NULL,
      patient_email TEXT NOT NULL,
      patient_phone TEXT NOT NULL,
      appointment_local_datetime TEXT NOT NULL,
      appointment_time_zone TEXT NOT NULL,
      appointment_instant TEXT NOT NULL,
      notification_status TEXT NOT NULL CHECK (
        notification_status IN ('PENDING', 'PRIMARY_SENT', 'FALLBACK_SENT', 'FAILED')
      ),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notification_jobs (
      id TEXT PRIMARY KEY,
      appointment_id TEXT NOT NULL UNIQUE REFERENCES appointments(id),
      status TEXT NOT NULL CHECK (status IN ('QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED')),
      created_at TEXT NOT NULL,
      attempt_count INTEGER NOT NULL DEFAULT 0,
      claimed_at TEXT,
      claim_token TEXT,
      last_error TEXT,
      simulate_primary_failure INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS notification_attempts (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL REFERENCES notification_jobs(id),
      appointment_id TEXT NOT NULL REFERENCES appointments(id),
      channel TEXT NOT NULL CHECK (channel IN ('WHATSAPP', 'EMAIL')),
      attempt_number INTEGER NOT NULL,
      attempted_at TEXT NOT NULL,
      succeeded INTEGER NOT NULL CHECK (succeeded IN (0, 1)),
      attempt_status TEXT NOT NULL CHECK (attempt_status IN ('STARTED', 'SUCCEEDED', 'FAILED')),
      provider_message_id TEXT,
      error_message TEXT,
      UNIQUE(job_id, channel, attempt_number)
    );
  `);

  ensureColumn(database, 'notification_jobs', 'attempt_count', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(database, 'notification_jobs', 'claimed_at', 'TEXT');
  ensureColumn(database, 'notification_jobs', 'claim_token', 'TEXT');
  ensureColumn(database, 'notification_jobs', 'last_error', 'TEXT');
  ensureColumn(database, 'notification_jobs', 'simulate_primary_failure', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(database, 'notification_attempts', 'job_id', 'TEXT REFERENCES notification_jobs(id)');
  ensureColumn(database, 'notification_attempts', 'attempt_number', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn(database, 'notification_attempts', 'attempt_status', "TEXT NOT NULL DEFAULT 'STARTED'");
  ensureColumn(database, 'notification_attempts', 'provider_message_id', 'TEXT');
  database.exec(`
    UPDATE notification_attempts
    SET attempt_status = CASE WHEN succeeded = 1 THEN 'SUCCEEDED' ELSE 'FAILED' END
    WHERE job_id IS NULL AND attempt_status = 'STARTED';
    CREATE UNIQUE INDEX IF NOT EXISTS notification_attempt_job_channel_number
      ON notification_attempts(job_id, channel, attempt_number)
      WHERE job_id IS NOT NULL;
  `);

  return database;
}

function ensureColumn(database, table, column, definition) {
  const columns = database.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some((entry) => entry.name === column)) {
    database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}
