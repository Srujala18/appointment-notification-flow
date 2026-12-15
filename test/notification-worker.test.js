import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createAppointment, validateAppointmentRequest } from '../src/appointments.js';
import { openDatabase } from '../src/database.js';
import { createMockChannelAdapters, MockChannelAdapter } from '../src/notification-channels.js';
import { createNotificationWorker } from '../src/notification-worker.js';

function createFixture(t, {
  adapterOptions = {},
  primaryChannel = 'WHATSAPP',
  simulatePrimaryFailure = false,
  maxAttempts = 3,
  workerOptions = {},
} = {}) {
  const database = openDatabase();
  t.after(() => database.close());

  const appointment = validateAppointmentRequest({
    patient: {
      name: 'Avery Patient',
      email: 'avery@example.com',
      phone: '+15551234567',
    },
    appointment: {
      dateTime: '2026-12-20T14:30:00',
      timeZone: 'America/New_York',
    },
    demo: { simulatePrimaryFailure },
  }, `worker-${randomUUID()}`);
  const saved = createAppointment(database, appointment);
  const job = database.prepare(
    'SELECT id, appointment_id FROM notification_jobs WHERE appointment_id = ?',
  ).get(saved.id);
  const adapters = createMockChannelAdapters(adapterOptions);
  const worker = createNotificationWorker(database, adapters, {
    primaryChannel,
    maxAttempts,
    ...workerOptions,
  });

  return { database, job, adapters, worker };
}

function getAppointmentStatus(database, appointmentId) {
  return database.prepare(
    'SELECT notification_status FROM appointments WHERE id = ?',
  ).get(appointmentId).notification_status;
}

function getJob(database, jobId) {
  return database.prepare(
    'SELECT status, attempt_count, last_error FROM notification_jobs WHERE id = ?',
  ).get(jobId);
}

test('sends through the primary channel and does not call fallback', async (t) => {
  const { database, job, adapters, worker } = createFixture(t);

  const result = await worker.processNext();

  assert.equal(result.status, 'PRIMARY_SENT');
  assert.equal(getAppointmentStatus(database, job.appointment_id), 'PRIMARY_SENT');
  assert.equal(getJob(database, job.id).status, 'COMPLETED');
  assert.equal(adapters.WHATSAPP.deliveries, 1);
  assert.equal(adapters.EMAIL.calls, 0);
  assert.equal(database.prepare(
    "SELECT COUNT(*) AS count FROM notification_attempts WHERE attempt_status = 'SUCCEEDED'",
  ).get().count, 1);
});

test('uses fallback when primary fails and records both attempts', async (t) => {
  const { database, job, adapters, worker } = createFixture(t, {
    adapterOptions: { WHATSAPP: { shouldFail: () => true } },
  });

  const result = await worker.processNext();
  const attempts = database.prepare(`
    SELECT channel, attempt_status, error_message
    FROM notification_attempts
    WHERE job_id = ?
  `).all(job.id);

  assert.equal(result.status, 'FALLBACK_SENT');
  assert.equal(getAppointmentStatus(database, job.appointment_id), 'FALLBACK_SENT');
  assert.equal(adapters.WHATSAPP.calls, 1);
  assert.equal(adapters.EMAIL.deliveries, 1);
  assert.deepEqual(
    attempts.map(({ channel, attempt_status }) => `${channel}:${attempt_status}`).sort(),
    ['EMAIL:SUCCEEDED', 'WHATSAPP:FAILED'],
  );
  assert.match(attempts.find(({ channel }) => channel === 'WHATSAPP').error_message, /rejected/);
});

test('supports email as the primary channel with WhatsApp fallback', async (t) => {
  const { database, job, adapters, worker } = createFixture(t, {
    primaryChannel: 'EMAIL',
    adapterOptions: { EMAIL: { shouldFail: () => true } },
  });

  const result = await worker.processNext();

  assert.equal(result.status, 'FALLBACK_SENT');
  assert.equal(getAppointmentStatus(database, job.appointment_id), 'FALLBACK_SENT');
  assert.equal(adapters.EMAIL.calls, 1);
  assert.equal(adapters.WHATSAPP.deliveries, 1);
});

test('records the simulated primary failure and uses fallback', async (t) => {
  const { database, job, adapters, worker } = createFixture(t, {
    simulatePrimaryFailure: true,
  });

  const result = await worker.processNext();
  const attempts = database.prepare(`
    SELECT channel, attempt_status, error_message
    FROM notification_attempts
    WHERE job_id = ?
  `).all(job.id);

  assert.equal(result.status, 'FALLBACK_SENT');
  assert.equal(getAppointmentStatus(database, job.appointment_id), 'FALLBACK_SENT');
  assert.equal(adapters.WHATSAPP.calls, 0);
  assert.equal(adapters.EMAIL.deliveries, 1);
  assert.deepEqual(
    attempts.map(({ channel, attempt_status }) => `${channel}:${attempt_status}`).sort(),
    ['EMAIL:SUCCEEDED', 'WHATSAPP:FAILED'],
  );
  assert.match(attempts.find(({ channel }) => channel === 'WHATSAPP').error_message, /Demo simulation/);
});

test('stops retrying after the configured attempt limit', async (t) => {
  const { database, job, adapters, worker } = createFixture(t, {
    adapterOptions: {
      WHATSAPP: { shouldFail: () => true },
      EMAIL: { shouldFail: () => true },
    },
    maxAttempts: 2,
  });

  assert.equal((await worker.processNext()).status, 'RETRY_QUEUED');
  assert.equal(getJob(database, job.id).status, 'QUEUED');

  const result = await worker.processNext();

  assert.equal(result.status, 'FAILED');
  assert.equal(getAppointmentStatus(database, job.appointment_id), 'FAILED');
  assert.equal(getJob(database, job.id).status, 'FAILED');
  assert.equal(getJob(database, job.id).attempt_count, 2);
  assert.match(getJob(database, job.id).last_error, /Primary:.*fallback:/);
  assert.equal(adapters.WHATSAPP.calls, 2);
  assert.equal(adapters.EMAIL.calls, 2);
  assert.equal(database.prepare(
    "SELECT COUNT(*) AS count FROM notification_attempts WHERE attempt_status = 'FAILED'",
  ).get().count, 4);
});

test('retries failed jobs without duplicating accepted sends', async (t) => {
  const { database, job, adapters, worker } = createFixture(t, {
    adapterOptions: {
      WHATSAPP: { shouldFail: ({ callNumber }) => callNumber <= 2 },
      EMAIL: { shouldFail: ({ callNumber }) => callNumber === 1 },
    },
    maxAttempts: 3,
  });

  assert.equal((await worker.processNext()).status, 'RETRY_QUEUED');
  assert.equal(getJob(database, job.id).status, 'QUEUED');
  assert.equal(getAppointmentStatus(database, job.appointment_id), 'PENDING');

  const retryResult = await worker.processNext();
  assert.equal(retryResult.status, 'FALLBACK_SENT');
  assert.equal(getJob(database, job.id).attempt_count, 2);
  assert.equal(adapters.WHATSAPP.calls, 2);
  assert.equal(adapters.EMAIL.calls, 2);
  assert.equal(adapters.EMAIL.deliveries, 1);
  assert.equal(await worker.processNext(), null);
  assert.equal(adapters.EMAIL.deliveries, 1);
});

test('recovers a stale in-progress claim after worker restart without duplicate sends', async (t) => {
  const { database, job, adapters } = createFixture(t);
  const workerOptions = {
    clock: () => Date.parse('2026-12-15T00:00:00.000Z'),
    leaseDurationMs: 1_000,
  };
  const oldClaim = '2026-12-14T00:00:00.000Z';

  database.prepare(`
    UPDATE notification_jobs
    SET status = 'PROCESSING', attempt_count = 1, claimed_at = ?
    WHERE id = ?
  `).run(oldClaim, job.id);
  database.prepare(`
    INSERT INTO notification_attempts (
      id, job_id, appointment_id, channel, attempt_number, attempted_at,
      succeeded, attempt_status
    ) VALUES (?, ?, ?, 'WHATSAPP', 1, ?, 0, 'STARTED')
  `).run('interrupted-attempt', job.id, job.appointment_id, oldClaim);

  await adapters.WHATSAPP.sendConfirmation({}, {
    idempotencyKey: `${job.id}:WHATSAPP`,
  });
  assert.equal(adapters.WHATSAPP.deliveries, 1);

  const restartedWorker = createNotificationWorker(database, adapters, workerOptions);
  const result = await restartedWorker.processNext();
  assert.equal(result.status, 'PRIMARY_SENT');
  assert.equal(adapters.WHATSAPP.calls, 2);
  assert.equal(adapters.WHATSAPP.deliveries, 1);
  assert.equal(adapters.EMAIL.calls, 0);
  assert.equal(database.prepare(
    'SELECT COUNT(*) AS count FROM notification_attempts WHERE job_id = ?',
  ).get(job.id).count, 1);
});

test('renews the lease during a send longer than the lease duration', async (t) => {
  const { database, job, adapters } = createFixture(t);
  let releaseSend;
  let sendStarted;
  const started = new Promise((resolve) => { sendStarted = resolve; });
  const gate = new Promise((resolve) => { releaseSend = resolve; });
  const blockingAdapter = new MockChannelAdapter('WHATSAPP', {
    shouldFail: async () => {
      sendStarted();
      await gate;
      return false;
    },
  });
  const options = {
    leaseDurationMs: 60,
    leaseRenewalIntervalMs: 10,
  };
  const blockingAdapters = {
    WHATSAPP: blockingAdapter,
    EMAIL: adapters.EMAIL,
  };
  const firstWorker = createNotificationWorker(database, blockingAdapters, options);
  const secondWorker = createNotificationWorker(database, adapters, options);

  const firstRun = firstWorker.processNext();
  await started;
  const claimedAt = database.prepare(
    'SELECT claimed_at FROM notification_jobs WHERE id = ?',
  ).get(job.id).claimed_at;
  await new Promise((resolve) => setTimeout(resolve, 150));
  const renewedAt = database.prepare(
    'SELECT claimed_at FROM notification_jobs WHERE id = ?',
  ).get(job.id).claimed_at;

  assert.ok(Date.parse(renewedAt) > Date.parse(claimedAt));
  assert.equal(getJob(database, job.id).status, 'PROCESSING');
  assert.equal(await secondWorker.processNext(), null);
  assert.equal(blockingAdapter.calls, 1);

  releaseSend();
  assert.equal((await firstRun).status, 'PRIMARY_SENT');
  assert.equal(blockingAdapter.deliveries, 1);
  assert.equal(adapters.EMAIL.calls, 0);
});

test('mock adapter deduplicates simultaneous sends with the same idempotency key', async () => {
  let releaseSend;
  let sendStarted;
  const started = new Promise((resolve) => { sendStarted = resolve; });
  const gate = new Promise((resolve) => { releaseSend = resolve; });
  const adapter = new MockChannelAdapter('EMAIL', {
    shouldFail: async () => {
      sendStarted();
      await gate;
      return false;
    },
  });
  const sendOptions = { idempotencyKey: 'job-1:EMAIL' };

  const firstSend = adapter.sendConfirmation({}, sendOptions);
  await started;
  const secondSend = adapter.sendConfirmation({}, sendOptions);
  assert.equal(adapter.deliveries, 0);
  releaseSend();

  const [firstResult, secondResult] = await Promise.all([firstSend, secondSend]);
  assert.deepEqual(secondResult, firstResult);
  assert.equal(adapter.calls, 2);
  assert.equal(adapter.deliveries, 1);
});
