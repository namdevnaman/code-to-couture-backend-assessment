// Builds openapi.json from one source of truth so request/response examples can
// be refreshed from live evidence with a single command:
//   node scripts/build-openapi.mjs
import { writeFile } from 'node:fs/promises';

// Update this after deploying (also the first entry under servers below).
const LIVE_BASE_URL = process.env.OPENAPI_LIVE_URL || 'https://code-to-couture-orders-api.onrender.com';

const examples = {
  customerId: 'e0d71492-f936-4f92-aead-8c89fb569049',
  productA: 'f458df04-bb13-4c78-8d03-ea564b7f7fd0',
  productB: '2f0e7d4c-1b6a-4f0e-9f3d-5c2b1a0d9e8f',
  orderId: '4dc46fcb-0b06-43ec-80bb-d58008d64949',
  createdAt: '2026-12-29T09:00:00.000Z',
  updatedAt: '2026-12-29T09:00:04.000Z',
  cancelledAt: '2026-12-29T09:00:07.000Z',
};

const sampleOrder = {
  id: examples.orderId,
  customerId: examples.customerId,
  currency: 'INR',
  lineItems: [
    { productId: examples.productA, quantity: 2, unitPriceMinor: 199900, lineTotalMinor: 399800 },
    { productId: examples.productB, quantity: 1, unitPriceMinor: 49900, lineTotalMinor: 49900 },
  ],
  totalMinor: 449700,
  status: 'pending',
  createdAt: examples.createdAt,
  updatedAt: examples.updatedAt,
};

const createRequest = {
  customerId: examples.customerId,
  currency: 'INR',
  lineItems: [
    { productId: examples.productA, quantity: 2, unitPriceMinor: 199900 },
    { productId: examples.productB, quantity: 1, unitPriceMinor: 49900 },
  ],
};

const errorExample = (code, message, requestId = 'req-7c1f3a52-9d0e-4b2a-8f61-2a5c9e4d1b70') => ({
  error: { code, message, requestId },
});

const json = (schemaRef, example, extra = {}) => ({
  schema: { $ref: schemaRef },
  ...(example !== undefined ? { example } : {}),
  ...extra,
});

const errorResponse = (description, code, message, extra = {}) => ({
  description,
  content: { 'application/json': json('#/components/schemas/ErrorResponse', errorExample(code, message)) },
  ...extra,
});

const rateLimitHeaders = {
  'Retry-After': {
    description: 'Whole seconds until the current rate-limit window resets.',
    schema: { type: 'integer', minimum: 1 },
    example: 60,
  },
  'X-RateLimit-Limit': { schema: { type: 'integer' }, example: 10 },
  'X-RateLimit-Remaining': { schema: { type: 'integer' }, example: 0 },
  'X-RateLimit-Reset': { schema: { type: 'integer' }, example: 60 },
};

const requestIdHeader = {
  'X-Request-Id': {
    description: 'Correlation ID for this request. Echoes a valid client-supplied X-Request-Id, otherwise generated.',
    schema: { type: 'string' },
    example: 'req-7c1f3a52-9d0e-4b2a-8f61-2a5c9e4d1b70',
  },
};

const orderIdParameter = {
  name: 'orderId',
  in: 'path',
  required: true,
  description: 'Order UUID returned by create.',
  schema: { type: 'string', format: 'uuid' },
  example: examples.orderId,
};

const commonWriteErrors = {
  400: errorResponse('Invalid request (malformed JSON, schema violation, or bad Idempotency-Key header)', 'VALIDATION_ERROR', 'body/lineItems must NOT have fewer than 1 items.'),
  401: errorResponse('Missing or invalid write API key', 'UNAUTHORIZED', 'A valid API key is required.'),
  413: errorResponse('Body exceeds 64 KiB', 'PAYLOAD_TOO_LARGE', 'The request body is too large.'),
  415: errorResponse('Body is not application/json', 'UNSUPPORTED_MEDIA_TYPE', 'Use application/json.'),
  429: errorResponse('Write rate limit reached', 'RATE_LIMITED', 'Too many write requests.', { headers: rateLimitHeaders }),
  500: errorResponse('Unexpected server failure', 'INTERNAL_ERROR', 'An unexpected error occurred.'),
};

const spec = {
  openapi: '3.1.0',
  info: {
    title: 'Order Management API',
    version: '1.0.0',
    description: [
      'Simplified order management REST API built for the Code To Couture backend assignment.',
      '',
      '**Authentication.** Writes (`POST /v1/orders`, `PATCH /v1/orders/{orderId}`, `POST /v1/orders/{orderId}/cancel`) require the `X-API-Key` header. Reads and health checks are public and serve synthetic demo data only.',
      '',
      '**Money.** All amounts are integer minor units (paise for INR). `lineTotalMinor = quantity × unitPriceMinor`; totals are computed server-side.',
      '',
      '**Idempotency (bonus).** Send an optional `Idempotency-Key` header on create. Replaying the same key with the same payload returns the original `201` response snapshot without creating another order. Reusing the key with a different payload returns `409 IDEMPOTENCY_KEY_REUSED`.',
      '',
      '**Rate limiting (bonus).** Write routes allow 10 requests per 60 seconds per client IP (configurable). Exceeding the limit returns `429 RATE_LIMITED` with `Retry-After`. Reads are not limited. Try the requests directly with the **Try it out** button; click **Authorize** and enter the demo write key for write operations.',
    ].join('\n'),
  },
  servers: [
    { url: LIVE_BASE_URL, description: 'Live deployment on Render (free instance; first request after 15 minutes idle may take up to a minute to wake)' },
    { url: 'http://localhost:3000', description: 'Local development' },
  ],
  tags: [
    { name: 'Orders', description: 'Create, read, update, and cancel orders' },
    { name: 'Health', description: 'Liveness and database readiness probes' },
  ],
  paths: {
    '/v1/orders': {
      post: {
        operationId: 'createOrder',
        summary: 'Create a pending order',
        description: 'Creates a pending order and returns it with server-computed line totals and total. Supports the optional Idempotency-Key header.',
        tags: ['Orders'],
        security: [{ WriteApiKey: [] }],
        parameters: [
          {
            name: 'Idempotency-Key',
            in: 'header',
            required: false,
            description: 'Optional bonus feature. 1–128 characters from [A-Za-z0-9_-]. Reuse only when retrying the exact same create request.',
            schema: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,128}$' },
            example: 'demo-create-001',
          },
        ],
        requestBody: {
          required: true,
          content: { 'application/json': json('#/components/schemas/CreateOrder', createRequest) },
        },
        responses: {
          201: {
            description: 'Order created. A replay with the same Idempotency-Key and payload returns the original response snapshot with the same status and Location.',
            headers: {
              Location: { description: 'Relative URL of the created order.', schema: { type: 'string' }, example: `/v1/orders/${examples.orderId}` },
              ...requestIdHeader,
            },
            content: { 'application/json': json('#/components/schemas/Order', sampleOrder) },
          },
          409: errorResponse('Idempotency key already used with a different payload', 'IDEMPOTENCY_KEY_REUSED', 'This idempotency key was used with a different order.'),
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
        security: [],
        responses: {
          200: {
            description: 'Order found',
            headers: requestIdHeader,
            content: { 'application/json': json('#/components/schemas/Order', sampleOrder) },
          },
          400: errorResponse('orderId is not a valid UUID', 'VALIDATION_ERROR', 'params/orderId must match format "uuid".'),
          404: errorResponse('Order does not exist', 'ORDER_NOT_FOUND', 'This order does not exist.'),
          500: commonWriteErrors[500],
        },
      },
      patch: {
        operationId: 'updateOrder',
        summary: 'Edit a pending order or advance its status',
        description: 'Two mutually exclusive forms: (1) a status-only patch, `{"status":"paid"}` from pending or `{"status":"shipped"}` from paid; or (2) a content patch on a pending order with `customerId` and/or a complete replacement `lineItems` array. Mixed or empty patches are rejected with 400.',
        tags: ['Orders'],
        security: [{ WriteApiKey: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/PatchOrder' },
              examples: {
                markPaid: { summary: 'Move pending → paid', value: { status: 'paid' } },
                markShipped: { summary: 'Move paid → shipped', value: { status: 'shipped' } },
                editContent: {
                  summary: 'Edit a pending order (pending only)',
                  value: {
                    customerId: examples.customerId,
                    lineItems: [{ productId: examples.productB, quantity: 3, unitPriceMinor: 49900 }],
                  },
                },
              },
            },
          },
        },
        responses: {
          200: {
            description: 'Order updated',
            headers: requestIdHeader,
            content: {
              'application/json': json('#/components/schemas/Order', {
                ...sampleOrder,
                status: 'paid',
                updatedAt: examples.updatedAt,
              }),
            },
          },
          404: errorResponse('Order does not exist', 'ORDER_NOT_FOUND', 'This order does not exist.'),
          409: errorResponse('Transition or edit not allowed from the current status', 'INVALID_ORDER_TRANSITION', 'Only a pending order can move to paid.'),
          ...commonWriteErrors,
        },
      },
    },
    '/v1/orders/{orderId}/cancel': {
      parameters: [orderIdParameter],
      post: {
        operationId: 'cancelOrder',
        summary: 'Cancel an order',
        description: 'Send an empty body (no Content-Type header). Pending and paid orders transition to cancelled. Cancelling an already-cancelled order is idempotent and returns the saved order, including its original updatedAt. Shipped orders cannot be cancelled (409). Under the demo policy no payment or refund calls are made.',
        tags: ['Orders'],
        security: [{ WriteApiKey: [] }],
        responses: {
          200: {
            description: 'Order cancelled (or already cancelled)',
            headers: requestIdHeader,
            content: {
              'application/json': json('#/components/schemas/Order', {
                ...sampleOrder,
                status: 'cancelled',
                updatedAt: examples.cancelledAt,
              }),
            },
          },
          404: errorResponse('Order does not exist', 'ORDER_NOT_FOUND', 'This order does not exist.'),
          409: errorResponse('Order can no longer be cancelled', 'INVALID_ORDER_TRANSITION', 'A shipped order cannot be cancelled.'),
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
        security: [],
        responses: {
          200: {
            description: 'Process is live',
            content: { 'application/json': json('#/components/schemas/Health', { status: 'ok' }) },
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
        security: [],
        responses: {
          200: {
            description: 'Database reachable',
            content: { 'application/json': json('#/components/schemas/Health', { status: 'ok' }) },
          },
          503: errorResponse('Database unavailable or timed out', 'SERVICE_UNAVAILABLE', 'Service is not ready.'),
        },
      },
    },
  },
  components: {
    securitySchemes: {
      WriteApiKey: {
        type: 'apiKey',
        in: 'header',
        name: 'X-API-Key',
        description: 'Demo write key. Request it from the author privately; it is not committed to the repository.',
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
console.log(`Wrote openapi.json (server: ${LIVE_BASE_URL})`);
