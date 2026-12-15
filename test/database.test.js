import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openDatabase } from '../src/database.js';

test('migrates existing notification jobs and attempts', (t) => {
  const path = join(tmpdir(), `appointment-flow-${randomUUID()}.sqlite`);
  let database;
  t.after(() => {
    database?.close();
    rmSync(path, { force: true });
  });

  const legacyDatabase = new DatabaseSync(path);
  legacyDatabase.exec(`
    CREATE TABLE appointments (
      id TEXT PRIMARY KEY,
      idempotency_key TEXT NOT NULL UNIQUE,
      request_hash TEXT NOT NULL,
      patient_name TEXT NOT NULL,
      patient_email TEXT NOT NULL,
      patient_phone TEXT NOT NULL,
      appointment_local_datetime TEXT NOT NULL,
      appointment_time_zone TEXT NOT NULL,
      appointment_instant TEXT NOT NULL,
      notification_status TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE notification_jobs (
      id TEXT PRIMARY KEY,
      appointment_id TEXT NOT NULL UNIQUE REFERENCES appointments(id),
      status TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE notification_attempts (
      id TEXT PRIMARY KEY,
      appointment_id TEXT NOT NULL REFERENCES appointments(id),
      channel TEXT NOT NULL,
      attempted_at TEXT NOT NULL,
      succeeded INTEGER NOT NULL,
      error_message TEXT
    );
    INSERT INTO appointments VALUES (
      'appointment-1', 'request-1', 'hash', 'Avery', 'avery@example.com',
      '+15551234567', '2026-12-20T14:30:00', 'America/New_York',
      '2026-12-20T19:30:00Z', 'PENDING', '2026-12-01T00:00:00.000Z'
    );
    INSERT INTO notification_jobs VALUES (
      'job-1', 'appointment-1', 'QUEUED', '2026-12-01T00:00:00.000Z'
    );
    INSERT INTO notification_attempts VALUES (
      'attempt-1', 'appointment-1', 'WHATSAPP',
      '2026-12-01T00:00:00.000Z', 1, NULL
    );
  `);
  legacyDatabase.close();

  database = openDatabase(path);

  const jobColumns = database.prepare('PRAGMA table_info(notification_jobs)').all();
  const attempt = database.prepare(
    'SELECT job_id, attempt_number, attempt_status FROM notification_attempts WHERE id = ?',
  ).get('attempt-1');

  assert.ok(jobColumns.some(({ name }) => name === 'attempt_count'));
  assert.ok(jobColumns.some(({ name }) => name === 'claimed_at'));
  assert.ok(jobColumns.some(({ name }) => name === 'simulate_primary_failure'));
  assert.equal(attempt.job_id, null);
  assert.equal(attempt.attempt_number, 1);
  assert.equal(attempt.attempt_status, 'SUCCEEDED');
});
