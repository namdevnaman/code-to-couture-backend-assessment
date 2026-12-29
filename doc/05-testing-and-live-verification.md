# Testing and live verification

## Build the test suite

| Test level | Cases to cover |
| --- | --- |
| Unit | Money totals, line order, each state transition, pending-only edit, repeated cancel, terminal states |
| HTTP | Required key on each write, malformed JSON, invalid UUID, unknown properties, numeric string rejected, zero quantity, excessive item count, consistent errors, `Location` on create |
| Database integration | Clean migrations, read after process restart, transactional item replacement, rollback, conflicting simultaneous transitions, stable timestamps on replayed cancel |
| Idempotency bonus | Same key/body returns original result even after patch, different body returns 409, concurrent same-key creates one order, forced failure can be retried with the same key |
| Rate-limit bonus | Write requests hit `429` and `Retry-After`, reads still work, window resets, untrusted forwarded-IP values cannot bypass the configured limit |
| Production smoke | External HTTPS, ready endpoint, create, read, edit, cancel, repeated cancel, valid missing-order `404` |

Use Fastify's `inject()` for HTTP-level tests without opening a listening socket. Run transaction and concurrency cases against PostgreSQL. Unit-test the pure rules separately. For a real concurrency test, synchronize concurrent requests or database sessions so they overlap deliberately, then assert database row counts and final state.

## Capture the live proof

1. Deploy and check `/health/ready` from an external client.
2. Update the `servers` URL in [the OpenAPI sample](samples/openapi.json) to the public deployed base URL. Remove optional features, limits, or error examples your actual API does not implement. Update the endpoints if you change the contract.
3. From the repo root, run the sample script with your actual base URL and a write key. It checks the four order actions plus selected errors and writes sanitized evidence under `doc/evidence/` by default. It creates an order using synthetic UUIDs and leaves it cancelled.

```bash
export API_BASE_URL='https://replace-with-your-api.example'
read -r -s API_KEY
export API_KEY
bash doc/samples/smoke-live.sh
unset API_KEY
```

4. Save live request and response examples with status codes to your Postman collection or OpenAPI documentation. The JSON in this bundle is illustrative. Populate its examples using your captured bodies and keep evidence files free of API keys. Use the created ID for read, patch, and cancel examples. Re-run after any contract or deployment changes.
5. If you prefer Postman, use a collection variable `baseUrl` pointing to the deployment, an `orderId` variable set from create, and a local or secret `apiKey` variable for writes. Save real responses and export the collection JSON. Import into a clean workspace and test it without relying on your personal environment.
6. If you implemented rate limiting, wait for a clean window and then run the optional script against a synthetic cancelled order ID from the smoke output. It uses repeated cancel calls so successful probes leave the order in its terminal state. The 12-request default is enough to demonstrate the proposed 10-write window.

```bash
export API_BASE_URL='https://replace-with-your-api.example'
export ORDER_ID='<cancelled synthetic order UUID>'
read -r -s API_KEY
export API_KEY
mkdir -p doc/evidence
set -o pipefail
bash doc/samples/rate-limit-live.sh | tee doc/evidence/rate-limit.txt
unset API_KEY
```

Evidence should show at least one successful request, then the first `429` with `Retry-After`. If the run starts at `429`, wait for the current window to expire and try again. Wait for the window to clear before recording your main demo.
