import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { errorResponseSchema, healthResponseSchema } from '../orders/order.schemas.js';
import { errorEnvelope } from './errors.js';

const READINESS_TIMEOUT_MS = 2_000;

async function databaseIsReachable(pool: Pool): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      pool.query('SELECT 1'),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Readiness check timed out.')), READINESS_TIMEOUT_MS);
        timer.unref();
      }),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function registerHealthRoutes(app: FastifyInstance, pool: Pool): void {
  app.get('/health/live', { schema: { response: { 200: healthResponseSchema } } }, async () => ({ status: 'ok' as const }));

  app.get(
    '/health/ready',
    { schema: { response: { 200: healthResponseSchema, 503: errorResponseSchema } } },
    async (request, reply) => {
      if (await databaseIsReachable(pool)) return { status: 'ok' as const };
      request.log.warn('Readiness check failed: database is unreachable');
      return reply.code(503).send(errorEnvelope('SERVICE_UNAVAILABLE', 'Service is not ready.', request.id));
    },
  );
}
