import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { createApp } from '../src/app.js';
import { openDatabase } from '../src/database.js';

let database;
let server;
let baseUrl;

beforeEach(async () => {
  database = openDatabase();
  server = createApp(database);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterEach(async () => {
  await new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
  database.close();
});

function requestAppointment(key, overrides = {}) {
  const body = {
    patient: {
      name: 'Avery Patient',
      email: 'avery@example.com',
      phone: '+15551234567',
    },
    appointment: {
      dateTime: '2026-12-20T14:30:00',
      timeZone: 'America/New_York',
    },
    ...overrides,
  };

  return fetch(`${baseUrl}/appointments`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'idempotency-key': key,
    },
    body: JSON.stringify(body),
  });
}

test('creates an appointment and a queued notification job', async () => {
  const response = await requestAppointment('create-1');
  const body = await response.json();

  assert.equal(response.status, 201);
  assert.equal(body.notificationStatus, 'PENDING');
  assert.equal(body.appointment.dateTime, '2026-12-20T14:30:00');
  assert.equal(body.appointment.timeZone, 'America/New_York');
  assert.equal(body.appointment.instant, '2026-12-20T19:30:00Z');
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM appointments').get().count, 1);
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM notification_jobs').get().count, 1);

  const listResponse = await fetch(`${baseUrl}/api/appointments`);
  const listBody = await listResponse.json();
  assert.equal(listResponse.status, 200);
  assert.equal(listBody.appointments.length, 1);
  assert.equal(listBody.appointments[0].patient.name, 'Avery Patient');
  assert.equal(listBody.appointments[0].notificationStatus, 'PENDING');
  assert.deepEqual(listBody.appointments[0].attempts, []);
});

test('serves the UI and exposes the configured notification channels', async () => {
  const pageResponse = await fetch(baseUrl);
  const html = await pageResponse.text();
  const demoModuleResponse = await fetch(`${baseUrl}/pages-demo.js`);
  const configResponse = await fetch(`${baseUrl}/api/config`);
  const config = await configResponse.json();

  assert.equal(pageResponse.status, 200);
  assert.match(pageResponse.headers.get('content-type'), /text\/html/);
  assert.match(html, /Create appointment/);
  assert.equal(demoModuleResponse.status, 200);
  assert.match(await demoModuleResponse.text(), /resolveStaticAppointmentInstant/);
  assert.equal(configResponse.status, 200);
  assert.deepEqual(config, { primaryChannel: 'WHATSAPP', fallbackChannel: 'EMAIL' });
});

test('replays the same idempotent request without creating another job', async () => {
  const first = await requestAppointment('replay-1');
  const firstBody = await first.json();
  const replay = await requestAppointment('replay-1');
  const replayBody = await replay.json();

  assert.equal(replay.status, 200);
  assert.equal(replayBody.id, firstBody.id);
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM notification_jobs').get().count, 1);
});

test('rejects reuse of an idempotency key with a different request', async () => {
  await requestAppointment('conflict-1');
  const response = await requestAppointment('conflict-1', {
    patient: {
      name: 'Different Patient',
      email: 'different@example.com',
      phone: '+15551234568',
    },
  });

  assert.equal(response.status, 409);
});

test('rejects ambiguous/nonexistent times and non-IANA timezone offsets', async () => {
  const cases = [
    ['ambiguous fall-back time', '2026-11-01T01:30:00', 'America/New_York'],
    ['nonexistent spring-forward time', '2026-03-08T02:30:00', 'America/New_York'],
    ['UTC offset instead of IANA timezone', '2026-12-20T14:30:00', '+05:30'],
  ];

  for (const [name, dateTime, timeZone] of cases) {
    const response = await requestAppointment(`dst-${name}`, {
      appointment: { dateTime, timeZone },
    });

    assert.equal(response.status, 400);
  }

  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM notification_jobs').get().count, 0);
});

test('rejects requests without an idempotency key', async () => {
  const response = await fetch(`${baseUrl}/appointments`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      patient: {
        name: 'Avery Patient',
        email: 'avery@example.com',
        phone: '+15551234567',
      },
      appointment: {
        dateTime: '2026-12-20T14:30:00',
        timeZone: 'America/New_York',
      },
    }),
  });

  assert.equal(response.status, 400);
});
