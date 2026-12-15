import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  createStaticDemoAppointment,
  resolveStaticAppointmentInstant,
} from '../public/pages-demo.js';

const projectDirectory = process.cwd();

test('resolves valid local times and rejects daylight-saving gaps and overlaps', () => {
  assert.equal(
    resolveStaticAppointmentInstant('2026-12-20T14:30', 'America/New_York'),
    '2026-12-20T19:30:00.000Z',
  );
  assert.throws(
    () => resolveStaticAppointmentInstant('2026-11-01T01:30', 'America/New_York'),
    /ambiguous/,
  );
  assert.throws(
    () => resolveStaticAppointmentInstant('2026-03-08T02:30', 'America/New_York'),
    /does not exist/,
  );
  assert.throws(
    () => resolveStaticAppointmentInstant('2026-12-20T14:30', '+05:30'),
    /IANA timezone/,
  );
});

test('stores a successful primary-channel result', () => {
  const values = new Map();
  const appointment = createStaticDemoAppointment({
    patient: { name: 'Primary Demo', email: 'primary@example.com', phone: '+15551234567' },
    appointment: { dateTime: '2026-12-20T14:30', timeZone: 'America/New_York' },
    demo: { simulatePrimaryFailure: false },
  }, {
    storage: {
      getItem: () => null,
      setItem: (key, value) => values.set(key, value),
    },
    idFactory: () => 'primary-demo-id',
    now: () => new Date('2026-12-01T00:00:00.000Z'),
  });

  assert.equal(appointment.notificationStatus, 'PRIMARY_SENT');
  assert.deepEqual(
    appointment.attempts.map(({ channel, status }) => `${channel}:${status}`),
    ['WHATSAPP:SUCCEEDED'],
  );
  assert.deepEqual(
    JSON.parse(values.get('appointment-notification-flow.github-pages.v1')),
    [appointment],
  );
});

test('stores a simulated primary failure and accepted fallback in browser storage', () => {
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
  let id = 0;
  const appointment = createStaticDemoAppointment({
    patient: {
      name: 'Demo Patient',
      email: 'demo@example.com',
      phone: '+15551234567',
    },
    appointment: {
      dateTime: '2026-12-20T14:30',
      timeZone: 'America/New_York',
    },
    demo: { simulatePrimaryFailure: true },
  }, {
    storage,
    idFactory: () => `demo-id-${++id}`,
    now: () => new Date('2026-12-01T00:00:00.000Z'),
  });

  assert.equal(appointment.notificationStatus, 'FALLBACK_SENT');
  assert.deepEqual(
    appointment.attempts.map(({ channel, status }) => `${channel}:${status}`),
    ['WHATSAPP:FAILED', 'EMAIL:SUCCEEDED'],
  );
  assert.equal(appointment.appointment.instant, '2026-12-20T19:30:00.000Z');
  assert.deepEqual(
    JSON.parse(values.get('appointment-notification-flow.github-pages.v1')),
    [appointment],
  );
});

test('builds a GitHub Pages site with the browser-only mode enabled', () => {
  execFileSync(process.execPath, ['scripts/build-pages.js'], {
    cwd: projectDirectory,
    stdio: 'pipe',
  });

  const outputDirectory = join(projectDirectory, 'dist');
  const html = readFileSync(join(outputDirectory, 'index.html'), 'utf8');
  assert.match(html, /name="app-mode" content="github-pages"/);
  assert.match(html, /href="\.\/styles\.css"/);
  assert.match(html, /src="\.\/app\.js"/);
  assert.ok(existsSync(join(outputDirectory, 'app.js')));
  assert.ok(existsSync(join(outputDirectory, 'pages-demo.js')));
  assert.ok(existsSync(join(outputDirectory, 'styles.css')));
  assert.ok(existsSync(join(outputDirectory, '.nojekyll')));
});
