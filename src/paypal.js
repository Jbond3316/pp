'use strict';

const BASE_URLS = {
  sandbox: 'https://api-m.sandbox.paypal.com',
  live: 'https://api-m.paypal.com',
};

class PayPalError extends Error {
  constructor(message, { status, body } = {}) {
    super(message);
    this.name = 'PayPalError';
    this.status = status;
    this.body = body;
  }
}

class PayPalClient {
  constructor({ clientId, clientSecret, env = 'sandbox' } = {}) {
    if (!clientId || !clientSecret) {
      throw new Error(
        'PayPal credentials missing. Set PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET in your .env file.'
      );
    }
    this.clientId = clientId;
    this.clientSecret = clientSecret;
    this.env = env === 'live' ? 'live' : 'sandbox';
    this.baseUrl = BASE_URLS[this.env];
    this._token = null;
    this._tokenExpiresAt = 0;
  }

  async getAccessToken() {
    const now = Date.now();
    // Refresh 60s before expiry to avoid edge-of-window failures.
    if (this._token && now < this._tokenExpiresAt - 60_000) {
      return this._token;
    }
    const credentials = Buffer.from(
      `${this.clientId}:${this.clientSecret}`
    ).toString('base64');
    const res = await fetch(`${this.baseUrl}/v1/oauth2/token`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${credentials}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new PayPalError('Failed to obtain PayPal access token', {
        status: res.status,
        body,
      });
    }
    this._token = body.access_token;
    this._tokenExpiresAt = now + body.expires_in * 1000;
    return this._token;
  }

  async _request(method, path, { body, headers = {} } = {}) {
    const token = await this.getAccessToken();
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let parsed = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = { raw: text };
      }
    }
    if (!res.ok) {
      const msg =
        parsed?.message ||
        parsed?.name ||
        `PayPal API request failed (${res.status})`;
      throw new PayPalError(msg, { status: res.status, body: parsed });
    }
    return parsed;
  }

  /**
   * Create a batch payout to one or more recipients identified by email.
   * @param {Object} opts
   * @param {string} opts.senderBatchId  Idempotency key for the whole batch.
   * @param {string} [opts.emailSubject]
   * @param {string} [opts.emailMessage]
   * @param {Array<{ email: string, amount: string|number, currency?: string, note?: string, senderItemId?: string }>} opts.recipients
   */
  async createPayout({
    senderBatchId,
    emailSubject = 'You have a payment',
    emailMessage = 'Thanks for your business.',
    recipients,
  }) {
    if (!Array.isArray(recipients) || recipients.length === 0) {
      throw new Error('At least one recipient is required.');
    }
    const items = recipients.map((r, idx) => {
      if (!r.email) throw new Error(`Recipient #${idx + 1} is missing an email.`);
      const amount = Number(r.amount);
      if (!Number.isFinite(amount) || amount <= 0) {
        throw new Error(
          `Recipient #${idx + 1} (${r.email}) has an invalid amount.`
        );
      }
      return {
        recipient_type: 'EMAIL',
        amount: {
          value: amount.toFixed(2),
          currency: (r.currency || 'USD').toUpperCase(),
        },
        receiver: r.email,
        note: r.note || emailMessage,
        sender_item_id: r.senderItemId || `${senderBatchId}-item-${idx + 1}`,
      };
    });

    return this._request('POST', '/v1/payments/payouts', {
      body: {
        sender_batch_header: {
          sender_batch_id: senderBatchId,
          email_subject: emailSubject,
          email_message: emailMessage,
        },
        items,
      },
    });
  }

  async getPayoutBatch(payoutBatchId, { page = 1, pageSize = 100 } = {}) {
    const qs = new URLSearchParams({
      page: String(page),
      page_size: String(pageSize),
      total_required: 'true',
    });
    return this._request(
      'GET',
      `/v1/payments/payouts/${encodeURIComponent(payoutBatchId)}?${qs}`
    );
  }

  async getPayoutItem(payoutItemId) {
    return this._request(
      'GET',
      `/v1/payments/payouts-item/${encodeURIComponent(payoutItemId)}`
    );
  }

  /**
   * Cancel an UNCLAIMED payout item. PayPal only allows cancelling
   * items whose status is UNCLAIMED (recipient has not accepted yet).
   */
  async cancelPayoutItem(payoutItemId) {
    return this._request(
      'POST',
      `/v1/payments/payouts-item/${encodeURIComponent(payoutItemId)}/cancel`
    );
  }
}

module.exports = { PayPalClient, PayPalError };
