import type { FastifyServerOptions } from 'fastify';
import type { AppConfig } from './config.js';

type LoggerConfig = Exclude<FastifyServerOptions['logger'], boolean | undefined>;

/** Paths that must never appear in logs, regardless of which log call emits them. */
export const REDACTED_LOG_PATHS = [
  'req.headers.x-api-key',
  'req.headers.authorization',
  'req.headers.cookie',
  'headers.x-api-key',
];

/**
 * Structured JSON logger configuration. Request bodies are never logged by
 * Fastify, and API keys/cookies are redacted as a second line of defence.
 */
export function createLoggerOptions(config: AppConfig, stream?: { write(line: string): void }): LoggerConfig {
  return {
    level: config.logLevel,
    redact: { paths: REDACTED_LOG_PATHS, censor: '[REDACTED]' },
    base: { service: 'order-management-api', env: config.nodeEnv },
    ...(stream ? { stream } : {}),
  };
}
