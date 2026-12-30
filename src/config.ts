export type NodeEnv = 'development' | 'test' | 'production';

export interface AppConfig {
  nodeEnv: NodeEnv;
  host: string;
  port: number;
  databaseUrl: string;
  orderWriteApiKey: string | null;
  trustProxyHops: number;
  /** Edge-written client IP header used for rate-limit keys; null = use request.ip. */
  rateLimitIpHeader: string | null;
  writeRateLimitMax: number;
  writeRateLimitWindowSeconds: number;
  bodyLimitBytes: number;
  logLevel: string;
  shutdownTimeoutMs: number;
  /** Stable client identifier used to scope idempotency keys across API-key rotations. */
  idempotencyClientId: string;
}

export class ConfigError extends Error {
  constructor(public readonly problems: string[]) {
    super(`Invalid configuration:\n- ${problems.join('\n- ')}`);
    this.name = 'ConfigError';
  }
}

const LOG_LEVELS = new Set(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']);
const NODE_ENVS = new Set<NodeEnv>(['development', 'test', 'production']);
const MIN_API_KEY_LENGTH = 16;

type Env = Record<string, string | undefined>;

function readInteger(
  env: Env,
  name: string,
  fallback: number,
  min: number,
  max: number,
  problems: string[],
): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  if (!/^\d+$/.test(raw)) {
    problems.push(`${name} must be an integer between ${min} and ${max}.`);
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    problems.push(`${name} must be an integer between ${min} and ${max}.`);
    return fallback;
  }
  return value;
}

/**
 * Reads and validates all runtime configuration. Secrets are never included in
 * error messages.
 */
export function loadConfig(env: Env = process.env): AppConfig {
  const problems: string[] = [];

  const rawNodeEnv = env.NODE_ENV ?? 'development';
  if (!NODE_ENVS.has(rawNodeEnv as NodeEnv)) {
    problems.push('NODE_ENV must be one of development, test, production.');
  }
  const nodeEnv = (NODE_ENVS.has(rawNodeEnv as NodeEnv) ? rawNodeEnv : 'development') as NodeEnv;

  const databaseUrl = env.DATABASE_URL ?? '';
  if (databaseUrl === '') {
    problems.push('DATABASE_URL is required.');
  } else {
    try {
      const parsed = new URL(databaseUrl);
      if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
        problems.push('DATABASE_URL must use the postgres:// or postgresql:// scheme.');
      }
    } catch {
      problems.push('DATABASE_URL must be a valid PostgreSQL connection URL.');
    }
  }

  const demoMode = env.PUBLIC_DEMO_MODE ?? 'false';
  if (demoMode !== 'true' && demoMode !== 'false') {
    problems.push('PUBLIC_DEMO_MODE must be true or false.');
  }

  const orderWriteApiKey = demoMode === 'true' ? null : env.ORDER_WRITE_API_KEY ?? '';
  if (orderWriteApiKey !== null && orderWriteApiKey.length < MIN_API_KEY_LENGTH) {
    problems.push(`ORDER_WRITE_API_KEY is required and must be at least ${MIN_API_KEY_LENGTH} characters long.`);
  } else if (orderWriteApiKey !== null && orderWriteApiKey.length > 512) {
    problems.push('ORDER_WRITE_API_KEY must be at most 512 characters long.');
  }

  const host = env.HOST ?? '0.0.0.0';
  if (host.trim() === '') problems.push('HOST must not be empty.');

  const logLevel = env.LOG_LEVEL ?? 'info';
  if (!LOG_LEVELS.has(logLevel)) {
    problems.push(`LOG_LEVEL must be one of ${[...LOG_LEVELS].join(', ')}.`);
  }

  const idempotencyClientId = env.IDEMPOTENCY_CLIENT_ID ?? 'demo-client';
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(idempotencyClientId)) {
    problems.push('IDEMPOTENCY_CLIENT_ID must match ^[A-Za-z0-9_-]{1,64}$.');
  }

  const rawIpHeader = (env.RATE_LIMIT_IP_HEADER ?? '').trim().toLowerCase();
  const rateLimitIpHeader = rawIpHeader === '' ? null : rawIpHeader;
  if (rateLimitIpHeader !== null && !/^[a-z0-9-]{1,64}$/.test(rateLimitIpHeader)) {
    problems.push('RATE_LIMIT_IP_HEADER must be a valid lowercase HTTP header name (letters, digits, hyphens).');
  }

  const config: AppConfig = {
    nodeEnv,
    host,
    port: readInteger(env, 'PORT', 3000, 1, 65535, problems),
    databaseUrl,
    orderWriteApiKey,
    trustProxyHops: readInteger(env, 'TRUST_PROXY_HOPS', 0, 0, 10, problems),
    rateLimitIpHeader,
    writeRateLimitMax: readInteger(env, 'WRITE_RATE_LIMIT_MAX', 10, 1, 100_000, problems),
    writeRateLimitWindowSeconds: readInteger(env, 'WRITE_RATE_LIMIT_WINDOW_SECONDS', 60, 1, 86_400, problems),
    bodyLimitBytes: readInteger(env, 'BODY_LIMIT_BYTES', 65_536, 1_024, 1_048_576, problems),
    logLevel,
    shutdownTimeoutMs: readInteger(env, 'SHUTDOWN_TIMEOUT_MS', 10_000, 100, 120_000, problems),
    idempotencyClientId,
  };

  if (problems.length > 0) throw new ConfigError(problems);
  return config;
}
