import { createServer } from 'node:http';
import { createAppointment, getAppointment, validateAppointmentRequest } from './appointments.js';

const MAX_BODY_BYTES = 1024 * 1024;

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

export function createApp(database) {
  return createServer(async (request, response) => {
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

    sendJson(response, 404, { error: 'Not found.' });
  });
}
