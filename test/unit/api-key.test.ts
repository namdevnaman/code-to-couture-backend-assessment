import type { FastifyRequest } from 'fastify';
import { describe, expect, it } from 'vitest';
import { createWriteAuthHook } from '../../src/http/api-key.js';
import { AppError } from '../../src/http/errors.js';

const KEY = 'unit-test-write-key-0123456789';
const hook = createWriteAuthHook(KEY);

function requestWith(value: unknown): FastifyRequest {
  return { headers: value === undefined ? {} : { 'x-api-key': value } } as unknown as FastifyRequest;
}

async function expectUnauthorized(request: FastifyRequest): Promise<void> {
  try {
    await hook(request);
    throw new Error('Expected the hook to reject the request.');
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).statusCode).toBe(401);
    expect((error as AppError).code).toBe('UNAUTHORIZED');
    expect((error as AppError).message).toBe('A valid API key is required.');
  }
}

describe('createWriteAuthHook', () => {
  it('accepts the configured key', async () => {
    await expect(hook(requestWith(KEY))).resolves.toBeUndefined();
  });

  it.each([
    ['missing header', undefined],
    ['empty header', ''],
    ['wrong key of the same length', 'X'.repeat(KEY.length)],
    ['correct key with one character changed', `${KEY.slice(0, -1)}X`],
    ['prefix of the correct key', KEY.slice(0, -1)],
    ['correct key with a suffix', `${KEY}suffix`],
    ['unrelated key', 'some-other-valid-looking-key-0000'],
    ['duplicate headers (array)', [KEY, KEY]],
    ['overlong value', `${KEY}${'x'.repeat(600)}`],
  ])('rejects %s with 401 UNAUTHORIZED', async (_label, header) => {
    await expectUnauthorized(requestWith(header));
  });

  it('does not accept a key that differs only by case', async () => {
    await expectUnauthorized(requestWith(KEY.toUpperCase()));
  });
});
