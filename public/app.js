import { createStaticDemoAppointment } from './pages-demo.js';

const form = document.querySelector('#appointment-form');
const formMessage = document.querySelector('#form-message');
const submitButton = document.querySelector('#submit-button');
const tableBody = document.querySelector('#appointment-rows');
const emptyState = document.querySelector('#empty-state');
const resultsCount = document.querySelector('#results-count');
const refreshButton = document.querySelector('#refresh-button');
const timeZoneInput = document.querySelector('#appointment-timezone');
const isGitHubPagesDemo = document.querySelector('meta[name="app-mode"]')?.content === 'github-pages';
const PAGE_DEMO_STORAGE_KEY = 'appointment-notification-flow.github-pages.v1';

const statusLabels = {
  PENDING: 'In progress',
  PRIMARY_SENT: 'Primary sent',
  FALLBACK_SENT: 'Fallback sent',
  FAILED: 'Failed',
};

function createElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function setFormMessage(message, isError = false) {
  formMessage.textContent = message;
  formMessage.classList.toggle('error', isError);
}

function formatAppointment(appointment) {
  const instant = new Date(appointment.instant);
  const date = new Intl.DateTimeFormat(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: appointment.timeZone,
  }).format(instant);
  const time = new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: appointment.timeZone,
  }).format(instant);
  return { date, time };
}

function renderAttempts(attempts) {
  if (attempts.length === 0) {
    return 'Waiting for worker…';
  }

  return attempts.map((attempt) => {
    const channel = attempt.channel === 'WHATSAPP' ? 'WhatsApp' : 'Email';
    const success = attempt.status === 'SUCCEEDED';
    const label = success ? 'accepted' : attempt.status === 'FAILED' ? 'failed' : 'sending';
    return `${channel} ${label}`;
  }).join(' · ');
}

function renderAppointment(appointment) {
  const row = document.createElement('tr');

  const patientCell = createElement('td', 'patient-cell');
  patientCell.append(
    createElement('strong', '', appointment.patient.name),
    createElement('span', '', appointment.patient.email),
  );

  const dateTime = formatAppointment(appointment.appointment);
  const appointmentCell = createElement('td', 'appointment-cell');
  appointmentCell.append(
    createElement('strong', '', dateTime.date),
    createElement('span', '', `${dateTime.time} · ${appointment.appointment.timeZone}`),
  );

  const notificationCell = createElement('td', 'status-stack');
  const badge = createElement(
    'span',
    `status-badge ${appointment.notificationStatus.toLowerCase().replace('_', '-')}`,
    statusLabels[appointment.notificationStatus] ?? appointment.notificationStatus,
  );
  const attempts = createElement('span', 'attempt-line');
  const attemptList = appointment.attempts;
  if (attemptList.length === 0) {
    attempts.textContent = renderAttempts(attemptList);
  } else {
    attemptList.forEach((attempt, index) => {
      if (index > 0) attempts.append(document.createTextNode(' · '));
      const channel = attempt.channel === 'WHATSAPP' ? 'WhatsApp' : 'Email';
      const succeeded = attempt.status === 'SUCCEEDED';
      const status = attempt.status === 'STARTED' ? 'sending' : succeeded ? 'accepted' : 'failed';
      attempts.append(createElement(
        'span',
        succeeded ? 'attempt-success' : attempt.status === 'FAILED' ? 'attempt-failure' : '',
        `${channel} ${status}`,
      ));
    });
  }
  notificationCell.append(badge, attempts);
  row.append(patientCell, appointmentCell, notificationCell);
  return row;
}

function renderAppointments(appointments) {
  tableBody.replaceChildren(...appointments.map(renderAppointment));
  emptyState.hidden = appointments.length > 0;
  document.querySelector('table').hidden = appointments.length === 0;
  document.querySelector('#stat-total').textContent = String(appointments.length);
  document.querySelector('#stat-pending').textContent = String(
    appointments.filter(({ notificationStatus }) => notificationStatus === 'PENDING').length,
  );
  document.querySelector('#stat-confirmed').textContent = String(
    appointments.filter(({ notificationStatus }) => (
      notificationStatus === 'PRIMARY_SENT' || notificationStatus === 'FALLBACK_SENT'
    )).length,
  );
  document.querySelector('#stat-failed').textContent = String(
    appointments.filter(({ notificationStatus }) => notificationStatus === 'FAILED').length,
  );
  document.querySelector('#nav-count').textContent = String(appointments.length);
  resultsCount.textContent = `Showing ${appointments.length} appointment${appointments.length === 1 ? '' : 's'}`;
}

async function loadAppointments() {
  if (isGitHubPagesDemo) {
    const storedAppointments = localStorage.getItem(PAGE_DEMO_STORAGE_KEY);
    renderAppointments(storedAppointments ? JSON.parse(storedAppointments) : []);
    return;
  }

  const response = await fetch('/api/appointments', { headers: { accept: 'application/json' } });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'Unable to load appointments.');
  renderAppointments(data.appointments);
}

async function loadConfiguration() {
  if (isGitHubPagesDemo) {
    updateChannelLabels('WHATSAPP', 'EMAIL');
    return;
  }

  const response = await fetch('/api/config', { headers: { accept: 'application/json' } });
  const config = await response.json();
  if (!response.ok) throw new Error(config.error ?? 'Unable to load notification configuration.');
  updateChannelLabels(config.primaryChannel, config.fallbackChannel);
}

function updateChannelLabels(primaryChannel, fallbackChannel) {
  const channels = {
    WHATSAPP: 'WhatsApp',
    EMAIL: 'Email',
  };
  document.querySelector('#primary-channel').textContent = channels[primaryChannel];
  document.querySelector('#fallback-channel').textContent = channels[fallbackChannel];
}

function showLoadError() {
  setFormMessage('Could not refresh appointment activity. Please try again.', true);
}

function setFormDefaults() {
  timeZoneInput.value = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const defaultDate = new Date();
  defaultDate.setDate(defaultDate.getDate() + 1);
  defaultDate.setHours(9, 0, 0, 0);
  const localDateTime = new Date(defaultDate.getTime() - defaultDate.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
  document.querySelector('#appointment-date').value = localDateTime.slice(0, 10);
  document.querySelector('#appointment-time').value = localDateTime.slice(11, 16);
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!form.reportValidity()) return;

  const values = new FormData(form);
  const appointment = {
    patient: {
      name: values.get('name').trim(),
      email: values.get('email').trim(),
      phone: values.get('phone').trim(),
    },
    appointment: {
      dateTime: `${values.get('date')}T${values.get('time')}`,
      timeZone: values.get('timeZone').trim(),
    },
    demo: {
      simulatePrimaryFailure: values.get('simulatePrimaryFailure') === 'on',
    },
  };

  submitButton.disabled = true;
  submitButton.querySelector('span').textContent = 'Adding appointment…';
  setFormMessage('');

  try {
    if (isGitHubPagesDemo) {
      const savedAppointment = createStaticDemoAppointment(appointment, {
        storage: localStorage,
      });
      form.reset();
      setFormDefaults();
      setFormMessage(savedAppointment.notificationStatus === 'FALLBACK_SENT'
        ? 'Primary failure simulated. The mock email fallback was accepted.'
        : 'Mock WhatsApp confirmation accepted successfully.');
      await loadAppointments();
      return;
    }

    const response = await fetch('/appointments', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': crypto.randomUUID(),
      },
      body: JSON.stringify(appointment),
    });
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.error ?? 'Unable to create appointment.');
    }

    form.reset();
    setFormDefaults();
    setFormMessage(appointment.demo.simulatePrimaryFailure
      ? 'Appointment added. Simulating a primary failure so you can see the fallback.'
      : 'Appointment added. The mock notification worker is processing it now.');
    await loadAppointments();
  } catch (error) {
    setFormMessage(error.message, true);
  } finally {
    submitButton.disabled = false;
    submitButton.querySelector('span').textContent = 'Create appointment';
  }
});

refreshButton.addEventListener('click', () => {
  loadAppointments().catch(showLoadError);
});

document.querySelector('#empty-create-button').addEventListener('click', () => {
  document.querySelector('#patient-name').focus();
});

document.querySelector('#today-date').textContent = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
}).format(new Date());
setFormDefaults();

if (isGitHubPagesDemo) {
  document.querySelector('#environment-label').textContent = 'GitHub Pages demo';
  document.querySelector('#sandbox-status').lastChild.textContent = ' Browser-only simulation';
  document.querySelector('#deployment-mode').lastChild.textContent = ' GitHub Pages · Browser-only mock';
}

Promise.all([loadConfiguration(), loadAppointments()]).catch(showLoadError);
if (!isGitHubPagesDemo) {
  window.setInterval(() => loadAppointments().catch(showLoadError), 3_000);
}
