import type { FastifyInstance } from 'fastify';
import {
  createOrderBodySchema,
  idempotencyHeadersSchema,
  orderIdParamsSchema,
  orderResponseSchema,
  patchOrderBodySchema,
} from './order.schemas.js';
import type { OrderService } from './order.service.js';
import type { CreateOrderInput, OrderPatch } from './order.types.js';

interface OrderIdParams {
  orderId: string;
}

interface CreateOrderRequest {
  Body: CreateOrderInput;
  Headers: { 'idempotency-key'?: string };
}

/** Public read route (synthetic demo data). */
export function registerReadOrderRoutes(app: FastifyInstance, service: OrderService): void {
  app.get<{ Params: OrderIdParams }>(
    '/v1/orders/:orderId',
    {
      schema: {
        params: orderIdParamsSchema,
        response: { 200: orderResponseSchema },
      },
    },
    async (request) => service.getOrder(request.params.orderId),
  );
}

/**
 * Write routes. The caller (app.ts) must run these inside the encapsulated scope
 * that applies the write rate limiter and API-key authentication first.
 */
export function registerWriteOrderRoutes(app: FastifyInstance, service: OrderService): void {
  app.post<CreateOrderRequest>(
    '/v1/orders',
    {
      schema: {
        headers: idempotencyHeadersSchema,
        body: createOrderBodySchema,
        response: { 201: orderResponseSchema },
      },
    },
    async (request, reply) => {
      const idempotencyKey = request.headers['idempotency-key'];
      const result = await service.createOrder(request.body, idempotencyKey);
      return reply.code(201).header('Location', `/v1/orders/${result.order.id}`).send(result.order);
    },
  );

  app.patch<{ Params: OrderIdParams; Body: OrderPatch }>(
    '/v1/orders/:orderId',
    {
      schema: {
        params: orderIdParamsSchema,
        body: patchOrderBodySchema,
        response: { 200: orderResponseSchema },
      },
    },
    async (request) => service.updateOrder(request.params.orderId, request.body),
  );

  app.post<{ Params: OrderIdParams }>(
    '/v1/orders/:orderId/cancel',
    {
      schema: {
        params: orderIdParamsSchema,
        response: { 200: orderResponseSchema },
      },
    },
    async (request) => service.cancelOrder(request.params.orderId),
  );
}
