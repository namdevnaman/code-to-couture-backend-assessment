import { randomUUID } from 'node:crypto';
import path from 'node:path';
import rateLimit from '@fastify/rate-limit';
import Fastify, { LogController, type FastifyInstance, type FastifyServerOptions } from 'fastify';
import type { Pool } from 'pg';
import type { AppConfig } from './config.js';
import { registerDocs, registerLandingPage } from './docs/docs.routes.js';
import { createWriteAuthHook } from './http/api-key.js';
import { rateLimitKeyGenerator } from './http/client-ip.js';
import { RateLimitError, registerErrorHandling } from './http/errors.js';
import { registerHealthRoutes } from './http/health.routes.js';
import { createLoggerOptions } from './logger.js';
import { IdempotencyRepository } from './orders/idempotency.repository.js';
import { OrderRepository } from './orders/order.repository.js';
import { registerReadOrderRoutes, registerWriteOrderRoutes } from './orders/order.routes.js';
import { OrderService } from './orders/order.service.js';

export interface BuildAppOptions {
  config: AppConfig;
  pool: Pool;
  /** Override Fastify's logger (tests pass false or a capture stream). */
  logger?: FastifyServerOptions['logger'];
  /** Absolute path to the OpenAPI document. Defaults to ./openapi.json in the working directory. */
  openApiPath?: string;
  /** Absolute path to the static landing page directory. Defaults to ./public in the working directory. */
  publicDir?: string;
}

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

/**
 * Builds the Fastify application without listening, so tests can use inject().
 * The caller owns the pool and is responsible for closing it.
 */
export async function buildApp({ config, pool, logger, openApiPath, publicDir }: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: logger ?? createLoggerOptions(config),
    // Verified in tests: no type coercion, no silent removal of unknown keys.
    ajv: {
      customOptions: {
        coerceTypes: false,
        removeAdditional: false,
        useDefaults: false,
        allErrors: false,
      },
    },
    bodyLimit: config.bodyLimitBytes,
    // 0 means direct connection: X-Forwarded-For is ignored. A positive hop count
    // trusts only the proxy hops closest to us, so spoofed left-most entries
    // cannot bypass the rate limiter. Hop 0 is the TCP peer; hop 1 is the
    // right-most X-Forwarded-For entry.
    trustProxy: config.trustProxyHops > 0 ? (_address, hop) => hop < config.trustProxyHops : false,
    genReqId: (request) => {
      const supplied = request.headers['x-request-id'];
      return typeof supplied === 'string' && REQUEST_ID_PATTERN.test(supplied) ? supplied : `req-${randomUUID()}`;
    },
    requestIdHeader: false,
    logController: new LogController({ requestIdLogLabel: 'requestId' }),
  });

  // Fastify ships a text/plain parser by default; remove it so only JSON bodies
  // are accepted and other media types consistently return 415.
  app.removeContentTypeParser('text/plain');

  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('x-request-id', request.id);
    return payload;
  });

  registerErrorHandling(app);

  const orders = new OrderRepository();
  const idempotency = new IdempotencyRepository();
  const service = new OrderService(pool, orders, idempotency, {
    idempotencyClientId: config.idempotencyClientId,
  });

  registerHealthRoutes(app, pool);
  const writeApiKey = config.orderWriteApiKey;
  await registerDocs(app, openApiPath ?? path.resolve(process.cwd(), 'openapi.json'), writeApiKey === null);
  await registerLandingPage(app, publicDir ?? path.resolve(process.cwd(), 'public'));

  // Public reads in this demo (synthetic data only).
  await app.register(async (readScope) => {
    registerReadOrderRoutes(readScope, service);
  });

  // Writes live in one encapsulated scope. The plugin attaches its limiter as an
  // onRequest hook, while auth runs at preValidation: lifecycle order is
  // rate limit (onRequest) -> JSON parsing -> API key -> schema validation -> handler.
  // Invalid-key traffic is therefore bounded by the limiter as well.
  await app.register(async (writeScope) => {
    await writeScope.register(rateLimit, {
      global: true,
      max: config.writeRateLimitMax,
      timeWindow: config.writeRateLimitWindowSeconds * 1_000,
      keyGenerator: rateLimitKeyGenerator(config.rateLimitIpHeader),
      errorResponseBuilder: () => new RateLimitError(),
    });
    if (writeApiKey !== null) {
      writeScope.addHook('preValidation', createWriteAuthHook(writeApiKey));
    }
    registerWriteOrderRoutes(writeScope, service);
  });

  return app;
}
