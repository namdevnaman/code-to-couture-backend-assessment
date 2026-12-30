import { readFile } from 'node:fs/promises';
import fastifyStatic from '@fastify/static';
import swagger, { type StaticDocumentSpec } from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import type { FastifyInstance } from 'fastify';

/**
 * Serves the hand-maintained OpenAPI document at /openapi.json and Swagger UI
 * at /docs. The spec is read once at startup so a missing or malformed file
 * fails fast instead of producing a broken docs page.
 */
export async function registerDocs(app: FastifyInstance, specPath: string, publicDemo: boolean): Promise<void> {
  const parsed: unknown = JSON.parse(await readFile(specPath, 'utf8'));
  if (typeof parsed !== 'object' || parsed === null || !('paths' in parsed) || !('info' in parsed)) {
    throw new Error(`OpenAPI specification at ${specPath} must have info and paths.`);
  }

  const document = parsed as Extract<StaticDocumentSpec['document'], { openapi: string }>;
  document.servers = [{ url: '/', description: 'Current deployment' }];
  const access = publicDemo
    ? 'This public sandbox accepts synthetic orders without credentials.'
    : 'Writes require an X-API-Key. Use Authorize to enter your configured key.';
  document.info.description = `${access}\n\n${document.info.description ?? ''}`;

  for (const route of Object.values(document.paths)) {
    for (const operation of [route?.post, route?.patch]) {
      if (!operation) continue;
      operation.security = publicDemo ? [] : [{ WriteApiKey: [] }];
      if (publicDemo) delete operation.responses['401'];
    }
  }
  if (publicDemo && document.components) delete document.components.securitySchemes;

  await app.register(swagger, { mode: 'static', specification: { document } });

  await app.register(swaggerUi, {
    routePrefix: '/docs',
    uiConfig: {
      docExpansion: 'list',
      deepLinking: true,
      persistAuthorization: false,
      tryItOutEnabled: true,
    },
  });

  app.get('/openapi.json', async (_request, reply) => {
    reply.header('cache-control', 'public, max-age=300');
    return reply.type('application/json; charset=utf-8').send(document);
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
