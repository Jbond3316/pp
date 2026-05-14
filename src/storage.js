'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const FILE = path.join(DATA_DIR, 'batches.json');

async function ensureFile() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  try {
    await fs.access(FILE);
  } catch {
    await fs.writeFile(FILE, JSON.stringify({ batches: [] }, null, 2));
  }
}

async function readAll() {
  await ensureFile();
  const raw = await fs.readFile(FILE, 'utf8');
  try {
    const parsed = JSON.parse(raw);
    if (!parsed.batches) parsed.batches = [];
    return parsed;
  } catch {
    return { batches: [] };
  }
}

async function writeAll(data) {
  await ensureFile();
  await fs.writeFile(FILE, JSON.stringify(data, null, 2));
}

async function listBatches() {
  const { batches } = await readAll();
  return batches.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
}

async function saveBatch(batch) {
  const data = await readAll();
  const idx = data.batches.findIndex((b) => b.senderBatchId === batch.senderBatchId);
  if (idx >= 0) {
    data.batches[idx] = { ...data.batches[idx], ...batch };
  } else {
    data.batches.push(batch);
  }
  await writeAll(data);
}

async function findBatch(senderBatchId) {
  const { batches } = await readAll();
  return batches.find((b) => b.senderBatchId === senderBatchId) || null;
}

module.exports = { listBatches, saveBatch, findBatch };
