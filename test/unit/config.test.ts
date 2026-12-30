import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../../src/config.js';

const VALID_ENV = {
  NODE_ENV: 'production',
  PORT: '8080',
  HOST: '0.0.0.0',
  DATABASE_URL: 'postgresql://user:pass@db.example:5432/orders',
  ORDER_WRITE_API_KEY: 'a-strong-demo-write-key-1234',
  TRUST_PROXY_HOPS: '1',
  WRITE_RATE_LIMIT_MAX: '10',
  WRITE_RATE_LIMIT_WINDOW_SECONDS: '60',
  BODY_LIMIT_BYTES: '65536',
  LOG_LEVEL: 'info',
  SHUTDOWN_TIMEOUT_MS: '10000',
  IDEMPOTENCY_CLIENT_ID: 'demo-client',
};

function configProblems(env: Record<string, string | undefined>): string[] {
  try {
    loadConfig(env);
    return [];
  } catch (error) {
    if (error instanceof ConfigError) return error.problems;
    throw error;
  }
}

describe('loadConfig', () => {
  it('parses a complete environment', () => {
    const config = loadConfig(VALID_ENV);
    expect(config).toMatchObject({
      nodeEnv: 'production',
      port: 8080,
      host: '0.0.0.0',
      databaseUrl: VALID_ENV.DATABASE_URL,
      orderWriteApiKey: VALID_ENV.ORDER_WRITE_API_KEY,
      trustProxyHops: 1,
      writeRateLimitMax: 10,
      writeRateLimitWindowSeconds: 60,
      bodyLimitBytes: 65_536,
      logLevel: 'info',
      shutdownTimeoutMs: 10_000,
      idempotencyClientId: 'demo-client',
    });
  });

  it('applies documented defaults when optional variables are absent', () => {
    const config = loadConfig({
      DATABASE_URL: VALID_ENV.DATABASE_URL,
      ORDER_WRITE_API_KEY: VALID_ENV.ORDER_WRITE_API_KEY,
    });
    expect(config).toMatchObject({
      nodeEnv: 'development',
      host: '0.0.0.0',
      port: 3000,
      trustProxyHops: 0,
      writeRateLimitMax: 10,
      writeRateLimitWindowSeconds: 60,
      bodyLimitBytes: 65_536,
      logLevel: 'info',
      shutdownTimeoutMs: 10_000,
      idempotencyClientId: 'demo-client',
    });
  });

  it('requires explicit opt-in to run the public sandbox without a key', () => {
    const env = { ...VALID_ENV, ORDER_WRITE_API_KEY: undefined };
    expect(loadConfig({ ...env, PUBLIC_DEMO_MODE: 'true' }).orderWriteApiKey).toBeNull();
    expect(configProblems({ ...env, PUBLIC_DEMO_MODE: 'false' }).join(' ')).toContain('ORDER_WRITE_API_KEY');
    expect(configProblems({ ...env, PUBLIC_DEMO_MODE: 'yes' }).join(' ')).toContain('PUBLIC_DEMO_MODE');
  });

  it('reports every missing or malformed required variable at once', () => {
    const problems = configProblems({});
    expect(problems).toEqual(
      expect.arrayContaining([
        expect.stringContaining('DATABASE_URL is required'),
        expect.stringContaining('ORDER_WRITE_API_KEY is required'),
      ]),
    );
  });

  it('never includes secret values in error messages', () => {
    const shortSecret = 'too-short';
    const problems = configProblems({ ...VALID_ENV, ORDER_WRITE_API_KEY: shortSecret });
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.join(' ')).not.toContain(shortSecret);
  });

  it('rejects short API keys and accepts the 16-character minimum', () => {
    expect(configProblems({ ...VALID_ENV, ORDER_WRITE_API_KEY: '123456789012345' }).join(' ')).toContain(
      'at least 16 characters',
    );
    expect(configProblems({ ...VALID_ENV, ORDER_WRITE_API_KEY: '1234567890123456' })).toEqual([]);
  });

  it.each([
    'not-a-url',
    'mysql://user:pass@localhost:3306/db',
    'http://localhost:5432/db',
  ])('rejects invalid DATABASE_URL %s', (databaseUrl) => {
    expect(configProblems({ ...VALID_ENV, DATABASE_URL: databaseUrl }).join(' ')).toContain('DATABASE_URL');
  });

  it('accepts postgres:// and postgresql:// URLs', () => {
    expect(configProblems({ ...VALID_ENV, DATABASE_URL: 'postgres://u:p@localhost:5432/db' })).toEqual([]);
    expect(configProblems({ ...VALID_ENV, DATABASE_URL: 'postgresql://u:p@localhost:5432/db' })).toEqual([]);
  });

  it('rejects an unknown NODE_ENV', () => {
    expect(configProblems({ ...VALID_ENV, NODE_ENV: 'staging' }).join(' ')).toContain('NODE_ENV');
  });

  it.each([
    ['PORT', '0'],
    ['PORT', '65536'],
    ['PORT', 'abc'],
    ['PORT', '3000.5'],
    ['TRUST_PROXY_HOPS', '11'],
    ['TRUST_PROXY_HOPS', '-1'],
    ['WRITE_RATE_LIMIT_MAX', '0'],
    ['WRITE_RATE_LIMIT_WINDOW_SECONDS', '0'],
    ['BODY_LIMIT_BYTES', '100'],
    ['SHUTDOWN_TIMEOUT_MS', '50'],
  ])('rejects out-of-range %s=%s', (name, value) => {
    const problems = configProblems({ ...VALID_ENV, [name]: value });
    expect(problems.join(' ')).toContain(name);
  });

  it('rejects an unknown LOG_LEVEL and invalid IDEMPOTENCY_CLIENT_ID', () => {
    expect(configProblems({ ...VALID_ENV, LOG_LEVEL: 'verbose' }).join(' ')).toContain('LOG_LEVEL');
    expect(configProblems({ ...VALID_ENV, IDEMPOTENCY_CLIENT_ID: 'bad client id' }).join(' ')).toContain(
      'IDEMPOTENCY_CLIENT_ID',
    );
  });

  it('defaults RATE_LIMIT_IP_HEADER to unset and normalizes a valid header name', () => {
    expect(loadConfig(VALID_ENV).rateLimitIpHeader).toBeNull();
    expect(loadConfig({ ...VALID_ENV, RATE_LIMIT_IP_HEADER: '  ' }).rateLimitIpHeader).toBeNull();
    expect(loadConfig({ ...VALID_ENV, RATE_LIMIT_IP_HEADER: 'CF-Connecting-IP' }).rateLimitIpHeader).toBe(
      'cf-connecting-ip',
    );
  });

  it.each(['bad header', 'x_forwarded_for', 'a'.repeat(65), 'x-api-key!'])(
    'rejects malformed RATE_LIMIT_IP_HEADER %s',
    (value) => {
      expect(configProblems({ ...VALID_ENV, RATE_LIMIT_IP_HEADER: value }).join(' ')).toContain('RATE_LIMIT_IP_HEADER');
    },
  );
});
