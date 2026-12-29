# Order API and data design

## HTTP contract

Base prefix `/v1`. Send `X-API-Key` on every write. Reads in this assignment demo use synthetic data and require no key.

| Method and path | Request | Success |
| --- | --- | --- |
| `POST /v1/orders` | Customer ID, currency, and line items | `201`, complete order, and `Location: /v1/orders/{orderId}` |
| `GET /v1/orders/{orderId}` | UUID path parameter | `200` and complete order |
| `PATCH /v1/orders/{orderId}` | Change status or edit pending order | `200` and updated order |
| `POST /v1/orders/{orderId}/cancel` | Empty body | `200` and cancelled order |
| `GET /health/live` | None | `200` while the HTTP process responds |
| `GET /health/ready` | None | `200` when a bounded DB check succeeds, otherwise `503` |

Create takes `customerId`, `currency` fixed to `INR`, and 1–50 `lineItems`. Each line takes `productId` (UUID), `quantity` (integer 1–1,000), and `unitPriceMinor` (integer 0–100,000,000). Duplicate product IDs are allowed and retain their individual positions and prices. Customer and product IDs are opaque synthetic references. This application owns order snapshots of item prices. The inputs keep the maximum total at 5,000,000,000,000 minor units, inside JavaScript's safe-integer range.

Return `id`, customer ID, currency, line items including `lineTotalMinor`, `totalMinor`, status, `createdAt`, and `updatedAt`. Serialize timestamps as UTC ISO 8601 strings. Compute totals server-side. Reject extra fields, unknown statuses, invalid UUIDs, and non-integer numeric inputs. Verify in tests that the schema compiler does not silently coerce body fields or remove unknown properties.

A patch has either `{"status":"paid"}` or `{"status":"shipped"}`, or one or both of `customerId` and a complete replacement `lineItems` array. Pending-only edits recalculate totals and leave currency fixed. Reject an empty or mixed patch. A new order starts pending. Use the dedicated cancel route to cancel.

| Current status | Content edits | Status patch | Cancel |
| --- | --- | --- | --- |
| Pending | Allowed | Paid | Cancelled |
| Paid | Conflict | Shipped | Cancelled |
| Shipped | Conflict | Conflict | Conflict |
| Cancelled | Conflict | Conflict | Return existing cancelled order |

The demo cancellation policy makes no payment or refund calls. Production cancellation for a paid order requires an agreed refund workflow.

## Error response

```json
{
  "error": {
    "code": "INVALID_ORDER_TRANSITION",
    "message": "A shipped order cannot be cancelled.",
    "requestId": "req-42"
  }
}
```

| HTTP | Error code | When to use it |
| --- | --- | --- |
| 400 | `VALIDATION_ERROR` | Malformed JSON, bad UUID, invalid body, or invalid optional key header |
| 401 | `UNAUTHORIZED` | Missing or invalid write API key |
| 404 | `ORDER_NOT_FOUND` | Valid order UUID absent from the database |
| 409 | `INVALID_ORDER_TRANSITION` | Edit, move, or cancellation disallowed by state |
| 409 | `IDEMPOTENCY_KEY_REUSED` | Same idempotency key with a different validated payload |
| 413 | `PAYLOAD_TOO_LARGE` | Body exceeds the configured limit |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | Request body uses an unsupported content type |
| 429 | `RATE_LIMITED` | Optional write limit reached, with `Retry-After` in whole seconds |
| 500 | `INTERNAL_ERROR` | Unexpected application or database failure |
| 503 | `SERVICE_UNAVAILABLE` | Readiness dependency check fails |

Keep exception messages and database details in private redacted logs. Authenticate writes through a common hook. Validate the key at startup, use a standard constant-time comparison for equal-length key digests, and keep the secret in environment configuration. Set a modest body cap such as 64 KiB and document it. Redact API keys and order request bodies from log output.

## Relational model

| Table | Columns and constraints |
| --- | --- |
| `orders` | UUID primary key, customer UUID, currency with INR check, allowed status check, nonnegative `BIGINT` total, created and updated `TIMESTAMPTZ` |
| `order_items` | Order FK, position, product UUID, bounded quantity, bounded unit price, primary key on order ID and position |
| `idempotency_keys` (bonus) | Primary key on client identifier and key, request digest, order FK, JSON response snapshot, response status, creation timestamp |

Use position to return the line items in input order. Map PostgreSQL `BIGINT` values to checked JavaScript integers when serializing, since a DB driver may decode them as strings. Derive line totals from prices and quantities. Store the aggregate in the order row in the same transaction as any changes to items.

- **Create** inserts an order and its line items in one transaction. Roll back if any insert fails.
- **Read** fetches order and line items in one statement or a consistent snapshot so a concurrent write cannot mix different versions.
- **Patch and cancel** lock the order row in a short transaction, check the current state, then commit the changes. For item replacement, delete and insert the items and update the total in the same transaction. Use the same lock order for every order mutation. A repeated cancel returns the saved order and timestamp.
- A pending edit racing with payment may succeed before payment acquires the lock, or fail after payment. Each result corresponds to a valid serial order. Client-visible overwrite protection can be added with a resource version or `ETag` and `If-Match`.

## Optional idempotent creation

Accept an optional `Idempotency-Key` on create. Use a documented 1–128 character allowlist such as letters, digits, hyphens, and underscores. Scope it to a stable client identifier that survives API key rotation. A single demo client can use one fixed ID.

1. Validate and normalize the input. Digest a canonical representation with fixed object-field ordering and original line-item order.
2. In a PostgreSQL transaction, try to insert a reservation using its unique key and `ON CONFLICT DO NOTHING RETURNING`. The reservation's result fields start nullable, and the creating transaction fills them before commit.
3. If inserted, create the order in the same transaction. Save the original status, serialized response snapshot, and order ID. Commit before replying.
4. If it conflicted, read the committed record in a separate statement at `READ COMMITTED`. Return its original `201`, body, and `Location` for a matching digest. Return `409` for a different digest. A transaction rollback removes the reservation and the partial order together.

Leave keys in place for the short-lived demo. Define a retention window, cleanup policy, and client retry contract before a public production launch.

## Optional write rate limit

Use a verified rate-limit plugin or equivalent middleware on the three write routes. A demo can start at 10 writes per 60 seconds per client IP in one instance. Run the limiter before write authentication so invalid-key traffic is also bounded. Configure trusted proxy handling only for the actual deployment proxy boundary. Otherwise choose and document a verified fallback based on the available address information. Return the standard error envelope and `Retry-After`. Use a shared atomic store and verified per-client quotas if scaling horizontally. Run the demo from a controlled client against your own service.
