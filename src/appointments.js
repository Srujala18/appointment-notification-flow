import { createHash, randomUUID } from 'node:crypto';
import { resolveAppointmentTime } from './time.js';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_PATTERN = /^\+[1-9]\d{7,14}$/;

function invalidRequest(message) {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function validateAppointmentRequest(body, idempotencyKey) {
  if (
    typeof idempotencyKey !== 'string'
    || idempotencyKey.trim().length === 0
    || idempotencyKey.length > 200
  ) {
    throw invalidRequest('A valid Idempotency-Key header is required.');
  }

  if (!isRecord(body) || !isRecord(body.patient) || !isRecord(body.appointment)) {
    throw invalidRequest('Request must include patient and appointment objects.');
  }
  if (
    body.demo !== undefined
    && (!isRecord(body.demo) || typeof body.demo.simulatePrimaryFailure !== 'boolean')
  ) {
    throw invalidRequest('demo.simulatePrimaryFailure must be a boolean when provided.');
  }

  const { name, email, phone } = body.patient;
  if (typeof name !== 'string' || name.trim().length === 0 || name.length > 200) {
    throw invalidRequest('patient.name must be a non-empty string of at most 200 characters.');
  }
  if (typeof email !== 'string' || !EMAIL_PATTERN.test(email)) {
    throw invalidRequest('patient.email must be a valid email address.');
  }
  if (typeof phone !== 'string' || !PHONE_PATTERN.test(phone)) {
    throw invalidRequest('patient.phone must be an E.164 phone number.');
  }

  const { dateTime, timeZone } = body.appointment;
  const appointmentInstant = resolveAppointmentTime(dateTime, timeZone);

  return {
    idempotencyKey: idempotencyKey.trim(),
    patientName: name.trim(),
    patientEmail: email,
    patientPhone: phone,
    appointmentDateTime: dateTime,
    appointmentTimeZone: timeZone,
    appointmentInstant,
    simulatePrimaryFailure: body.demo?.simulatePrimaryFailure === true,
  };
}

export function createAppointment(database, appointment) {
  const requestHash = createHash('sha256')
    .update(JSON.stringify(appointment))
    .digest('hex');
  const findExisting = database.prepare(
    'SELECT id, request_hash FROM appointments WHERE idempotency_key = ?',
  );
  const insertAppointment = database.prepare(`
    INSERT INTO appointments (
      id, idempotency_key, request_hash, patient_name, patient_email, patient_phone,
      appointment_local_datetime, appointment_time_zone, appointment_instant,
      notification_status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?)
  `);
  const insertJob = database.prepare(
    `INSERT INTO notification_jobs (
      id, appointment_id, status, created_at, simulate_primary_failure
    ) VALUES (?, ?, 'QUEUED', ?, ?)`,
  );

  database.exec('BEGIN IMMEDIATE');
  try {
    const existing = findExisting.get(appointment.idempotencyKey);
    if (existing) {
      if (existing.request_hash !== requestHash) {
        database.exec('COMMIT');
        return { conflict: true };
      }

      database.exec('COMMIT');
      return { id: existing.id, created: false };
    }

    const id = randomUUID();
    const now = new Date().toISOString();
    insertAppointment.run(
      id,
      appointment.idempotencyKey,
      requestHash,
      appointment.patientName,
      appointment.patientEmail,
      appointment.patientPhone,
      appointment.appointmentDateTime,
      appointment.appointmentTimeZone,
      appointment.appointmentInstant,
      now,
    );
    insertJob.run(
      randomUUID(),
      id,
      now,
      appointment.simulatePrimaryFailure ? 1 : 0,
    );
    database.exec('COMMIT');
    return { id, created: true };
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

export function getAppointment(database, id) {
  return database.prepare(`
    SELECT id, patient_name, patient_email, patient_phone,
      appointment_local_datetime, appointment_time_zone, appointment_instant,
      notification_status, created_at
    FROM appointments
    WHERE id = ?
  `).get(id);
}

export function listAppointments(database) {
  const appointments = database.prepare(`
    SELECT id, patient_name, patient_email, patient_phone,
      appointment_local_datetime, appointment_time_zone, appointment_instant,
      notification_status, created_at
    FROM appointments
    ORDER BY created_at DESC, id DESC
  `).all();
  const attempts = database.prepare(`
    SELECT channel, attempt_status, attempted_at, error_message, provider_message_id
    FROM notification_attempts
    WHERE appointment_id = ?
    ORDER BY attempted_at, rowid
  `);

  return appointments.map((appointment) => ({
    id: appointment.id,
    patient: {
      name: appointment.patient_name,
      email: appointment.patient_email,
      phone: appointment.patient_phone,
    },
    appointment: {
      dateTime: appointment.appointment_local_datetime,
      timeZone: appointment.appointment_time_zone,
      instant: appointment.appointment_instant,
    },
    notificationStatus: appointment.notification_status,
    createdAt: appointment.created_at,
    attempts: attempts.all(appointment.id).map((attempt) => ({
      channel: attempt.channel,
      status: attempt.attempt_status,
      attemptedAt: attempt.attempted_at,
      error: attempt.error_message,
      providerMessageId: attempt.provider_message_id,
    })),
  }));
}
