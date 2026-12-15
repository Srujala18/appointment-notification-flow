# Appointment Notification Flow

An assessment design for accepting an appointment and sending a confirmation through a primary notification channel, with an automatic fallback if the primary send fails.

> **Implementation status:** The browser UI, API, SQLite job worker, mock email/WhatsApp adapters, primary/fallback flow, bounded retries, and attempt tracking are implemented. A GitHub Pages build runs a clearly labeled browser-only simulation; it does not run the Node API, SQLite database, or worker. Live provider integrations and delivery callbacks are not implemented.

## Scope

Keep the demo focused on the notification workflow rather than building a complete booking platform:

- Accept patient contact details and appointment date/time.
- Persist an appointment and enqueue or schedule its notification.
- Send through a configurable primary channel; try the other channel if that send fails.
- Record each attempt and the resulting notification status.
- Use mocked providers for automated tests. Live provider integration should be opt-in.

The proposed default is **WhatsApp first, email fallback**. The channel order should be configurable rather than embedded in the workflow.

## Architecture

```mermaid
flowchart LR
    Client -->|POST /appointments| API
    API -->|save appointment + notification job| Store[(Database)]
    API -->|appointment ID| Client
    Store --> Worker[Notification worker]
    Worker --> Primary{Primary channel}
    Primary -->|success| Sent[Record PRIMARY_SENT]
    Primary -->|failure| Fallback{Fallback channel}
    Fallback -->|success| Recovered[Record FALLBACK_SENT]
    Fallback -->|failure| Failed[Record FAILED]
    Sent --> Store
    Recovered --> Store
    Failed --> Store
```

Current and planned components:

1. **API (implemented)** validates requests, persists appointments, and returns an appointment ID.
2. **Database (implemented)** stores appointments, notification jobs, channel attempts, and notification state.
3. **Worker (implemented)** atomically claims jobs, renews leases during sends, retries a bounded number of times, and reclaims stale claims.
4. **Channel adapters (implemented as mocks)** share `sendConfirmation(appointment, { idempotencyKey })`; the same interface can support future email and WhatsApp providers.
5. **Notification flow (implemented)** sends through the configured primary channel, tries the other channel on failure, and records the outcome.

For a small demo, a simple background worker can process the persisted jobs. A production deployment could move the job to BullMQ, SQS, or an equivalent queue without changing the channel-adapter contract.

## Appointment and notification data

An appointment stores:

- ID and unique idempotency key with a request hash
- Patient name, email, and phone
- Local appointment date/time, IANA timezone, and resolved UTC instant
- Notification status and creation timestamp

The schema includes notification-job and notification-attempt tables. Each channel attempt has its own outcome, error, and provider message ID so a fallback does not overwrite the primary result. Existing databases are migrated when the app starts.

Suggested statuses:

| Status | Meaning |
| --- | --- |
| `PENDING` | Notification has not been processed yet. |
| `PRIMARY_SENT` | The provider accepted the primary-channel send. |
| `FALLBACK_SENT` | The primary send failed and the fallback send was accepted. |
| `FAILED` | Both channel sends failed. |

“Sent” here means **accepted by the provider**, unless delivery callbacks are added. Provider acceptance should not be presented as confirmed delivery.

## API

### `POST /appointments` (implemented)

Send an `Idempotency-Key` header and a JSON request body:

```json
{
  "patient": {
    "name": "Avery Patient",
    "email": "avery@example.com",
    "phone": "+15551234567"
  },
  "appointment": {
    "dateTime": "2026-12-20T14:30:00",
    "timeZone": "America/New_York"
  }
}
```

`dateTime` is a **local wall time** in the supplied IANA `timeZone`; it must not include a UTC offset. The API resolves it to a UTC instant and rejects invalid, ambiguous, or nonexistent local times. In particular, times repeated when clocks move backward and skipped when clocks move forward for daylight saving time are rejected; submit a different, unambiguous appointment time.

The API responds with the appointment ID, initial notification status, and both the submitted local time and resolved instant. Repeating the same request with the same idempotency key returns the existing appointment; using that key for a different request returns `409 Conflict`.

## Run locally

Requires Node.js 24 or later.

```sh
npm ci
npm test
npm start
```

By default, the API listens on port `3000`, stores data in `data/appointments.sqlite`, and starts a worker using mock adapters. Override the port and database path with `PORT` and `DATABASE_PATH`. Set `PRIMARY_CHANNEL` to `WHATSAPP` or `EMAIL` (default `WHATSAPP`); the other channel is used as fallback. `MAX_NOTIFICATION_ATTEMPTS` sets the total bounded job attempts (default `3`).

Example request:

```sh
curl -X POST http://localhost:3000/appointments \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: request-123" \
  -d "{\"patient\":{\"name\":\"Avery Patient\",\"email\":\"avery@example.com\",\"phone\":\"+15551234567\"},\"appointment\":{\"dateTime\":\"2026-12-20T14:30:00\",\"timeZone\":\"America/New_York\"}}"
```

The endpoint stores the appointment and queues a job. The worker processes it asynchronously; mock providers accept sends by default. No live provider calls are made.

Open [http://localhost:3000](http://localhost:3000) to use the browser dashboard. Create an appointment with the form; the activity table updates automatically with the worker's status and each channel attempt. Select **Simulate primary failure** to watch the configured fallback succeed. This switch only simulates a provider failure in the mock workflow; it cannot send real messages.

## Deploy the static demo to GitHub Pages

The GitHub Pages site is a static, browser-only version of the demo. It simulates WhatsApp/email results and stores demo appointments in that browser's local storage; it does not connect to the Node API or share stored appointments between reviewers. Do not enter real patient information.

1. In the repository, open **Settings → Pages** and select **GitHub Actions** as the build and deployment source.
2. Push to `main` or run **Actions → Deploy GitHub Pages → Run workflow**.
3. Wait for the **Deploy GitHub Pages** workflow to finish, then open its deployment URL. For this repository, the expected URL is [https://srujala18.github.io/appointment-notification-flow/](https://srujala18.github.io/appointment-notification-flow/).
4. Share that URL with the reviewer. They can create a sample appointment and select **Simulate primary failure** to see `WhatsApp failed → Email accepted`.

To build the same Pages files locally, run `npm run build:pages`; the deployable static site is written to `dist/`. The regular `npm start` command continues to use the real local API, SQLite database, and background worker with mock providers.

### Mock workflow outcomes

The default mock accepts the primary WhatsApp send:

| Attempts recorded | Appointment status | Job status |
| --- | --- | --- |
| `WHATSAPP: SUCCEEDED` | `PRIMARY_SENT` | `COMPLETED` |

For the fallback path, the worker tests configure the WhatsApp mock to fail and the email mock to accept:

| Attempts recorded | Appointment status | Job status |
| --- | --- | --- |
| `WHATSAPP: FAILED`, then `EMAIL: SUCCEEDED` | `FALLBACK_SENT` | `COMPLETED` |

These are simulated provider outcomes; the running app uses mocks only.

## Configuration and provider safety

The worker passes a stable per-job, per-channel idempotency key to each adapter. The mock adapters deduplicate accepted sends using that key. Any future live adapter must use the provider's idempotency mechanism where available; without provider-side idempotency, a process crash after provider acceptance but before the database records acceptance can still cause a duplicate.

Live provider adapters are not included or enabled. Provider-specific credentials must come from environment configuration and never be committed. WhatsApp integrations must respect recipient consent and any required message templates.

## Reliability and validation

- Retry failed jobs up to `MAX_NOTIFICATION_ATTEMPTS`; jobs remain `PENDING` while retryable and end in `FAILED` when exhausted.
- Claim jobs in a SQLite write transaction, renew leases during provider sends, and reclaim abandoned `PROCESSING` jobs after their lease expires.
- Reuse a stable channel idempotency key during job retries and record each attempt, including failures.
- Validate contacts and appointment time/timezone before enqueueing.
- Distinguish provider acceptance from actual delivery when callbacks are available.

## Test scenarios

Automated tests should use mocked providers and cover:

1. Primary succeeds; fallback is not called. **Covered.**
2. Primary fails; fallback succeeds and both attempts are recorded. **Covered.**
3. Both channels fail; retry exhaustion and final status are recorded. **Covered.**
4. Failed jobs retry without duplicating accepted sends. **Covered.**
5. In-flight sends outlast the lease without a second worker reclaiming the job; mock adapters deduplicate concurrent requests. **Covered.**
6. Stale job claims are recovered after worker restart. **Covered.**
7. Invalid request data and repeated idempotency keys are handled. **Covered.**
8. Appointment time and timezone are preserved and DST-invalid times are rejected. **Covered.**

## Suggested implementation order

1. Define the appointment data model and `POST /appointments`. **Done.**
2. Add the provider interface and mocked email/WhatsApp adapters. **Done.**
3. Implement primary send, fallback, attempt history, and status transitions. **Done.**
4. Add focused tests for the workflow and reliability cases. **Done.**
5. Add live-provider adapters only after configuring credentials, consent, and provider-specific idempotency behavior.
