#!/usr/bin/env node
// Dependency-free load probe for the order API.
//
//   node scripts/load-test.mjs --base-url http://localhost:3000 --api-key "$KEY"
//
// Options:
//   --base-url <url>       API base URL (default: http://localhost:3000)
//   --api-key <key>        Write key; required when seeding an order or using mixed/write mode
//   --order-id <uuid>      Existing order id to read and (idempotently) cancel
//   --mode read|mixed      read = GET order only; mixed = mostly reads with 1 in 10 idempotent cancels
//   --concurrency <n>      Concurrent in-flight requests (default: 20)
//   --duration <seconds>   Test duration in seconds (default: 10)
//   --json                 Print the summary as JSON
//
// Create mode is intentionally excluded: it would insert unbounded rows. Write probes use
// the idempotent cancel endpoint on one seed order, so repeated calls are safe no-ops.
import { randomUUID } from 'node:crypto';

function parseArgs(argv) {
  const options = {
    baseUrl: 'http://localhost:3000',
    apiKey: process.env.API_KEY ?? '',
    orderId: '',
    mode: 'read',
    concurrency: 20,
    duration: 10,
    json: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (value === undefined) throw new Error(`Missing value for ${arg}`);
      i += 1;
      return value;
    };
    switch (arg) {
      case '--base-url':
        options.baseUrl = next();
        break;
      case '--api-key':
        options.apiKey = next();
        break;
      case '--order-id':
        options.orderId = next();
        break;
      case '--mode':
        options.mode = next();
        break;
      case '--concurrency':
        options.concurrency = Number(next());
        break;
      case '--duration':
        options.duration = Number(next());
        break;
      case '--json':
        options.json = true;
        break;
      case '--help':
      case '-h':
        console.log(
          'Usage: node scripts/load-test.mjs --base-url URL [--api-key KEY] [--order-id UUID] [--mode read|mixed] [--concurrency N] [--duration SECONDS] [--json]',
        );
        process.exit(0);
        break;
      default:
        throw new Error(`Unknown option: ${arg}`);
    }
  }
  if (!['read', 'mixed'].includes(options.mode)) throw new Error('--mode must be read or mixed');
  if (!Number.isInteger(options.concurrency) || options.concurrency < 1) throw new Error('--concurrency must be a positive integer');
  if (!Number.isFinite(options.duration) || options.duration <= 0) throw new Error('--duration must be a positive number');
  options.baseUrl = options.baseUrl.replace(/\/$/, '');
  return options;
}

async function seedOrder(options) {
  const body = {
    customerId: 'e0d71492-f936-4f92-aead-8c89fb569049',
    currency: 'INR',
    lineItems: [{ productId: 'f458df04-bb13-4c78-8d03-ea564b7f7fd0', quantity: 1, unitPriceMinor: 129900 }],
  };
  const response = await fetch(`${options.baseUrl}/v1/orders`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': options.apiKey, 'idempotency-key': `loadtest-seed-${randomUUID()}` },
    body: JSON.stringify(body),
  });
  const payload = await response.json();
  if (response.status !== 201) throw new Error(`Seed create failed: HTTP ${response.status} ${JSON.stringify(payload)}`);
  return payload.id;
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)];
}

const options = parseArgs(process.argv.slice(2));
if (!options.orderId) {
  if (!options.apiKey && options.mode === 'mixed') throw new Error('--api-key is required to seed an order');
  if (options.apiKey) options.orderId = await seedOrder(options);
  else throw new Error('Provide --order-id or --api-key (to seed a synthetic order)');
}

const orderPath = `${options.baseUrl}/v1/orders/${options.orderId}`;
const latencies = [];
const statusCounts = {};
const errorSamples = [];
let sequence = 0;
const startedAt = performance.now();
const deadline = startedAt + options.duration * 1000;

async function worker() {
  while (performance.now() < deadline) {
    sequence += 1;
    const isWrite = options.mode === 'mixed' && sequence % 10 === 0;
    const url = isWrite ? `${orderPath}/cancel` : orderPath;
    const init = { method: isWrite ? 'POST' : 'GET', headers: {} };
    if (isWrite) init.headers['x-api-key'] = options.apiKey;
    const begin = performance.now();
    try {
      const response = await fetch(url, init);
      await response.arrayBuffer();
      latencies.push(performance.now() - begin);
      const key = String(response.status);
      statusCounts[key] = (statusCounts[key] ?? 0) + 1;
      if (![200, 429].includes(response.status) && errorSamples.length < 5) {
        errorSamples.push({ method: init.method, url, status: response.status });
      }
    } catch (error) {
      latencies.push(performance.now() - begin);
      statusCounts.ERROR = (statusCounts.ERROR ?? 0) + 1;
      if (errorSamples.length < 5) errorSamples.push({ method: init.method, url, error: String(error) });
    }
  }
}

await Promise.all(Array.from({ length: options.concurrency }, () => worker()));
const elapsedMs = performance.now() - startedAt;
latencies.sort((a, b) => a - b);

const summary = {
  baseUrl: options.baseUrl,
  mode: options.mode,
  orderId: options.orderId,
  concurrency: options.concurrency,
  elapsedSeconds: Number((elapsedMs / 1000).toFixed(2)),
  requests: latencies.length,
  requestsPerSecond: Number((latencies.length / (elapsedMs / 1000)).toFixed(1)),
  statusCounts,
  latencyMs: {
    p50: Number(percentile(latencies, 50).toFixed(1)),
    p90: Number(percentile(latencies, 90).toFixed(1)),
    p95: Number(percentile(latencies, 95).toFixed(1)),
    p99: Number(percentile(latencies, 99).toFixed(1)),
    max: Number((latencies.at(-1) ?? 0).toFixed(1)),
  },
  unexpectedErrorSamples: errorSamples,
};

if (options.json) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log(`Load test: ${summary.mode} mode against ${summary.baseUrl}`);
  console.log(`Order: ${summary.orderId} | concurrency ${summary.concurrency} | duration ${summary.elapsedSeconds}s`);
  console.log(`Requests: ${summary.requests} (${summary.requestsPerSecond} req/s)`);
  console.log(`Status counts: ${Object.entries(summary.statusCounts).map(([k, v]) => `${k}=${v}`).join(', ')}`);
  console.log(`Latency ms: p50=${summary.latencyMs.p50} p90=${summary.latencyMs.p90} p95=${summary.latencyMs.p95} p99=${summary.latencyMs.p99} max=${summary.latencyMs.max}`);
  if (summary.unexpectedErrorSamples.length > 0) {
    console.log(`Unexpected responses: ${JSON.stringify(summary.unexpectedErrorSamples)}`);
    process.exitCode = 1;
  }
}
const allowed = new Set(['200', '429']);
if (Object.keys(statusCounts).some((status) => !allowed.has(status))) process.exitCode = 1;
