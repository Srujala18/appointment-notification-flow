import { randomUUID } from 'node:crypto';

export class MockChannelAdapter {
  constructor(channel, { shouldFail = () => false } = {}) {
    this.channel = channel;
    this.shouldFail = shouldFail;
    this.calls = 0;
    this.deliveries = 0;
    this.acceptedByKey = new Map();
    this.inFlightByKey = new Map();
  }

  async sendConfirmation(appointment, { idempotencyKey }) {
    this.calls += 1;
    const priorAcceptance = this.acceptedByKey.get(idempotencyKey);
    if (priorAcceptance) {
      return priorAcceptance;
    }

    const pendingSend = this.inFlightByKey.get(idempotencyKey);
    if (pendingSend) {
      return pendingSend;
    }

    const callNumber = this.calls;
    const send = (async () => {
      if (await this.shouldFail({ appointment, callNumber })) {
        throw new Error(`Mock ${this.channel.toLowerCase()} provider rejected the send.`);
      }

      const acceptance = {
        accepted: true,
        providerMessageId: `mock-${this.channel.toLowerCase()}-${randomUUID()}`,
      };
      this.acceptedByKey.set(idempotencyKey, acceptance);
      this.deliveries += 1;
      return acceptance;
    })();

    this.inFlightByKey.set(idempotencyKey, send);
    try {
      return await send;
    } finally {
      if (this.inFlightByKey.get(idempotencyKey) === send) {
        this.inFlightByKey.delete(idempotencyKey);
      }
    }
  }
}

export function createMockChannelAdapters(options = {}) {
  return {
    WHATSAPP: new MockChannelAdapter('WHATSAPP', options.WHATSAPP),
    EMAIL: new MockChannelAdapter('EMAIL', options.EMAIL),
  };
}
