import { isIP } from 'node:net';
import type { FastifyRequest } from 'fastify';

/**
 * Builds the write-rate-limit key function.
 *
 * By default Fastify's `request.ip` is used, which honours `trustProxy`
 * (TRUST_PROXY_HOPS). When the deployment edge guarantees a client-IP header
 * that it overwrites on every request (Cloudflare's `cf-connecting-ip` on
 * Render), name it in RATE_LIMIT_IP_HEADER so the limiter keys on that address
 * instead of the hop chain, which includes Render's rotating proxies.
 *
 * Values that are missing, repeated, or not a plain IPv4/IPv6 address are
 * ignored, falling back to request.ip rather than trusting arbitrary strings.
 */
export function rateLimitKeyGenerator(headerName: string | null): (request: FastifyRequest) => string {
  const header = headerName?.toLowerCase() ?? null;
  return (request) => {
    if (header !== null) {
      const raw = request.headers[header];
      if (typeof raw === 'string') {
        const candidate = raw.trim();
        if (isIP(candidate) !== 0) return candidate.toLowerCase();
      }
    }
    return request.ip;
  };
}
