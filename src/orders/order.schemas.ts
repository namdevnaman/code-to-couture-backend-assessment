/**
 * JSON Schemas for request validation and response serialization.
 *
 * Fastify's Ajv defaults are overridden in app.ts (coerceTypes: false,
 * removeAdditional: false, useDefaults: false) so numeric strings are rejected
 * and unknown properties produce a 400 instead of being silently stripped.
 */

export const orderIdParamsSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['orderId'],
  properties: {
    orderId: { type: 'string', format: 'uuid' },
  },
} as const;

export const idempotencyHeadersSchema = {
  type: 'object',
  // Other headers (host, accept, x-api-key, ...) must remain allowed.
  additionalProperties: true,
  properties: {
    'idempotency-key': { type: 'string', pattern: '^[A-Za-z0-9_-]{1,128}$' },
  },
} as const;

export const lineItemInputSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['productId', 'quantity', 'unitPriceMinor'],
  properties: {
    productId: { type: 'string', format: 'uuid' },
    quantity: { type: 'integer', minimum: 1, maximum: 1000 },
    unitPriceMinor: { type: 'integer', minimum: 0, maximum: 100_000_000 },
  },
} as const;

export const createOrderBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['customerId', 'currency', 'lineItems'],
  properties: {
    customerId: { type: 'string', format: 'uuid' },
    currency: { type: 'string', enum: ['INR'] },
    lineItems: {
      type: 'array',
      minItems: 1,
      maxItems: 50,
      items: lineItemInputSchema,
    },
  },
} as const;

/**
 * A PATCH is either a status-only change or a pending-order content edit, never
 * both and never empty. oneOf enforces the mutual exclusion.
 */
export const patchOrderBodySchema = {
  oneOf: [
    {
      type: 'object',
      additionalProperties: false,
      required: ['status'],
      properties: {
        status: { type: 'string', enum: ['paid', 'shipped'] },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      minProperties: 1,
      properties: {
        customerId: { type: 'string', format: 'uuid' },
        lineItems: {
          type: 'array',
          minItems: 1,
          maxItems: 50,
          items: lineItemInputSchema,
        },
      },
    },
  ],
} as const;

export const orderResponseSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'customerId', 'currency', 'lineItems', 'totalMinor', 'status', 'createdAt', 'updatedAt'],
  properties: {
    id: { type: 'string', format: 'uuid' },
    customerId: { type: 'string', format: 'uuid' },
    currency: { type: 'string', enum: ['INR'] },
    lineItems: {
      type: 'array',
      minItems: 1,
      maxItems: 50,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['productId', 'quantity', 'unitPriceMinor', 'lineTotalMinor'],
        properties: {
          productId: { type: 'string', format: 'uuid' },
          quantity: { type: 'integer', minimum: 1, maximum: 1000 },
          unitPriceMinor: { type: 'integer', minimum: 0, maximum: 100_000_000 },
          lineTotalMinor: { type: 'integer', minimum: 0, maximum: 100_000_000_000 },
        },
      },
    },
    totalMinor: { type: 'integer', minimum: 0, maximum: 5_000_000_000_000 },
    status: { type: 'string', enum: ['pending', 'paid', 'shipped', 'cancelled'] },
    createdAt: { type: 'string', format: 'date-time' },
    updatedAt: { type: 'string', format: 'date-time' },
  },
} as const;

export const healthResponseSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['status'],
  properties: {
    status: { type: 'string', enum: ['ok'] },
  },
} as const;

export const errorResponseSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['error'],
  properties: {
    error: {
      type: 'object',
      additionalProperties: false,
      required: ['code', 'message', 'requestId'],
      properties: {
        code: { type: 'string' },
        message: { type: 'string' },
        requestId: { type: 'string' },
      },
    },
  },
} as const;
