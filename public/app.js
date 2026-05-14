'use strict';

const recipientsEl = document.getElementById('recipients');
const form = document.getElementById('payoutForm');
const submitBtn = document.getElementById('submitBtn');
const formStatus = document.getElementById('formStatus');
const batchesEl = document.getElementById('batches');
const envPill = document.getElementById('envPill');
const configWarning = document.getElementById('configWarning');

const CANCELLABLE_STATUSES = new Set(['UNCLAIMED']);

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else if (v !== undefined && v !== null) {
      node.setAttribute(k, v);
    }
  }
  for (const c of children.flat()) {
    if (c == null) continue;
    node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return node;
}

function addRecipientRow({ email = '', amount = '', currency = '', note = '' } = {}) {
  const defaultCurrency =
    form.elements.currency.value || 'USD';
  const row = el(
    'div',
    { class: 'recipient' },
    el('input', {
      type: 'email',
      placeholder: 'recipient@example.com',
      value: email,
      required: 'required',
      class: 'email',
    }),
    el('input', {
      type: 'number',
      placeholder: 'Amount',
      step: '0.01',
      min: '0.01',
      value: amount,
      required: 'required',
      class: 'amount',
    }),
    (() => {
      const sel = el(
        'select',
        { class: 'currency' },
        ...['', 'USD', 'EUR', 'GBP', 'AUD', 'CAD', 'INR', 'JPY'].map((c) =>
          el(
            'option',
            { value: c },
            c || `(${defaultCurrency})`
          )
        )
      );
      sel.value = currency;
      return sel;
    })(),
    el('input', {
      type: 'text',
      placeholder: 'Note (optional)',
      value: note,
      class: 'note',
    }),
    el(
      'button',
      {
        type: 'button',
        class: 'ghost icon remove',
        title: 'Remove recipient',
        onClick: () => row.remove(),
      },
      '×'
    )
  );
  recipientsEl.appendChild(row);
}

function collectRecipients() {
  return [...recipientsEl.querySelectorAll('.recipient')].map((row) => ({
    email: row.querySelector('.email').value.trim(),
    amount: row.querySelector('.amount').value.trim(),
    currency: row.querySelector('.currency').value.trim() || undefined,
    note: row.querySelector('.note').value.trim() || undefined,
  }));
}

document.getElementById('addRecipient').addEventListener('click', () =>
  addRecipientRow()
);

const bulkDialog = document.getElementById('bulkDialog');
document.getElementById('addBulk').addEventListener('click', () => {
  document.getElementById('bulkInput').value = '';
  bulkDialog.showModal();
});
document.getElementById('bulkApply').addEventListener('click', (evt) => {
  const value = document.getElementById('bulkInput').value;
  const lines = value
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  let added = 0;
  for (const line of lines) {
    const [email, amount, currency] = line.split(',').map((s) => s.trim());
    if (!email || !amount) continue;
    addRecipientRow({ email, amount, currency: currency || '' });
    added++;
  }
  if (added === 0) evt.preventDefault();
});

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  formStatus.textContent = '';
  formStatus.className = 'status';
  const recipients = collectRecipients();
  if (recipients.length === 0) {
    formStatus.textContent = 'Add at least one recipient.';
    formStatus.classList.add('error');
    return;
  }

  submitBtn.disabled = true;
  submitBtn.textContent = 'Sending…';

  try {
    const res = await fetch('/api/payouts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        emailSubject: form.elements.emailSubject.value || undefined,
        emailMessage: form.elements.emailMessage.value || undefined,
        currency: form.elements.currency.value || 'USD',
        recipients,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      const detail = data?.paypal?.message || data?.error || 'Request failed';
      throw new Error(detail);
    }
    formStatus.textContent = `Payout batch created: ${
      data.batch.payoutBatchId || data.batch.senderBatchId
    }`;
    formStatus.classList.add('success');
    recipientsEl.innerHTML = '';
    addRecipientRow();
    await loadBatches(true);
  } catch (err) {
    formStatus.textContent = err.message;
    formStatus.classList.add('error');
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Send payouts';
  }
});

async function loadConfig() {
  try {
    const res = await fetch('/api/config');
    const data = await res.json();
    envPill.textContent = data.env;
    envPill.title = data.configured
      ? 'PayPal credentials configured'
      : 'Missing credentials';
    if (!data.configured) {
      configWarning.classList.remove('hidden');
    }
  } catch {
    envPill.textContent = 'offline';
  }
}

async function loadBatches(refreshFromPaypal = false) {
  const res = await fetch('/api/batches');
  const { batches } = await res.json();
  renderBatches(batches);
  if (refreshFromPaypal) {
    for (const b of batches.slice(0, 3)) {
      if (b.payoutBatchId) refreshBatch(b.payoutBatchId);
    }
  }
}

function statusPill(status) {
  return el('span', { class: `pill pill-${status || 'PENDING'}` }, status || 'PENDING');
}

function renderBatches(batches) {
  batchesEl.innerHTML = '';
  if (!batches.length) {
    batchesEl.appendChild(
      el(
        'p',
        { class: 'muted' },
        'No batches yet. Create your first payout above.'
      )
    );
    return;
  }
  for (const b of batches) {
    const card = el(
      'div',
      { class: 'batch', dataset: { batch: b.payoutBatchId || b.senderBatchId } },
      el(
        'div',
        { class: 'batch-head' },
        el(
          'div',
          {},
          el(
            'div',
            { class: 'batch-title' },
            `Batch ${b.payoutBatchId || b.senderBatchId}`
          ),
          el(
            'div',
            { class: 'batch-meta' },
            `${new Date(b.createdAt).toLocaleString()} · ${
              b.recipients?.length || 0
            } recipients · ${b.env || 'sandbox'} · `,
            statusPill(b.lastStatus)
          )
        ),
        el(
          'div',
          { class: 'batch-actions' },
          b.payoutBatchId
            ? el(
                'button',
                {
                  class: 'ghost',
                  type: 'button',
                  onClick: () => refreshBatch(b.payoutBatchId),
                },
                'Refresh'
              )
            : null
        )
      ),
      renderItemsTable(b)
    );
    batchesEl.appendChild(card);
  }
}

function renderItemsTable(batch) {
  const wrap = el('div');
  const items = batch.items && batch.items.length ? batch.items : null;
  if (!items) {
    wrap.appendChild(
      el(
        'p',
        { class: 'muted' },
        'Click "Refresh" to load item statuses from PayPal.'
      )
    );
    return wrap;
  }
  const tbl = el(
    'table',
    { class: 'items' },
    el(
      'thead',
      {},
      el(
        'tr',
        {},
        el('th', {}, 'Recipient'),
        el('th', {}, 'Amount'),
        el('th', {}, 'Status'),
        el('th', {}, 'Item ID'),
        el('th', {}, '')
      )
    ),
    el(
      'tbody',
      {},
      ...items.map((it) => {
        const amt =
          it.amount && it.amount.value
            ? `${it.amount.value} ${it.amount.currency}`
            : '—';
        const canCancel = CANCELLABLE_STATUSES.has(it.status);
        return el(
          'tr',
          {},
          el('td', {}, it.receiver || '—'),
          el('td', {}, amt),
          el('td', {}, statusPill(it.status)),
          el(
            'td',
            { class: 'muted', style: 'font-family:monospace;font-size:12px;' },
            it.payoutItemId || '—'
          ),
          el(
            'td',
            {},
            canCancel
              ? el(
                  'button',
                  {
                    class: 'danger',
                    type: 'button',
                    onClick: () => cancelItem(it.payoutItemId, batch.payoutBatchId),
                  },
                  'Cancel'
                )
              : ''
          )
        );
      })
    )
  );
  wrap.appendChild(tbl);
  return wrap;
}

async function refreshBatch(payoutBatchId) {
  const card = batchesEl.querySelector(`[data-batch="${payoutBatchId}"]`);
  if (card) card.style.opacity = '0.6';
  try {
    const res = await fetch(`/api/batches/${encodeURIComponent(payoutBatchId)}`);
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data?.error || `Failed (${res.status})`);
    }
    await loadBatches(false);
  } catch (err) {
    alert(`Refresh failed: ${err.message}`);
  } finally {
    if (card) card.style.opacity = '1';
  }
}

async function cancelItem(payoutItemId, payoutBatchId) {
  if (
    !confirm(
      'Cancel this payment? This only works if the recipient has not yet claimed it.'
    )
  ) {
    return;
  }
  try {
    const res = await fetch(
      `/api/items/${encodeURIComponent(payoutItemId)}/cancel`,
      { method: 'POST' }
    );
    const data = await res.json();
    if (!res.ok) {
      const detail = data?.paypal?.message || data?.error || 'Cancel failed';
      throw new Error(detail);
    }
    if (payoutBatchId) await refreshBatch(payoutBatchId);
    else await loadBatches();
  } catch (err) {
    alert(`Cancel failed: ${err.message}`);
  }
}

document
  .getElementById('refreshAll')
  .addEventListener('click', async () => {
    const res = await fetch('/api/batches');
    const { batches } = await res.json();
    for (const b of batches) {
      if (b.payoutBatchId) await refreshBatch(b.payoutBatchId);
    }
  });

addRecipientRow();
loadConfig();
loadBatches();
