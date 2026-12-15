import { randomUUID } from 'node:crypto';

const CHANNELS = ['WHATSAPP', 'EMAIL'];

function asIsoString(milliseconds) {
  return new Date(milliseconds).toISOString();
}

export function createNotificationWorker(database, adapters, {
  primaryChannel = 'WHATSAPP',
  maxAttempts = 3,
  leaseDurationMs = 30_000,
  leaseRenewalIntervalMs,
  pollIntervalMs = 1_000,
  clock = Date.now,
} = {}) {
  if (!CHANNELS.includes(primaryChannel)) {
    throw new Error('primaryChannel must be WHATSAPP or EMAIL.');
  }
  if (CHANNELS.some((channel) => typeof adapters[channel]?.sendConfirmation !== 'function')) {
    throw new Error('A sendConfirmation adapter is required for both channels.');
  }
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new Error('maxAttempts must be a positive integer.');
  }
  if (!Number.isFinite(leaseDurationMs) || leaseDurationMs <= 0) {
    throw new Error('leaseDurationMs must be a positive number.');
  }
  const renewalInterval = leaseRenewalIntervalMs
    ?? Math.max(1, Math.floor(leaseDurationMs / 3));
  if (!Number.isFinite(renewalInterval) || renewalInterval <= 0 || renewalInterval >= leaseDurationMs) {
    throw new Error('leaseRenewalIntervalMs must be positive and shorter than leaseDurationMs.');
  }

  const fallbackChannel = CHANNELS.find((channel) => channel !== primaryChannel);
  let stopping = false;
  let loopPromise;

  function claimNextJob() {
    const currentTime = clock();
    const now = asIsoString(currentTime);
    const staleBefore = asIsoString(currentTime - leaseDurationMs);
    database.exec('BEGIN IMMEDIATE');

    try {
      const candidate = database.prepare(`
        SELECT id, appointment_id, status, attempt_count, simulate_primary_failure
        FROM notification_jobs
        WHERE status = 'QUEUED'
          OR (status = 'PROCESSING' AND (claimed_at IS NULL OR claimed_at <= ?))
        ORDER BY created_at, id
        LIMIT 1
      `).get(staleBefore);

      if (!candidate) {
        database.exec('COMMIT');
        return null;
      }

      const attemptCount = candidate.status === 'QUEUED'
        ? candidate.attempt_count + 1
        : candidate.attempt_count;
      const claimToken = randomUUID();
      database.prepare(`
        UPDATE notification_jobs
        SET status = 'PROCESSING', attempt_count = ?, claimed_at = ?, claim_token = ?
        WHERE id = ?
      `).run(attemptCount, now, claimToken, candidate.id);

      const appointment = database.prepare(`
        SELECT id, patient_name, patient_email, patient_phone,
          appointment_local_datetime, appointment_time_zone, appointment_instant
        FROM appointments
        WHERE id = ?
      `).get(candidate.appointment_id);

      database.exec('COMMIT');
      return { ...candidate, attempt_count: attemptCount, appointment, claim_token: claimToken };
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  }

  function renewLease(job) {
    const result = database.prepare(`
      UPDATE notification_jobs
      SET claimed_at = ?
      WHERE id = ? AND status = 'PROCESSING' AND claim_token = ?
    `).run(asIsoString(clock()), job.id, job.claim_token);
    return result.changes === 1;
  }

  function findAcceptedAttempt(jobId, channel) {
    return database.prepare(`
      SELECT provider_message_id
      FROM notification_attempts
      WHERE job_id = ? AND channel = ? AND attempt_status = 'SUCCEEDED'
      ORDER BY attempt_number
      LIMIT 1
    `).get(jobId, channel);
  }

  async function sendChannel(job, channel) {
    const acceptedAttempt = findAcceptedAttempt(job.id, channel);
    if (acceptedAttempt) {
      return { succeeded: true, providerMessageId: acceptedAttempt.provider_message_id };
    }

    const attempt = database.prepare(`
      SELECT id, attempt_status, error_message, provider_message_id
      FROM notification_attempts
      WHERE job_id = ? AND channel = ? AND attempt_number = ?
    `).get(job.id, channel, job.attempt_count);

    if (attempt?.attempt_status === 'SUCCEEDED') {
      return { succeeded: true, providerMessageId: attempt.provider_message_id };
    }
    if (attempt?.attempt_status === 'FAILED') {
      return { succeeded: false, error: attempt.error_message };
    }

    const attemptId = attempt?.id ?? randomUUID();
    if (!attempt) {
      database.prepare(`
        INSERT INTO notification_attempts (
          id, job_id, appointment_id, channel, attempt_number, attempted_at,
          succeeded, attempt_status
        ) VALUES (?, ?, ?, ?, ?, ?, 0, 'STARTED')
      `).run(
        attemptId,
        job.id,
        job.appointment_id,
        channel,
        job.attempt_count,
        asIsoString(clock()),
      );
    }

    let result;
    try {
      if (job.simulate_primary_failure === 1 && channel === primaryChannel) {
        throw new Error('Demo simulation: the primary channel was set to fail.');
      }
      result = await adapters[channel].sendConfirmation(job.appointment, {
        idempotencyKey: `${job.id}:${channel}`,
      });
      if (result?.accepted !== true) {
        throw new Error('Provider did not accept the notification.');
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      database.prepare(`
        UPDATE notification_attempts
        SET succeeded = 0, attempt_status = 'FAILED', error_message = ?
        WHERE id = ?
      `).run(message.slice(0, 1000), attemptId);
      return { succeeded: false, error: message };
    }

    database.prepare(`
      UPDATE notification_attempts
      SET succeeded = 1, attempt_status = 'SUCCEEDED',
        provider_message_id = ?, error_message = NULL
      WHERE id = ?
    `).run(result.providerMessageId ?? null, attemptId);
    return { succeeded: true, providerMessageId: result.providerMessageId ?? null };
  }

  function finishJob(job, status, errorMessage = null) {
    const shouldRetry = status === 'FAILED' && job.attempt_count < maxAttempts;
    const jobStatus = shouldRetry
      ? 'QUEUED'
      : status === 'FAILED' ? 'FAILED' : 'COMPLETED';
    database.exec('BEGIN IMMEDIATE');
    try {
      const update = database.prepare(`
        UPDATE notification_jobs
        SET status = ?, claimed_at = NULL, claim_token = NULL, last_error = ?
        WHERE id = ? AND status = 'PROCESSING' AND claim_token = ?
      `).run(jobStatus, errorMessage, job.id, job.claim_token);
      if (update.changes !== 1) {
        database.exec('COMMIT');
        return { jobId: job.id, status: 'LEASE_LOST' };
      }

      if (!shouldRetry) {
        database.prepare(`
          UPDATE appointments
          SET notification_status = ?
          WHERE id = ?
        `).run(status, job.appointment_id);
      }

      database.exec('COMMIT');
      return {
        jobId: job.id,
        status: shouldRetry ? 'RETRY_QUEUED' : status,
      };
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  }

  async function processNext() {
    const job = claimNextJob();
    if (!job) {
      return null;
    }

    let leaseLost = false;
    let leaseTimer;
    const loseLease = (error) => {
      leaseLost = true;
      clearInterval(leaseTimer);
      if (error) {
        console.error('Failed to renew notification job lease:', error);
      }
    };
    leaseTimer = setInterval(() => {
      try {
        if (!renewLease(job)) {
          loseLease();
        }
      } catch (error) {
        loseLease(error);
      }
    }, renewalInterval);

    try {
      const primary = await sendChannel(job, primaryChannel);
      if (leaseLost) {
        return { jobId: job.id, status: 'LEASE_LOST' };
      }
      if (primary.succeeded) {
        return finishJob(job, 'PRIMARY_SENT');
      }

      const fallback = await sendChannel(job, fallbackChannel);
      if (leaseLost) {
        return { jobId: job.id, status: 'LEASE_LOST' };
      }
      if (fallback.succeeded) {
        return finishJob(job, 'FALLBACK_SENT', primary.error);
      }

      return finishJob(job, 'FAILED', `Primary: ${primary.error}; fallback: ${fallback.error}`);
    } finally {
      clearInterval(leaseTimer);
    }
  }

  async function run() {
    while (!stopping) {
      try {
        const result = await processNext();
        if (result === null) {
          await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
        }
      } catch (error) {
        console.error('Notification worker failed to process a job:', error);
        await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
      }
    }
  }

  return {
    processNext,
    start() {
      if (!loopPromise) {
        stopping = false;
        loopPromise = run();
      }
      return loopPromise;
    },
    async stop() {
      stopping = true;
      await loopPromise;
      loopPromise = undefined;
    },
  };
}
