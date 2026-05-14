'use strict';

require('dotenv').config();

const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');

const { PayPalClient, PayPalError } = require('./paypal');
const storage = require('./storage');

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

function getClient() {
  return new PayPalClient({
    clientId: process.env.PAYPAL_CLIENT_ID,
    clientSecret: process.env.PAYPAL_CLIENT_SECRET,
    env: process.env.PAYPAL_ENV || 'sandbox',
  });
}

function handleError(res, err) {
  if (err instanceof PayPalError) {
    return res.status(err.status || 502).json({
      error: err.message,
      paypal: err.body,
    });
  }
  return res.status(400).json({ error: err.message || String(err) });
}

app.get('/api/config', (_req, res) => {
  const hasCreds = Boolean(
    process.env.PAYPAL_CLIENT_ID && process.env.PAYPAL_CLIENT_SECRET
  );
  res.json({
    env: process.env.PAYPAL_ENV || 'sandbox',
    configured: hasCreds,
  });
});

app.get('/api/batches', async (_req, res) => {
  try {
    const batches = await storage.listBatches();
    res.json({ batches });
  } catch (err) {
    handleError(res, err);
  }
});

app.post('/api/payouts', async (req, res) => {
  try {
    const {
      recipients,
      emailSubject,
      emailMessage,
      currency = 'USD',
    } = req.body || {};

    if (!Array.isArray(recipients) || recipients.length === 0) {
      throw new Error('Provide at least one recipient.');
    }

    const normalized = recipients.map((r) => ({
      email: String(r.email || '').trim(),
      amount: r.amount,
      currency: (r.currency || currency || 'USD').toUpperCase(),
      note: r.note,
    }));

    for (const r of normalized) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email)) {
        throw new Error(`Invalid email: ${r.email || '(empty)'}`);
      }
    }

    const senderBatchId = `batch-${Date.now()}-${crypto
      .randomBytes(3)
      .toString('hex')}`;

    const client = getClient();
    const result = await client.createPayout({
      senderBatchId,
      emailSubject,
      emailMessage,
      recipients: normalized,
    });

    const payoutBatchId = result?.batch_header?.payout_batch_id;

    const stored = {
      senderBatchId,
      payoutBatchId,
      createdAt: new Date().toISOString(),
      env: process.env.PAYPAL_ENV || 'sandbox',
      emailSubject: emailSubject || null,
      emailMessage: emailMessage || null,
      recipients: normalized,
      lastStatus: result?.batch_header?.batch_status || 'PENDING',
      items: [],
      raw: result,
    };
    await storage.saveBatch(stored);

    res.json({ batch: stored });
  } catch (err) {
    handleError(res, err);
  }
});

app.get('/api/batches/:payoutBatchId', async (req, res) => {
  try {
    const { payoutBatchId } = req.params;
    const client = getClient();
    const data = await client.getPayoutBatch(payoutBatchId);

    const items = (data.items || []).map((it) => ({
      payoutItemId: it.payout_item_id,
      transactionId: it.transaction_id,
      status: it.transaction_status,
      receiver: it.payout_item?.receiver,
      amount: it.payout_item?.amount,
      senderItemId: it.payout_item?.sender_item_id,
      errors: it.errors || null,
      timeProcessed: it.time_processed || null,
    }));

    const existing = (await storage.listBatches()).find(
      (b) => b.payoutBatchId === payoutBatchId
    );
    if (existing) {
      existing.items = items;
      existing.lastStatus = data?.batch_header?.batch_status || existing.lastStatus;
      existing.raw = data;
      await storage.saveBatch(existing);
    }

    res.json({
      batchStatus: data?.batch_header?.batch_status,
      items,
      raw: data,
    });
  } catch (err) {
    handleError(res, err);
  }
});

app.post('/api/items/:payoutItemId/cancel', async (req, res) => {
  try {
    const { payoutItemId } = req.params;
    const client = getClient();
    const result = await client.cancelPayoutItem(payoutItemId);
    res.json({ item: result });
  } catch (err) {
    handleError(res, err);
  }
});

const port = Number(process.env.PORT) || 3000;
app.listen(port, () => {
  // eslint-disable-next-line no-console
  console.log(
    `PayPal payout automation running on http://localhost:${port} (env: ${
      process.env.PAYPAL_ENV || 'sandbox'
    })`
  );
});
