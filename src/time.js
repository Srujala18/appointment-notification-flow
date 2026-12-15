import { Temporal } from '@js-temporal/polyfill';

const LOCAL_DATE_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/;

function invalidTime(message) {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
}

export function resolveAppointmentTime(dateTime, timeZone) {
  if (typeof dateTime !== 'string' || !LOCAL_DATE_TIME_PATTERN.test(dateTime)) {
    throw invalidTime('dateTime must be a local date-time in YYYY-MM-DDTHH:mm[:ss] format.');
  }

  if (typeof timeZone !== 'string' || timeZone.length === 0) {
    throw invalidTime('timeZone must be an IANA timezone.');
  }
  if (timeZone.startsWith('+') || timeZone.startsWith('-')) {
    throw invalidTime('timeZone must be an IANA timezone, not a UTC offset.');
  }

  try {
    const zonedDateTime = Temporal.ZonedDateTime.from(
      `${dateTime}[${timeZone}]`,
      { disambiguation: 'reject' },
    );

    return zonedDateTime.toInstant().toString();
  } catch {
    throw invalidTime(
      'dateTime and timeZone must identify a valid, unambiguous local time.',
    );
  }
}
