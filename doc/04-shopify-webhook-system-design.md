# Reliable Shopify webhook processing

This design handles `orders/create` and `products/update` HTTPS deliveries for installed Shopify shops. The receiver stores events durably before acknowledging them. A separate worker processes them when the downstream service is available. The PostgreSQL inbox doubles as a work queue, which keeps the design small for the expected assignment scope.

![Shopify delivers webhooks to an HTTPS receiver. The receiver verifies and commits each delivery to a PostgreSQL inbox before responding 200. Workers claim persisted rows, call the downstream service, and record success, delayed retries, or dead-letter status. Monitoring covers intake, queue, and worker health.](diagrams/shopify-webhook-flow.png)

## Receive and acknowledge

1. Accept HTTPS POSTs with a bounded request body. Preserve the raw bytes. Verify the Shopify-provided HMAC with the official library or documented verification procedure before parsing or storing the delivery.
2. Resolve the installation from the shop metadata and accept only enabled topics. Store shop, topic, webhook ID, event ID, receipt time, and the minimal payload needed by the handler. Restrict access to stored order data and set a retention policy.
3. Insert an inbox row in PostgreSQL and commit. A unique key on `(shop_domain, webhook_id)` prevents duplicate work for repeated deliveries. A duplicate that already exists receives the same success acknowledgement.
4. Reply `200` after the insert or duplicate check commits. If storage is unavailable, respond with a retryable failure promptly. Never wait for a downstream API call to acknowledge receipt.

Shopify's HTTPS guide documents a one-second connection timeout and a five-second total request timeout. It also documents retries up to eight times over four hours for failed HTTPS deliveries. Keep the intake service warm and give it tight DB connection/query timeouts. Use the event ID to correlate deliveries from the same merchant action. Use the webhook ID to deduplicate physical deliveries. [Shopify HTTPS delivery guide](https://shopify.dev/docs/apps/build/webhooks/subscribe/https)

## Inbox and worker

Suggested inbox columns include the delivery identifiers, minimal payload, status, attempt count, next attempt time, lease expiry, claim token, and last error category. Index the due time for queued/retry rows and the lease expiry for processing rows. Use database time for lease and scheduling comparisons.

- A worker claims a batch of due rows under `FOR UPDATE SKIP LOCKED`, marks them processing with a fresh claim token and lease, and commits. No transaction stays open during a network call. Size the batch to fit worker concurrency and choose a lease longer than the processing deadline.
- A successful handler marks the row completed using the claim token. On worker crash or lease expiry, a later claim can recover the row. A stale worker cannot overwrite the outcome of a newer claim because state updates check the token.
- Timeouts, throttling, and transient upstream errors get exponential backoff with jitter. Honor upstream `Retry-After` where supplied. Limit processing attempts, for example to eight, and persist the next eligible time so retries survive a restart.
- Permanent failures and exhausted retries move to dead-letter status in the same table. Alert, inspect the redacted error, fix the cause, and requeue with an audit trail using the same effect identity. Replay a small batch first.

## Duplicate side effects and event ordering

A worker can succeed downstream and fail before recording completion. Use the same effect key on each attempt, such as `shop + webhook ID + handler name`, when the downstream API supports idempotency. For effects in your database, record a unique effect key and apply the state change in one transaction. If multiple subscriptions can trigger the same business effect, choose an identity at that effect's scope, such as shop plus Shopify order ID for one-time order creation. If the downstream service supports neither idempotent operations nor a reliable lookup, reconcile ambiguous attempts before replaying them.

Deliveries can arrive out of order. Upsert by shop plus Shopify resource ID and apply only newer source versions if the source provides a reliable ordering field. For state synchronization, fetch the latest object when necessary. Reconcile periodically from Shopify with an overlapping update window and idempotent upserts to recover missed events. Monitor expected subscriptions so an unhealthy or removed subscription is detected.

## Failure and recovery examples

| Failure | Behavior | What to inspect |
| --- | --- | --- |
| Shopify repeats a delivery | Existing inbox row acknowledged | Duplicate count and delivery ID |
| Inbox database unavailable | Receiver returns a failure so Shopify can retry | DB connectivity, receive 5xx, subscription health |
| Downstream unavailable for 10 minutes | Intake continues. Worker schedules retries and drains the backlog when service returns. | Oldest unprocessed age, due count, downstream error rate |
| Worker dies after a successful downstream call | Lease expires. Retry reuses the effect key. | Lease expiry count and downstream result for the same effect key |
| Poison event exhausts attempts | Move to dead-letter status and alert. Replay after fixing the cause. | Topic, error category, attempts, event and delivery IDs |
| Product updates arrive out of order | Apply a newer source version or reconcile against the latest Shopify resource | Resource ID, recorded source version, reconciliation lag |

## Monitor and alert

Track acknowledgement latency and success rate by topic, queue depth and oldest unprocessed age, processing success and duration, retry and dead-letter counts, expired leases, and reconciliation lag. Use structured logs with request ID, webhook ID, event ID, topic, and error category. Avoid logging raw payloads or credentials and keep metric labels low-cardinality.

As initial thresholds, investigate sustained acknowledgement failures, alert on any dead-letter row, and alert when the oldest unprocessed event exceeds five minutes. Tune these values against expected traffic and business tolerance. During an outage, confirm whether intake is still succeeding, identify the dependency that is failing, and verify that the queue age returns to baseline after recovery.

[Editable SVG diagram](diagrams/shopify-webhook-flow.svg) · [Official references](09-references.md)
