import { readFile } from 'node:fs/promises';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import type { FastifyInstance } from 'fastify';

/**
 * Serves the hand-maintained OpenAPI document at /openapi.json and Swagger UI
 * at /docs. The spec is read once at startup so a missing or malformed file
 * fails fast instead of producing a broken docs page.
 */
export async function registerDocs(app: FastifyInstance, specPath: string): Promise<void> {
  const raw = await readFile(specPath, 'utf8');
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error(`OpenAPI specification at ${specPath} must be a JSON object.`);
  }

  await app.register(swagger, {
    mode: 'static',
    specification: { path: specPath, baseDir: path.dirname(specPath) },
  });

  await app.register(swaggerUi, {
    routePrefix: '/docs',
    uiConfig: {
      docExpansion: 'list',
      deepLinking: true,
      persistAuthorization: true,
      tryItOutEnabled: true,
    },
  });

  app.get('/openapi.json', async (_request, reply) => {
    reply.header('cache-control', 'public, max-age=300');
    return reply.type('application/json; charset=utf-8').send(raw);
  });
}

/**
 * Serves the static landing/docs page from /public at the site root. The page is
 * plain HTML/CSS with no build step, so it deploys inside the same container.
 */
export async function registerLandingPage(app: FastifyInstance, publicDir: string): Promise<void> {
  await app.register(fastifyStatic, {
    root: publicDir,
    prefix: '/',
    index: 'index.html',
    cacheControl: true,
    maxAge: '5m',
    setHeaders(reply, filePath) {
      if (filePath.endsWith('index.html')) reply.header('cache-control', 'no-cache');
    },
  });
}
