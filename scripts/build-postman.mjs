// Builds postman/Order Management API.postman_collection.json from the live
// capture in doc/evidence/examples/summary.json so saved examples are real
// responses from the deployment:
//   node scripts/build-postman.mjs
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const capture = JSON.parse(
  await readFile(new URL('../doc/evidence/examples/summary.json', import.meta.url), 'utf8'),
);
const LIVE_BASE_URL = process.env.POSTMAN_BASE_URL || 'https://code-to-couture-orders-api.onrender.com';

const PREVIEW_HEADERS = new Set([
  'content-type',
  'location',
  'x-request-id',
  'x-ratelimit-limit',
  'x-ratelimit-remaining',
  'x-ratelimit-reset',
  'retry-after',
]);

const url = (path) => ({
  raw: `{{baseUrl}}${path}`,
  host: ['{{baseUrl}}'],
  path: path.split('/').filter(Boolean),
});

const jsonBody = (value) => ({
  mode: 'raw',
  raw: JSON.stringify(value, null, 2),
  options: { raw: { language: 'json' } },
});

const header = (key, value) => ({ key, value, type: 'text' });

const writeHeaders = [header('X-API-Key', '{{apiKey}}'), header('Content-Type', 'application/json')];
const writeNoBodyHeaders = [header('X-API-Key', '{{apiKey}}')];

const testScript = (lines) => ({
  listen: 'test',
  script: { type: 'text/javascript', exec: lines },
});

function savedExample(step, name, request) {
  const s = capture.steps[step];
  if (!s) throw new Error(`Capture is missing step "${step}"`);
  const headerList = Object.entries(s.headers)
    .filter(([key]) => PREVIEW_HEADERS.has(key))
    .map(([key, value]) => ({ key, value }));
  return {
    name,
    originalRequest: {
      method: s.method,
      header: (request.header ?? []).map((h) => ({ key: h.key, value: h.value, type: 'text' })),
      url: {
        raw: `${capture.baseUrl}${s.path}`,
        host: [capture.baseUrl],
        path: s.path.split('/').filter(Boolean),
      },
      ...(request.body ? { body: request.body } : {}),
    },
    status: s.status >= 400 ? 'Error' : 'OK',
    code: s.status,
    _postman_previewlanguage: 'json',
    header: headerList,
    cookie: [],
    body: JSON.stringify(s.body, null, 2),
  };
}

function item(name, method, path, { headers = [], body, tests = [], description, examples = [] } = {}) {
  const request = {
    method,
    header: headers,
    url: url(path),
    ...(description ? { description } : {}),
    ...(body ? { body } : {}),
  };
  return {
    name,
    event: tests.length ? [testScript(tests)] : [],
    request,
    response: examples.map(([step, exampleName]) => savedExample(step, exampleName, request)),
  };
}

const createBody = jsonBody(capture.createBody);
const editBody = jsonBody(capture.editBody);
const patchPaid = jsonBody({ status: 'paid' });
const patchShipped = jsonBody({ status: 'shipped' });
const invalidCreateBody = jsonBody({
  customerId: capture.createBody.customerId,
  currency: 'INR',
  lineItems: [{ productId: capture.createBody.lineItems[0].productId, quantity: 'two', unitPriceMinor: 199900 }],
});

const items = [
  item('Health: readiness', 'GET', '/health/ready', {
    description: 'Public readiness probe. Runs SELECT 1 against PostgreSQL.',
    tests: [
      "pm.test('200 OK', () => pm.response.to.have.status(200));",
      "pm.test('database is reachable', () => pm.expect(pm.response.json()).to.eql({ status: 'ok' }));",
    ],
    examples: [['ready', 'Live capture: readiness']],
  }),
  item('Create order', 'POST', '/v1/orders', {
    description:
      'Creates a pending order. A fresh Idempotency-Key is generated per run; remove the header to run without the bonus feature.',
    headers: [...writeHeaders, header('Idempotency-Key', '{{$guid}}')],
    body: createBody,
    tests: [
      "pm.test('201 Created', () => pm.response.to.have.status(201));",
      'const order = pm.response.json();',
      "pm.collectionVariables.set('orderId', order.id);",
      "pm.test('pending order with server-computed total', () => {",
      "  pm.expect(order.status).to.eql('pending');",
      '  pm.expect(order.currency).to.eql(\'INR\');',
      '  pm.expect(order.totalMinor).to.eql(449700);',
      '});',
      "pm.test('Location header points at the new order', () => {",
      "  pm.expect(pm.response.headers.get('Location')).to.eql(`/v1/orders/${order.id}`);",
      '});',
    ],
    examples: [['create', 'Live capture: 201 Created']],
  }),
  item('Read order', 'GET', '/v1/orders/{{orderId}}', {
    description: 'Public read of the order created above.',
    tests: [
      "pm.test('200 OK', () => pm.response.to.have.status(200));",
      'const order = pm.response.json();',
      "pm.test('returns the created order', () => {",
      "  pm.expect(order.id).to.eql(pm.collectionVariables.get('orderId'));",
      "  pm.expect(order.status).to.eql('pending');",
      '});',
    ],
    examples: [['read', 'Live capture: 200 OK']],
  }),
  item('Mark order paid', 'PATCH', '/v1/orders/{{orderId}}', {
    description: 'Status-only patch: pending → paid.',
    headers: writeHeaders,
    body: patchPaid,
    tests: [
      "pm.test('200 OK', () => pm.response.to.have.status(200));",
      'const order = pm.response.json();',
      "pm.test('status moved to paid', () => pm.expect(order.status).to.eql('paid'));",
    ],
    examples: [['patchPaid', 'Live capture: pending → paid']],
  }),
  item('Cancel order', 'POST', '/v1/orders/{{orderId}}/cancel', {
    description: 'Cancels a pending or paid order. Send no body and no Content-Type header.',
    headers: writeNoBodyHeaders,
    tests: [
      "pm.test('200 OK', () => pm.response.to.have.status(200));",
      'const order = pm.response.json();',
      "pm.collectionVariables.set('cancelledUpdatedAt', order.updatedAt);",
      "pm.test('status moved to cancelled', () => pm.expect(order.status).to.eql('cancelled'));",
    ],
    examples: [['cancel', 'Live capture: 200 cancelled']],
  }),
  item('Cancel again (idempotent)', 'POST', '/v1/orders/{{orderId}}/cancel', {
    description: 'Repeating cancel returns the saved cancelled order and leaves updatedAt unchanged.',
    headers: writeNoBodyHeaders,
    tests: [
      "pm.test('200 OK', () => pm.response.to.have.status(200));",
      'const order = pm.response.json();',
      "pm.test('already-cancelled order is unchanged', () => {",
      "  pm.expect(order.status).to.eql('cancelled');",
      "  pm.expect(order.updatedAt).to.eql(pm.collectionVariables.get('cancelledUpdatedAt'));",
      '});',
    ],
    examples: [
      ['repeatCancel', 'Live capture: repeated cancel'],
      ['cancel', 'Live capture: first cancel (same body)'],
    ],
  }),
  item('Create order for editing', 'POST', '/v1/orders', {
    description: 'Second order used to demonstrate editing a pending order.',
    headers: [...writeHeaders, header('Idempotency-Key', '{{$guid}}')],
    body: createBody,
    tests: [
      "pm.test('201 Created', () => pm.response.to.have.status(201));",
      "pm.collectionVariables.set('editOrderId', pm.response.json().id);",
    ],
    examples: [['editCreate', 'Live capture: 201 Created (second order)']],
  }),
  item('Edit pending order', 'PATCH', '/v1/orders/{{editOrderId}}', {
    description: 'Content-only patch on a pending order: replaces customer and full lineItems, recalculates totals.',
    headers: writeHeaders,
    body: editBody,
    tests: [
      "pm.test('200 OK', () => pm.response.to.have.status(200));",
      'const order = pm.response.json();',
      "pm.test('customer, lines and total recalculated', () => {",
      `  pm.expect(order.customerId).to.eql('${capture.editBody.customerId}');`,
      '  pm.expect(order.lineItems).to.have.lengthOf(2);',
      '  pm.expect(order.totalMinor).to.eql(399800);',
      "  pm.expect(order.status).to.eql('pending');",
      '});',
    ],
    examples: [['editPatch', 'Live capture: content edit']],
  }),
  item('Create without API key (401)', 'POST', '/v1/orders', {
    description: 'Write routes require X-API-Key. This request deliberately omits it.',
    headers: [header('Content-Type', 'application/json')],
    body: createBody,
    tests: [
      "pm.test('401 Unauthorized', () => pm.response.to.have.status(401));",
      "pm.test('error envelope', () => pm.expect(pm.response.json().error.code).to.eql('UNAUTHORIZED'));",
    ],
    examples: [['unauthorizedCreate', 'Live capture: 401 UNAUTHORIZED']],
  }),
  item('Create with invalid quantity (400)', 'POST', '/v1/orders', {
    description: 'Validation rejects a string quantity because type coercion is disabled.',
    headers: writeHeaders,
    body: invalidCreateBody,
    tests: [
      "pm.test('400 Bad Request', () => pm.response.to.have.status(400));",
      "pm.test('error envelope', () => pm.expect(pm.response.json().error.code).to.eql('VALIDATION_ERROR'));",
    ],
    examples: [['invalidCreate', 'Live capture: 400 VALIDATION_ERROR']],
  }),
  item('Create order for invalid transition', 'POST', '/v1/orders', {
    description: 'Third order used to demonstrate an invalid status transition.',
    headers: [...writeHeaders, header('Idempotency-Key', '{{$guid}}')],
    body: createBody,
    tests: [
      "pm.test('201 Created', () => pm.response.to.have.status(201));",
      "pm.collectionVariables.set('pendingOrderId', pm.response.json().id);",
    ],
    examples: [['invalidTransitionCreate', 'Live capture: 201 Created (third order)']],
  }),
  item('Patch pending → shipped (409)', 'PATCH', '/v1/orders/{{pendingOrderId}}', {
    description: 'Only a paid order can move to shipped, so this returns 409 INVALID_ORDER_TRANSITION.',
    headers: writeHeaders,
    body: patchShipped,
    tests: [
      "pm.test('409 Conflict', () => pm.response.to.have.status(409));",
      "pm.test('error envelope', () => pm.expect(pm.response.json().error.code).to.eql('INVALID_ORDER_TRANSITION'));",
    ],
    examples: [['invalidTransitionPatch', 'Live capture: 409 INVALID_ORDER_TRANSITION']],
  }),
  item('Read missing order (404)', 'GET', '/v1/orders/614639c3-3683-4812-9108-84a67294998d', {
    description: 'A valid UUID that does not match any order.',
    tests: [
      "pm.test('404 Not Found', () => pm.response.to.have.status(404));",
      "pm.test('error envelope', () => pm.expect(pm.response.json().error.code).to.eql('ORDER_NOT_FOUND'));",
    ],
    examples: [['missingOrder', 'Live capture: 404 ORDER_NOT_FOUND']],
  }),
];

const collection = {
  info: {
    _postman_id: 'b9ddf5d2-5a9a-4f3e-9a5f-0d6f6f5f2a10',
    name: 'Order Management API',
    description: [
      'Code To Couture backend assignment (`BE-CTC-2026`).',
      '',
      'Run the requests top to bottom in the Collection Runner or individually in Postman.',
      'Set the `apiKey` collection variable to the demo write key first (it is a secret variable and is never stored in this file).',
      '',
      `Live base URL: ${LIVE_BASE_URL}`,
      `Saved response examples were captured from the live deployment on ${capture.capturedAt}.`,
      '',
      'Write routes are limited to 10 requests per 60 seconds per client IP; if a run hits `429 RATE_LIMITED`, wait for `Retry-After` seconds and run again.',
    ].join('\n'),
    schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
  },
  item: items,
  variable: [
    { key: 'baseUrl', value: LIVE_BASE_URL, type: 'string', description: 'Live deployment base URL.' },
    {
      key: 'apiKey',
      value: '',
      type: 'secret',
      description: 'Demo X-API-Key value, shared privately by the author. Not committed to the repository.',
    },
    { key: 'orderId', value: '', type: 'string', description: 'Set automatically by "Create order".' },
    { key: 'editOrderId', value: '', type: 'string', description: 'Set automatically by "Create order for editing".' },
    { key: 'pendingOrderId', value: '', type: 'string', description: 'Set automatically by "Create order for invalid transition".' },
    { key: 'cancelledUpdatedAt', value: '', type: 'string', description: 'Set automatically by "Cancel order".' },
  ],
};

const outDir = new URL('../postman/', import.meta.url);
await mkdir(outDir, { recursive: true });
await writeFile(new URL('Order Management API.postman_collection.json', outDir), `${JSON.stringify(collection, null, 2)}\n`, 'utf8');
console.log(`Wrote postman collection (${items.length} requests, ${items.reduce((n, i) => n + i.response.length, 0)} saved examples)`);
