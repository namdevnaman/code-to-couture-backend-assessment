#!/usr/bin/env node
// Runs the documented example flow against a live deployment and saves the real
// responses so the OpenAPI document, Postman collection, and README can quote
// captured data instead of invented values.
//
//   API_BASE_URL=https://... node scripts/capture-live-examples.mjs
//
// Writes <OUT_DIR>/summary.json (default doc/evidence/examples). The API key is
// only sent in headers and never written to disk. A full run makes 12 write-route
// requests; when the 10-per-minute limiter kicks in, the script honours Retry-After
// and continues, so a run can take about a minute.
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';

const baseUrl = (process.env.API_BASE_URL ?? '').replace(/\/$/, '');
const apiKey = process.env.ORDER_WRITE_API_KEY ?? '';
const outDir = process.env.OUT_DIR ?? 'doc/evidence/examples';
if (!baseUrl) {
  console.error('Set API_BASE_URL.');
  process.exit(1);
}

const writeHeaders = apiKey ? { 'x-api-key': apiKey } : {};

const CUSTOMER_ID = 'e0d71492-f936-4f92-aead-8c89fb569049';
const OTHER_CUSTOMER_ID = '9a7b6c5d-4e3f-4a2b-8c1d-0e9f8a7b6c5d';
const PRODUCT_A = 'f458df04-bb13-4c78-8d03-ea564b7f7fd0';
const PRODUCT_B = '2f0e7d4c-1b6a-4f0e-9f3d-5c2b1a0d9e8f';
const MISSING_ORDER_ID = '614639c3-3683-4812-9108-84a67294998d';

const createBody = {
  customerId: CUSTOMER_ID,
  currency: 'INR',
  lineItems: [
    { productId: PRODUCT_A, quantity: 2, unitPriceMinor: 199900 },
    { productId: PRODUCT_B, quantity: 1, unitPriceMinor: 49900 },
  ],
};
const editBody = {
  customerId: OTHER_CUSTOMER_ID,
  lineItems: [
    { productId: PRODUCT_A, quantity: 3, unitPriceMinor: 100000 },
    { productId: PRODUCT_B, quantity: 2, unitPriceMinor: 49900 },
  ],
};
const idempotencyKey = `docs-example-${randomUUID().slice(0, 8)}`;
const editIdempotencyKey = `docs-edit-${randomUUID().slice(0, 8)}`;

const proofHeaders = [
  'content-type',
  'location',
  'x-request-id',
  'x-ratelimit-limit',
  'x-ratelimit-remaining',
  'x-ratelimit-reset',
  'retry-after',
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function call(method, path, { body, headers = {} } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        accept: 'application/json',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let parsed = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Leave non-JSON bodies as text so a failure is still captured.
    }
    const responseHeaders = {};
    for (const name of proofHeaders) {
      const value = response.headers.get(name);
      if (value !== null) responseHeaders[name] = value;
    }
    if (response.status === 429 && attempt <= 2) {
      const retryAfter = Number(responseHeaders['retry-after'] ?? 60);
      console.log(`429 on ${method} ${path}; waiting ${retryAfter}s for the write window to reset...`);
      await sleep((retryAfter + 1) * 1000);
      continue;
    }
    return { method, path, status: response.status, headers: responseHeaders, body: parsed };
  }
}

function expectStatus(step, expected) {
  if (step.status !== expected) {
    throw new Error(`${step.method} ${step.path} returned ${step.status}; expected ${expected}: ${JSON.stringify(step.body)}`);
  }
}

const steps = {};

// --- 1. Main lifecycle ------------------------------------------------------
steps.ready = await call('GET', '/health/ready');
expectStatus(steps.ready, 200);

steps.create = await call('POST', '/v1/orders', {
  body: createBody,
  headers: { ...writeHeaders, 'idempotency-key': idempotencyKey },
});
expectStatus(steps.create, 201);
const orderId = steps.create.body.id;
const orderPath = `/v1/orders/${orderId}`;

steps.read = await call('GET', orderPath);
expectStatus(steps.read, 200);

steps.patchPaid = await call('PATCH', orderPath, { body: { status: 'paid' }, headers: writeHeaders });
expectStatus(steps.patchPaid, 200);

// Replaying the same idempotency key after the order changed returns the original snapshot.
steps.replayCreate = await call('POST', '/v1/orders', {
  body: createBody,
  headers: { ...writeHeaders, 'idempotency-key': idempotencyKey },
});
expectStatus(steps.replayCreate, 201);
if (JSON.stringify(steps.replayCreate.body) !== JSON.stringify(steps.create.body)) {
  throw new Error('Idempotent replay did not return the original pending snapshot.');
}

steps.cancel = await call('POST', `${orderPath}/cancel`, { headers: writeHeaders });
expectStatus(steps.cancel, 200);

steps.repeatCancel = await call('POST', `${orderPath}/cancel`, { headers: writeHeaders });
expectStatus(steps.repeatCancel, 200);
if (JSON.stringify(steps.cancel.body) !== JSON.stringify(steps.repeatCancel.body)) {
  throw new Error('Repeated cancel changed the saved order.');
}

steps.missingOrder = await call('GET', `/v1/orders/${MISSING_ORDER_ID}`);
expectStatus(steps.missingOrder, 404);

// --- 2. Edit a pending order ------------------------------------------------
steps.editCreate = await call('POST', '/v1/orders', {
  body: createBody,
  headers: { ...writeHeaders, 'idempotency-key': editIdempotencyKey },
});
expectStatus(steps.editCreate, 201);
const editOrderId = steps.editCreate.body.id;
const editOrderPath = `/v1/orders/${editOrderId}`;

steps.editPatch = await call('PATCH', editOrderPath, { body: editBody, headers: writeHeaders });
expectStatus(steps.editPatch, 200);
if (steps.editPatch.body.totalMinor !== 3 * 100000 + 2 * 49900) throw new Error('Edit did not recalculate the total.');

steps.editCancel = await call('POST', `${editOrderPath}/cancel`, { headers: writeHeaders });
expectStatus(steps.editCancel, 200);

// --- 3. Error and policy examples -------------------------------------------
if (apiKey) {
  steps.unauthorizedCreate = await call('POST', '/v1/orders', { body: createBody });
  expectStatus(steps.unauthorizedCreate, 401);
}

steps.invalidCreate = await call('POST', '/v1/orders', {
  body: { ...createBody, lineItems: [{ productId: PRODUCT_A, quantity: '2', unitPriceMinor: 199900 }] },
  headers: writeHeaders,
});
expectStatus(steps.invalidCreate, 400);

steps.invalidTransitionCreate = await call('POST', '/v1/orders', {
  body: createBody,
  headers: { ...writeHeaders, 'idempotency-key': `docs-conflict-${randomUUID().slice(0, 8)}` },
});
expectStatus(steps.invalidTransitionCreate, 201);
steps.invalidTransitionPatch = await call('PATCH', `/v1/orders/${steps.invalidTransitionCreate.body.id}`, {
  body: { status: 'shipped' },
  headers: writeHeaders,
});
expectStatus(steps.invalidTransitionPatch, 409);

const summary = {
  capturedAt: new Date().toISOString(),
  baseUrl,
  orderId,
  editOrderId,
  idempotencyKey,
  editIdempotencyKey,
  createBody,
  editBody,
  steps,
};

await mkdir(outDir, { recursive: true });
await writeFile(`${outDir}/summary.json`, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');

for (const [name, step] of Object.entries(steps)) {
  await writeFile(
    `${outDir}/${name}.json`,
    `${JSON.stringify({ method: step.method, path: step.path, status: step.status, body: step.body }, null, 2)}\n`,
    'utf8',
  );
}

console.log(`Captured ${Object.keys(steps).length} live responses into ${outDir}`);
console.log(`Main order: ${orderId} | Edit order: ${editOrderId}`);
