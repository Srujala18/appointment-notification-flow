import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createAppointment,
  getAppointment,
  listAppointments,
  validateAppointmentRequest,
} from './appointments.js';

const MAX_BODY_BYTES = 1024 * 1024;
const PUBLIC_DIRECTORY = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const STATIC_FILES = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/pages-demo.js', ['pages-demo.js', 'text/javascript; charset=utf-8']],
]);

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(payload));
}

async function readJsonBody(request) {
  const chunks = [];
  let size = 0;

  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      const error = new Error('Request body exceeds the 1 MB limit.');
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    const error = new Error('Request body must be valid JSON.');
    error.statusCode = 400;
    throw error;
  }
}

async function serveStatic(pathname, response) {
  const asset = STATIC_FILES.get(pathname);
  if (!asset) {
    return false;
  }

  try {
    const body = await readFile(resolve(PUBLIC_DIRECTORY, asset[0]));
    response.writeHead(200, {
      'content-type': asset[1],
      'cache-control': 'no-cache',
    });
    response.end(body);
    return true;
  } catch (error) {
    console.error(`Failed to serve ${asset[0]}:`, error);
    sendJson(response, 500, { error: 'Unable to load the application UI.' });
    return true;
  }
}

export function createApp(database, { primaryChannel = 'WHATSAPP' } = {}) {
  return createServer(async (request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;

    if (request.method === 'GET' && pathname === '/api/appointments') {
      try {
        sendJson(response, 200, { appointments: listAppointments(database) });
      } catch (error) {
        console.error('Failed to list appointments:', error);
        sendJson(response, 500, { error: 'Unable to load appointments.' });
      }
      return;
    }

    if (request.method === 'GET' && pathname === '/api/config') {
      sendJson(response, 200, {
        primaryChannel,
        fallbackChannel: primaryChannel === 'WHATSAPP' ? 'EMAIL' : 'WHATSAPP',
      });
      return;
    }

    if (request.method === 'POST' && request.url === '/appointments') {
      try {
        const body = await readJsonBody(request);
        const appointment = validateAppointmentRequest(
          body,
          request.headers['idempotency-key'],
        );
        const result = createAppointment(database, appointment);

        if (result.conflict) {
          sendJson(response, 409, {
            error: 'Idempotency-Key has already been used with a different request.',
          });
          return;
        }

        const savedAppointment = getAppointment(database, result.id);
        sendJson(response, result.created ? 201 : 200, {
          id: savedAppointment.id,
          notificationStatus: savedAppointment.notification_status,
          appointment: {
            dateTime: savedAppointment.appointment_local_datetime,
            timeZone: savedAppointment.appointment_time_zone,
            instant: savedAppointment.appointment_instant,
          },
        });
      } catch (error) {
        if (error.statusCode) {
          sendJson(response, error.statusCode, { error: error.message });
        } else {
          console.error('Failed to create appointment:', error);
          sendJson(response, 500, { error: 'Internal server error.' });
        }
      }
      return;
    }

    if (request.method === 'GET' && await serveStatic(pathname, response)) {
      return;
    }

    sendJson(response, 404, { error: 'Not found.' });
  });
}
