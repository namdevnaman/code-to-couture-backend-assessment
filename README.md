# Order Management API

Backend Developer technical assignment (`BE-CTC-2026`) for Code To Couture: a deployed order-management REST API with idempotent creates, API-key-protected writes, per-client write rate limiting, and a design for reliable Shopify webhook intake.

- **Live API and landing page:** <https://code-to-couture-backend-assessment.onrender.com/>
- **Swagger UI (live examples, Try it out):** <https://code-to-couture-backend-assessment.onrender.com/docs/>
- **Raw OpenAPI 3.1 document:** <https://code-to-couture-backend-assessment.onrender.com/openapi.json>
- **Postman collection:** [`postman/Order Management API.postman_collection.json`](postman/Order%20Management%20API.postman_collection.json) (12 requests with live response examples)
- **Shopify webhook system design:** [`doc/04-shopify-webhook-system-design.md`](doc/04-shopify-webhook-system-design.md) with the architecture diagram at [`doc/diagrams/shopify-webhook-flow.png`](doc/diagrams/shopify-webhook-flow.png)
- **GitHub repository:** <https://github.com/namdevnaman/code-to-couture-backend-assessment>

Open the hosted sandbox or Swagger UI and try any endpoint directly. All hosted requests use synthetic data and require no credentials. Local runs protect writes with `X-API-Key` by default.

## Screenshots

![Public demo landing page](doc/screenshots/live-home.png)

![Swagger UI showing a live 200 response for an order](doc/screenshots/live-swagger-response.png)

## Run locally

Prerequisites: Node.js 24 (`.node-version`), npm, and Docker with Compose for local PostgreSQL. The API runs on port `3000` by default.

```bash
npm ci
docker compose up -d db
cp .env.example .env
# Set ORDER_WRITE_API_KEY in .env (at least 16 characters).
npm run db:migrate
npm run dev
```

The database container creates the `orders` database and, on first start, the separate `orders_test` database used by integration tests. If you reuse an existing volume, create the test database once:

```bash
docker compose exec db createdb -U orders orders_test
```

Verify the running service and send a write. Use your configured local key:

```bash
read -rs ORDER_WRITE_API_KEY # enter the value from .env
curl -fsS http://localhost:3000/health/live
curl -fsS http://localhost:3000/health/ready

curl -fsS -X POST http://localhost:3000/v1/orders \
  -H 'Content-Type: application/json' \
  -H "X-API-Key: $ORDER_WRITE_API_KEY" \
  -H 'Idempotency-Key: local-create-001' \
  -d '{
    "customerId": "e0d71492-f936-4f92-aead-8c89fb569049",
    "currency": "INR",
    "lineItems": [
      { "productId": "f458df04-bb13-4c78-8d03-ea564b7f7fd0", "quantity": 2, "unitPriceMinor": 199900 },
      { "productId": "2f0e7d4c-1b6a-4f0e-9f3d-5c2b1a0d9e8f", "quantity": 1, "unitPriceMinor": 49900 }
    ]
  }'
```

Environment variables are documented in [`.env.example`](.env.example). Database migrations are SQL files in [`migrations/`](migrations/) and run with `npm run db:migrate` (local) or `npm run db:migrate:prod` (compiled `dist/db/migrate.js`).

### Tests and checks

```bash
npm run typecheck
npm run test:unit
docker compose up -d db    # integration tests need TEST_DATABASE_URL reachable
npm run test:integration
npm run test:coverage
npm run build
```

Integration tests refuse any database whose name does not end in `_test`. A GitHub Actions workflow in [`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs typecheck, unit and integration tests, and build.

## API

Base URL: `https://code-to-couture-backend-assessment.onrender.com`. Requests and responses with bodies use JSON. The hosted sandbox allows public writes. Other deployments require `X-API-Key` on writes by default.

Start with **Create an order** in [Swagger UI](https://code-to-couture-backend-assessment.onrender.com/docs/), then use the returned ID to read, update, and cancel the same order. The repository's [OpenAPI file](openapi.json) targets the public sandbox. A locally running instance serves a contract for its own authentication mode at `/openapi.json`.

| Action | Endpoint | Default auth | Success |
| --- | --- | --- | --- |
| Create | `POST /v1/orders` | `X-API-Key`, optional `Idempotency-Key` | `201` + `Location` |
| Read | `GET /v1/orders/{orderId}` | Public | `200` |
| Update | `PATCH /v1/orders/{orderId}` | `X-API-Key` | `200` |
| Cancel | `POST /v1/orders/{orderId}/cancel` | `X-API-Key` | `200` |
| Liveness | `GET /health/live` | Public | `200` |
| Readiness | `GET /health/ready` | Public | `200` or `503` |

### Request rules

- `customerId` and each `productId` are UUIDs (synthetic IDs; there is no customer or catalog table).
- `currency` must be `"INR"`; amounts are integer minor units (paise), never floats or decimals.
- `lineItems` has 1–50 items; `quantity` is an integer 1–1000; `unitPriceMinor` is an integer 0–100000000. The server computes `lineTotalMinor` and `totalMinor`.
- Unknown properties and numeric strings are rejected with `400 VALIDATION_ERROR`; the JSON body limit is 64 KiB (`413 PAYLOAD_TOO_LARGE`), and only JSON content types are accepted (`415 UNSUPPORTED_MEDIA_TYPE`).
- `PATCH` is exactly one of: a status-only change (`{"status":"paid"}` or `{"status":"shipped"}`), or a pending-order content edit (`customerId` and/or `lineItems`). Sending both status and content, or an empty object, is a validation error.
- Status flow: `pending → paid → shipped`. `pending` and `paid` orders can be cancelled; `shipped` is terminal; `cancelled` is terminal. Only pending orders accept content edits.
- Cancelling an already cancelled order returns the saved order and timestamp with `200` (idempotent no-op). Cancelling or editing past a terminal/paid state returns `409 INVALID_ORDER_TRANSITION`.

### Examples (captured from the live deployment)

Live responses for create, read, paid update, cancellation, idempotent replay, and validation errors are saved in [`doc/evidence/examples/`](doc/evidence/examples/) and embedded in the OpenAPI document and Postman collection.

Run the whole lifecycle against the public sandbox:

```bash
BASE_URL=https://code-to-couture-backend-assessment.onrender.com
ORDER_ID=$(curl -fsS "$BASE_URL/v1/orders" \
  -H 'Content-Type: application/json' \
  -d @doc/evidence/create-request.json | jq -er .id)

curl -fsS "$BASE_URL/v1/orders/$ORDER_ID"
curl -fsS -X PATCH "$BASE_URL/v1/orders/$ORDER_ID" \
  -H 'Content-Type: application/json' -d '{"status":"paid"}'
curl -fsS -X POST "$BASE_URL/v1/orders/$ORDER_ID/cancel"
```

### Error codes

| HTTP | Code | When |
| --- | --- | --- |
| 400 | `VALIDATION_ERROR` | Invalid params, headers, or body (including `oneOf` PATCH violations) |
| 401 | `UNAUTHORIZED` | Missing or wrong `X-API-Key` on a write in API-key mode |
| 404 | `ORDER_NOT_FOUND` | Unknown order ID |
| 409 | `INVALID_ORDER_TRANSITION` | Disallowed status change, edit after pending, or cancel after shipped |
| 409 | `IDEMPOTENCY_KEY_REUSED` | Same `Idempotency-Key` with a different normalized create payload |
| 413 | `PAYLOAD_TOO_LARGE` | Body over 64 KiB |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | Write without a JSON content type |
| 429 | `RATE_LIMITED` | Write rate limit exceeded; includes `Retry-After` |
| 500 | `INTERNAL_ERROR` | Unexpected server error |
| 503 | `SERVICE_UNAVAILABLE` | Readiness check could not reach PostgreSQL |

## Bonus features implemented

- **Idempotent create** (`Idempotency-Key` header on `POST /v1/orders`): the normalized payload is SHA-256 hashed, and the key reservation, order insert, and completion commit in one PostgreSQL transaction. Replaying the same key with the same payload returns the stored original `201` snapshot and `Location` header even after the order has changed; reusing the key with a different payload returns `409 IDEMPOTENCY_KEY_REUSED`. Keys are scoped by `IDEMPOTENCY_CLIENT_ID` (default `demo-client`).
- **Write rate limiting** (`@fastify/rate-limit`): write routes allow 10 requests per 60 seconds per client address (configurable with `WRITE_RATE_LIMIT_MAX` / `WRITE_RATE_LIMIT_WINDOW_SECONDS`), return `429 RATE_LIMITED` with `Retry-After`, and never limit reads or health checks. On the live Render deployment, `RATE_LIMIT_IP_HEADER=cf-connecting-ip` keys the limiter on Cloudflare's overwritten client IP header because Render sits behind Cloudflare and rotating internal proxies; a spoofed header is rejected by Cloudflare before reaching the app. See [`src/http/client-ip.ts`](src/http/client-ip.ts) and the live proof in [`doc/evidence/rate-limit.txt`](doc/evidence/rate-limit.txt).
- **Transactional state changes**: state transitions take a row lock (`SELECT ... FOR UPDATE`), so concurrent cancel/patch requests are serialized and a repeated cancel returns the saved order rather than mutating it again.

## Design decisions and trade-offs

PostgreSQL stores order headers (`orders`), line items (`order_items`), and idempotency records (`idempotency_keys`) via plain SQL migrations. All amounts are integers in minor units and totals are recomputed server-side in the same transaction that writes the order. State changes lock the order row before checking the transition, and idempotency reservation + order creation + completion are one transaction, so a crash cannot leave a half-created order or a consumed key without its response.

Deliberate demo choices:

- **Trusted client prices and synthetic identifiers.** The brief has no catalog or customer service, so `customerId`/`productId` are UUID format checks and `unitPriceMinor` comes from the client. A production launch would verify prices against a catalog service and authorize customers against real accounts.
- **Single shared write key.** `X-API-Key` is checked with `timingSafeEqual` over SHA-256 digests, using one configured key for all writers. The separate Render sandbox enables `PUBLIC_DEMO_MODE=true` and accepts synthetic orders without a key. Production would use per-client credentials, rotation, scopes, and authenticated reads for customer data; read endpoints here are public for reviewer convenience.
- **Single currency `INR` and fixed state machine.** No tax, shipping, refunds, payment capture, or inventory reservations; those belong to the wider commerce system.
- **No list endpoint, no pagination.** Matches the assignment brief; a production order service would add filtered, paginated lists.
- **Shopify webhooks are designed, not deployed.** [`doc/04-shopify-webhook-system-design.md`](doc/04-shopify-webhook-system-design.md) covers raw-body HMAC verification, commit-before-ack inbox storage, lease-based workers with `FOR UPDATE SKIP LOCKED`, backoff/dead-letter replay, and duplicate delivery. Implementing it would need a persistent webhook inbox table and worker process.

## Deployment and operations

The live instance runs on **Render** as a free Node web service in Singapore (`code-to-couture-backend-assessment`, defined in [`render.yaml`](render.yaml)), auto-deploying on pushes to `main`.

- **Build:** `npm ci --include=dev && npm run build` (the `--include=dev` flag ensures TypeScript is installed even with `NODE_ENV=production`).
- **Start:** `npm run start:render`, which runs `npm run db:migrate:prod` and then starts `node dist/server.js`.
- **Health checks:** Render uses `/health/ready` (verifies database reachability); `/health/live` is a liveness-only check.
- **Configuration.** The Render sandbox sets `PUBLIC_DEMO_MODE=true` and `RATE_LIMIT_IP_HEADER=cf-connecting-ip`. Render stores the demo database connection string as the `DATABASE_URL` secret.
- **Database.** The public sandbox uses a dedicated PostgreSQL database and role. Migrations run at startup. The backing Render Free PostgreSQL instance expires on January 10, 2027. Update `DATABASE_URL` and redeploy to move the sandbox to another PostgreSQL instance.
- **Free-tier cold start:** Render free web services spin down after a period of inactivity; the first request after idle can take several seconds while the instance starts. The same service hosts the landing page, Swagger UI, and OpenAPI file.
- **Static docs:** `/` serves the landing page from [`public/`](public/), `/docs/` serves Swagger UI, and `/openapi.json` serves the OpenAPI document. Cache headers are set per file type; the landing page uses `no-cache`.

## Evidence and deliverables

| Deliverable | Location |
| --- | --- |
| Live deployed API | <https://code-to-couture-backend-assessment.onrender.com/> |
| Live Swagger UI | <https://code-to-couture-backend-assessment.onrender.com/docs/> |
| OpenAPI document | [`openapi.json`](openapi.json) · <https://code-to-couture-backend-assessment.onrender.com/openapi.json> |
| Postman collection (live URL and saved examples) | [`postman/Order Management API.postman_collection.json`](postman/Order%20Management%20API.postman_collection.json) |
| Live captured examples | [`doc/evidence/examples/`](doc/evidence/examples/) |
| Rate-limit proof (live 200s then 429) | [`doc/evidence/rate-limit.txt`](doc/evidence/rate-limit.txt) |
| Live read load test | [`doc/evidence/load-test-live.txt`](doc/evidence/load-test-live.txt) |
| Shopify webhook system design | [`doc/04-shopify-webhook-system-design.md`](doc/04-shopify-webhook-system-design.md) |
| Architecture diagram | [`doc/diagrams/shopify-webhook-flow.png`](doc/diagrams/shopify-webhook-flow.png) (SVG: [`doc/diagrams/shopify-webhook-flow.svg`](doc/diagrams/shopify-webhook-flow.svg)) |
| Assignment guide and sample material | [`doc/`](doc/) |

### Regenerating docs and evidence

```bash
# Capture live examples (waits out 429 Retry-After automatically; never writes the key)
API_BASE_URL=https://code-to-couture-backend-assessment.onrender.com \
node scripts/capture-live-examples.mjs

# Rebuild OpenAPI and Postman examples from doc/evidence/examples/summary.json
node scripts/build-openapi.mjs
node scripts/build-postman.mjs

# Load test against a running API
node scripts/load-test.mjs --base-url http://localhost:3000 --order-id <order-uuid> --mode read --concurrency 20 --duration 10
```

The rate-limit evidence can be reproduced with `API_BASE_URL=https://code-to-couture-backend-assessment.onrender.com ORDER_ID="$ORDER_ID" bash doc/samples/rate-limit-live.sh` after the write window has reset.

## Walkthrough and submission

The 8–12 minute walkthrough is recorded separately by the candidate following the outline and email draft in [`doc/07-submission-and-recording.md`](doc/07-submission-and-recording.md). Add the recording URL to the submission email with a subject containing the exact code `BE-CTC-2026`, sent to both `ashutosh@codetocouture.com` and `hr@codetocouture.com`.

The recording should show the live URL, a readiness response, create/read/patch/cancel against the live deployment, a validation error and invalid transition, the route/service/transaction/test code, the Shopify design diagram, the idempotent replay or rate-limit evidence, and local setup plus where to find docs/examples.
