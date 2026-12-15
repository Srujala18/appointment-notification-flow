function utcEpoch({ year, month, day, hour, minute }) {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, 0, 0);
  return date.getTime();
}

function localDateTimeParts(dateTime) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(dateTime);
  if (!match) {
    throw new Error('Enter a valid local appointment date and time.');
  }

  const [, yearText, monthText, dayText, hourText, minuteText] = match;
  const target = {
    year: Number(yearText),
    month: Number(monthText),
    day: Number(dayText),
    hour: Number(hourText),
    minute: Number(minuteText),
  };
  if (target.hour > 23 || target.minute > 59) {
    throw new Error('Enter a valid local appointment date and time.');
  }
  const localEpoch = utcEpoch(target);
  const formattedTarget = new Date(localEpoch);
  if (
    formattedTarget.getUTCFullYear() !== target.year
    || formattedTarget.getUTCMonth() + 1 !== target.month
    || formattedTarget.getUTCDate() !== target.day
    || formattedTarget.getUTCHours() !== target.hour
    || formattedTarget.getUTCMinutes() !== target.minute
  ) {
    throw new Error('Enter a valid local appointment date and time.');
  }
  return { target, localEpoch };
}

export function resolveStaticAppointmentInstant(dateTime, timeZone) {
  const { target, localEpoch } = localDateTimeParts(dateTime);
  if (typeof timeZone !== 'string' || timeZone.length === 0 || /^[+-]/.test(timeZone)) {
    throw new Error('Enter a valid IANA timezone.');
  }
  let formatter;
  try {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
  } catch {
    throw new Error('Enter a valid IANA timezone.');
  }

  const getLocalEpoch = (epoch) => {
    const parts = Object.fromEntries(
      formatter.formatToParts(new Date(epoch))
        .filter(({ type }) => type !== 'literal')
        .map(({ type, value }) => [type, Number(value)]),
    );
    return utcEpoch(parts);
  };
  const possibleOffsets = new Set();
  for (let hours = -48; hours <= 48; hours += 6) {
    const probe = localEpoch + hours * 60 * 60 * 1000;
    possibleOffsets.add(getLocalEpoch(probe) - probe);
  }

  const matches = [...possibleOffsets]
    .map((offset) => localEpoch - offset)
    .filter((candidate) => getLocalEpoch(candidate) === localEpoch);
  const uniqueMatches = [...new Set(matches)];

  if (uniqueMatches.length === 0) {
    throw new Error('That local time does not exist in this timezone because of a daylight-saving change.');
  }
  if (uniqueMatches.length > 1) {
    throw new Error('That local time is ambiguous in this timezone because of a daylight-saving change.');
  }

  return new Date(uniqueMatches[0]).toISOString();
}

export function createStaticDemoAppointment(request, {
  storage,
  primaryChannel = 'WHATSAPP',
  idFactory = () => crypto.randomUUID(),
  now = () => new Date(),
}) {
  const fallbackChannel = primaryChannel === 'WHATSAPP' ? 'EMAIL' : 'WHATSAPP';
  const simulateFailure = request.demo.simulatePrimaryFailure;
  const appointment = {
    id: idFactory(),
    patient: request.patient,
    appointment: {
      ...request.appointment,
      instant: resolveStaticAppointmentInstant(
        request.appointment.dateTime,
        request.appointment.timeZone,
      ),
    },
    notificationStatus: simulateFailure ? 'FALLBACK_SENT' : 'PRIMARY_SENT',
    createdAt: now().toISOString(),
    attempts: simulateFailure
      ? [
        {
          channel: primaryChannel,
          status: 'FAILED',
          attemptedAt: now().toISOString(),
          error: 'Demo simulation: the primary channel was set to fail.',
          providerMessageId: null,
        },
        {
          channel: fallbackChannel,
          status: 'SUCCEEDED',
          attemptedAt: now().toISOString(),
          error: null,
          providerMessageId: `pages-demo-${idFactory()}`,
        },
      ]
      : [
        {
          channel: primaryChannel,
          status: 'SUCCEEDED',
          attemptedAt: now().toISOString(),
          error: null,
          providerMessageId: `pages-demo-${idFactory()}`,
        },
      ],
  };
  const existing = JSON.parse(storage.getItem('appointment-notification-flow.github-pages.v1') || '[]');
  if (!Array.isArray(existing)) {
    throw new Error('Browser demo data is invalid. Clear this site’s local storage and try again.');
  }
  storage.setItem(
    'appointment-notification-flow.github-pages.v1',
    JSON.stringify([appointment, ...existing]),
  );
  return appointment;
}
