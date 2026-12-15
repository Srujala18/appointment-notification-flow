import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { openDatabase } from './database.js';
import { createMockChannelAdapters } from './notification-channels.js';
import { createNotificationWorker } from './notification-worker.js';

const projectDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const databasePath = resolve(
  projectDirectory,
  process.env.DATABASE_PATH ?? 'data/appointments.sqlite',
);
mkdirSync(dirname(databasePath), { recursive: true });

const database = openDatabase(databasePath);
const port = Number(process.env.PORT ?? 3000);
const primaryChannel = process.env.PRIMARY_CHANNEL ?? 'WHATSAPP';
const server = createApp(database, { primaryChannel });
const adapters = createMockChannelAdapters();
const worker = createNotificationWorker(database, adapters, {
  primaryChannel,
  maxAttempts: Number(process.env.MAX_NOTIFICATION_ATTEMPTS ?? 3),
});

server.listen(port, () => {
  console.log(`Appointment API listening on http://localhost:${port}`);
});
worker.start();

let shuttingDown = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    worker.stop().then(() => new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    })).then(() => {
      database.close();
    }).catch((error) => {
      console.error('Failed to shut down cleanly:', error);
      process.exitCode = 1;
    });
  });
}
