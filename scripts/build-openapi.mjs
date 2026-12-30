// Builds openapi.json from one source of truth so request/response examples can
// be refreshed from live evidence with a single command:
//   node scripts/build-openapi.mjs
import { readFile, writeFile } from 'node:fs/promises';

const repository = 'https://github.com/namdevnaman/code-to-couture-backend-assessment';
const capture = JSON.parse(
  await readFile(new URL('../doc/evidence/examples/summary.json', import.meta.url), 'utf8'),
);
const liveBaseUrl = process.env.OPENAPI_LIVE_URL || capture.baseUrl;
const { steps } = capture;

const capturedExample = (step, summary) => ({ summary, value: steps[step].body });
const errorExample = (code, message) => ({
  error: { code, message, requestId: 'req-7c1f3a52-9d0e-4b2a-8f61-2a5c9e4d1b70' },
});
const json = (schema, examples) => ({
  'application/json': { schema: { $ref: `#/components/schemas/${schema}` }, ...(examples && { examples }) },
});
const headerRefs = (...names) => Object.fromEntries(
  names.map((name) => [name, { $ref: `#/components/headers/${name}` }]),
);
const requestIdHeader = headerRefs('X-Request-Id');
const writeHeaders = headerRefs('X-Request-Id', 'X-RateLimit-Limit', 'X-RateLimit-Remaining', 'X-RateLimit-Reset');
const errorResponse = (description, examples, headers = requestIdHeader) => ({
  description,
  headers,
  content: json('ErrorResponse', examples),
});
const singleError = (description, code, message, headers) =>
  errorResponse(description, { [code]: { value: errorExample(code, message) } }, headers);

const malformedJson = { summary: 'Malformed or empty JSON body', value: errorExample('VALIDATION_ERROR', 'Request body must be valid JSON.') };
const invalidOrderId = { summary: 'Invalid order UUID', value: errorExample('VALIDATION_ERROR', 'params/orderId must match format "uuid".') };
const missingOrder = { notFound: capturedExample('missingOrder', 'Order ID does not exist') };
const orderIdParameter = { $ref: '#/components/parameters/OrderId' };

const sharedWriteResponses = {
  PayloadTooLarge: singleError('Request body exceeds the default 64 KiB limit', 'PAYLOAD_TOO_LARGE', 'The request body is too large.', writeHeaders),
  UnsupportedMediaType: singleError('Unsupported request content type', 'UNSUPPORTED_MEDIA_TYPE', 'Use application/json.', writeHeaders),
  RateLimited: singleError('Write limit exceeded. Wait for Retry-After seconds before retrying.', 'RATE_LIMITED', 'Too many write requests.', {
    ...writeHeaders,
    ...headerRefs('Retry-After'),
  }),
  WriteFailure: singleError('Unexpected server failure', 'INTERNAL_ERROR', 'An unexpected error occurred.', writeHeaders),
};
const commonWriteErrors = {
  413: { $ref: '#/components/responses/PayloadTooLarge' },
  415: { $ref: '#/components/responses/UnsupportedMediaType' },
  429: { $ref: '#/components/responses/RateLimited' },
  500: { $ref: '#/components/responses/WriteFailure' },
};

const spec = {
  openapi: '3.1.0',
  info: {
    title: 'Order Management API',
    version: '1.0.0',
    description: [
      'Order lifecycle API for the Code To Couture backend assignment (BE-CTC-2026). Use synthetic customer and product UUIDs.',
      '',
      '## Try the order lifecycle',
      '1. Send **Create an order** with the sample JSON body. Copy `id` from the 201 response.',
      '2. Paste that ID into **Read an order**. The status is `pending`.',
      '3. Paste the ID into **Update an order** and select **Mark paid**. The status becomes `paid`.',
      '4. Paste the ID into **Cancel an order** and execute. A repeat returns the saved `cancelled` order.',
      '',
      '## Order rules',
      '- Status moves from `pending` to `paid` to `shipped`. A pending or paid order can be cancelled. Shipped and cancelled orders are terminal.',
      '- Amounts are integer paise. The API computes line and order totals.',
      '- Retrying a create with the same `Idempotency-Key` and payload returns the original 201 response. Reusing that key with a different payload returns 409.',
      '- The hosted sandbox permits 10 write attempts per client IP per 60 seconds. For 429 responses, wait for the number of seconds in `Retry-After`.',
      '',
      `[Live request and response captures](${repository}/tree/main/doc/evidence/examples) from ${capture.capturedAt.slice(0, 10)}.`,
    ].join('\n'),
  },
  externalDocs: { description: 'README, Postman collection, and Shopify webhook design', url: repository },
  servers: [{ url: liveBaseUrl, description: 'Public Render sandbox (no credentials required)' }],
  security: [],
  tags: [
    { name: 'Orders', description: 'Create, read, update, and cancel orders' },
    { name: 'Health', description: 'Liveness and database readiness probes' },
  ],
  paths: {
    '/v1/orders': {
      post: {
        operationId: 'createOrder',
        summary: 'Create an order',
        description: 'Creates a pending order and returns it with server-computed line totals and total. Supports the optional Idempotency-Key header.',
        tags: ['Orders'],
        parameters: [{ $ref: '#/components/parameters/IdempotencyKey' }],
        requestBody: {
          required: true,
          content: json('CreateOrder', { twoItems: { summary: 'Order with two products', value: capture.createBody } }),
        },
        responses: {
          201: {
            description: 'Order created. A replay with the same Idempotency-Key and payload returns the original response snapshot with the same status and Location.',
            headers: { ...writeHeaders, ...headerRefs('Location') },
            content: json('Order', {
              created: capturedExample('create', 'New pending order'),
              replayed: capturedExample('replayCreate', 'Original snapshot returned on retry'),
            }),
            links: {
              read: { operationId: 'getOrder', parameters: { orderId: '$response.body#/id' } },
              update: { operationId: 'updateOrder', parameters: { orderId: '$response.body#/id' } },
              cancel: { operationId: 'cancelOrder', parameters: { orderId: '$response.body#/id' } },
            },
          },
          400: errorResponse('Invalid order or idempotency header', {
            invalidQuantity: capturedExample('invalidCreate', 'Quantity must be an integer'),
            malformedJson,
          }, writeHeaders),
          409: singleError('Idempotency key already used for a different request', 'IDEMPOTENCY_KEY_REUSED', 'This idempotency key was used with a different order.', writeHeaders),
          ...commonWriteErrors,
        },
      },
    },
    '/v1/orders/{orderId}': {
      parameters: [orderIdParameter],
      get: {
        operationId: 'getOrder',
        summary: 'Read an order',
        description: 'Public read for the synthetic-data demo. Returns the order and its line items in original input order.',
        tags: ['Orders'],
        responses: {
          200: {
            description: 'Order found',
            headers: requestIdHeader,
            content: json('Order', { found: capturedExample('read', 'Order found') }),
          },
          400: errorResponse('Invalid order UUID', { invalidOrderId }),
          404: errorResponse('Order does not exist', missingOrder),
          500: singleError('Unexpected server failure', 'INTERNAL_ERROR', 'An unexpected error occurred.'),
        },
      },
      patch: {
        operationId: 'updateOrder',
        summary: 'Update an order',
        description: 'Two mutually exclusive forms: (1) a status-only patch, `{"status":"paid"}` from pending or `{"status":"shipped"}` from paid; or (2) a content patch on a pending order with `customerId` and/or a complete replacement `lineItems` array. Mixed or empty patches are rejected with 400.',
        tags: ['Orders'],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/PatchOrder' },
              examples: {
                markPaid: { summary: 'Mark paid (pending → paid)', value: { status: 'paid' } },
                markShipped: { summary: 'Mark shipped (paid → shipped)', value: { status: 'shipped' } },
                editContent: {
                  summary: 'Edit a pending order (pending only)',
                  value: capture.editBody,
                },
              },
            },
          },
        },
        responses: {
          200: {
            description: 'Order updated',
            headers: writeHeaders,
            content: json('Order', {
              paid: capturedExample('patchPaid', 'Status advanced to paid'),
              edited: capturedExample('editPatch', 'Pending order edited'),
            }),
          },
          400: errorResponse('Invalid order ID or patch body', { invalidOrderId, malformedJson }, writeHeaders),
          404: errorResponse('Order does not exist', missingOrder, writeHeaders),
          409: errorResponse('Order state does not allow this edit or transition', {
            invalidTransition: capturedExample('invalidTransitionPatch', 'Attempted to ship a pending order'),
          }, writeHeaders),
          ...commonWriteErrors,
        },
      },
    },
    '/v1/orders/{orderId}/cancel': {
      parameters: [orderIdParameter],
      post: {
        operationId: 'cancelOrder',
        summary: 'Cancel an order',
        description: 'Send the request with no body. Pending and paid orders transition to cancelled. Repeating the request returns the saved order with the same updatedAt. A shipped order returns 409.',
        tags: ['Orders'],
        responses: {
          200: {
            description: 'Order cancelled or already cancelled',
            headers: writeHeaders,
            content: json('Order', {
              cancelled: capturedExample('cancel', 'Order cancelled'),
              repeat: capturedExample('repeatCancel', 'Repeated cancel returns the saved order'),
            }),
          },
          400: errorResponse('Invalid order UUID or malformed JSON', { invalidOrderId, malformedJson }, writeHeaders),
          404: errorResponse('Order does not exist', missingOrder, writeHeaders),
          409: singleError('A shipped order cannot be cancelled', 'INVALID_ORDER_TRANSITION', 'A shipped order cannot be cancelled.', writeHeaders),
          ...commonWriteErrors,
        },
      },
    },
    '/health/live': {
      get: {
        operationId: 'healthLive',
        summary: 'Liveness probe',
        description: 'Returns 200 while the HTTP process is responding. Does not touch the database.',
        tags: ['Health'],
        responses: {
          200: {
            description: 'Process is live',
            headers: requestIdHeader,
            content: json('Health', { healthy: { value: { status: 'ok' } } }),
          },
        },
      },
    },
    '/health/ready': {
      get: {
        operationId: 'healthReady',
        summary: 'Readiness probe',
        description: 'Runs a bounded `SELECT 1` against PostgreSQL. Returns 503 when the database cannot be reached within 2 seconds.',
        tags: ['Health'],
        responses: {
          200: {
            description: 'Database reachable',
            headers: requestIdHeader,
            content: json('Health', { ready: capturedExample('ready', 'Database check passed') }),
          },
          503: singleError('Database unavailable or timed out', 'SERVICE_UNAVAILABLE', 'Service is not ready.'),
        },
      },
    },
  },
  components: {
    responses: sharedWriteResponses,
    parameters: {
      OrderId: {
        name: 'orderId',
        in: 'path',
        required: true,
        description: 'Use the id from your create response to follow the lifecycle. The saved example is already cancelled.',
        schema: { type: 'string', format: 'uuid' },
        example: capture.orderId,
      },
      IdempotencyKey: {
        name: 'Idempotency-Key',
        in: 'header',
        description: 'Optional. Leave blank for a new order, or send a fresh key and reuse it only when retrying the same request.',
        schema: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,128}$' },
      },
    },
    headers: {
      'X-Request-Id': {
        description: 'Request correlation ID. The server echoes a valid client-supplied ID or generates one.',
        schema: { type: 'string' },
        example: steps.create.headers['x-request-id'],
      },
      Location: {
        description: 'Relative URL of the created order.',
        schema: { type: 'string' },
        example: steps.create.headers.location,
      },
      'X-RateLimit-Limit': {
        description: 'Write attempts allowed per client in the current window.',
        schema: { type: 'integer', minimum: 1 },
        example: 10,
      },
      'X-RateLimit-Remaining': {
        description: 'Write attempts remaining in the current window.',
        schema: { type: 'integer', minimum: 0 },
        example: 9,
      },
      'X-RateLimit-Reset': {
        description: 'Seconds until the write rate-limit window resets.',
        schema: { type: 'integer', minimum: 0 },
        example: 60,
      },
      'Retry-After': {
        description: 'Seconds to wait before retrying a rate-limited request.',
        schema: { type: 'integer', minimum: 0 },
        example: 58,
      },
    },
    schemas: {
      LineItemInput: {
        type: 'object',
        additionalProperties: false,
        properties: {
          productId: { type: 'string', format: 'uuid', description: 'Opaque synthetic product reference.' },
          quantity: { type: 'integer', minimum: 1, maximum: 1000 },
          unitPriceMinor: { type: 'integer', minimum: 0, maximum: 100000000, description: 'Snapshot price in integer minor units (paise).' },
        },
        required: ['productId', 'quantity', 'unitPriceMinor'],
      },
      LineItem: {
        type: 'object',
        additionalProperties: false,
        properties: {
          productId: { type: 'string', format: 'uuid' },
          quantity: { type: 'integer', minimum: 1, maximum: 1000 },
          unitPriceMinor: { type: 'integer', minimum: 0, maximum: 100000000 },
          lineTotalMinor: { type: 'integer', minimum: 0, maximum: 100000000000, description: 'quantity × unitPriceMinor' },
        },
        required: ['productId', 'quantity', 'unitPriceMinor', 'lineTotalMinor'],
      },
      CreateOrder: {
        type: 'object',
        additionalProperties: false,
        properties: {
          customerId: { type: 'string', format: 'uuid', description: 'Opaque synthetic customer reference.' },
          currency: { type: 'string', enum: ['INR'] },
          lineItems: { type: 'array', minItems: 1, maxItems: 50, items: { $ref: '#/components/schemas/LineItemInput' } },
        },
        required: ['customerId', 'currency', 'lineItems'],
      },
      PatchOrder: {
        oneOf: [
          {
            type: 'object',
            additionalProperties: false,
            properties: { status: { type: 'string', enum: ['paid', 'shipped'] } },
            required: ['status'],
            description: 'Status-only patch',
          },
          {
            type: 'object',
            additionalProperties: false,
            minProperties: 1,
            properties: {
              customerId: { type: 'string', format: 'uuid' },
              lineItems: { type: 'array', minItems: 1, maxItems: 50, items: { $ref: '#/components/schemas/LineItemInput' } },
            },
            description: 'Content patch for pending orders only; lineItems replaces the full list.',
          },
        ],
      },
      Order: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', format: 'uuid' },
          customerId: { type: 'string', format: 'uuid' },
          currency: { type: 'string', enum: ['INR'] },
          lineItems: { type: 'array', minItems: 1, maxItems: 50, items: { $ref: '#/components/schemas/LineItem' } },
          totalMinor: { type: 'integer', minimum: 0, maximum: 5000000000000, description: 'Sum of lineTotalMinor.' },
          status: { type: 'string', enum: ['pending', 'paid', 'shipped', 'cancelled'] },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
        },
        required: ['id', 'customerId', 'currency', 'lineItems', 'totalMinor', 'status', 'createdAt', 'updatedAt'],
      },
      ErrorResponse: {
        type: 'object',
        additionalProperties: false,
        properties: {
          error: {
            type: 'object',
            additionalProperties: false,
            properties: {
              code: { type: 'string', description: 'Stable machine-readable error code.' },
              message: { type: 'string', description: 'Human-readable explanation safe to show to API clients.' },
              requestId: { type: 'string', description: 'Correlates with the X-Request-Id response header and server logs.' },
            },
            required: ['code', 'message', 'requestId'],
          },
        },
        required: ['error'],
      },
      Health: {
        type: 'object',
        additionalProperties: false,
        properties: { status: { type: 'string', enum: ['ok'] } },
        required: ['status'],
      },
    },
  },
};

await writeFile(new URL('../openapi.json', import.meta.url), `${JSON.stringify(spec, null, 2)}\n`, 'utf8');
console.log(`Wrote openapi.json (server: ${liveBaseUrl})`);
