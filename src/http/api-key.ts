import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { AppError } from './errors.js';

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/**
 * Builds an onRequest/preValidation hook that checks X-API-Key. Both values are
 * hashed first so comparison runs over equal-length 32-byte digests with
 * timingSafeEqual, regardless of the presented key's length.
 */
export function createWriteAuthHook(expectedApiKey: string): (request: FastifyRequest) => Promise<void> {
  const expectedDigest = sha256(expectedApiKey);

  return async function requireWriteApiKey(request: FastifyRequest): Promise<void> {
    const header = request.headers['x-api-key'];
    if (typeof header !== 'string' || header.length === 0 || header.length > 512) {
      throw new AppError(401, 'UNAUTHORIZED', 'A valid API key is required.');
    }
    const presentedDigest = sha256(header);
    if (!timingSafeEqual(expectedDigest, presentedDigest)) {
      throw new AppError(401, 'UNAUTHORIZED', 'A valid API key is required.');
    }
  };
}
