# Deploy and operate the order API

## Assignment deployment on Render

1. Create a GitHub repository and push the tested code. Verify CI passes. Use `npm ci` and pin your Node LTS major version in package metadata and the build image or platform settings.
2. Create a PostgreSQL database and a web service in the same region. Use the internal database URL where available. Confirm provider pricing and database expiry with the official free-tier docs before choosing a plan. [Render free-tier limits](https://render.com/docs/free)
3. Set `DATABASE_URL`, `ORDER_WRITE_API_KEY`, and `NODE_ENV=production` through hosting secrets. Listen on `0.0.0.0` and the platform-provided `PORT`. Set `/health/ready` as the health-check path. [Render web services](https://render.com/docs/web-services) · [Render health checks](https://render.com/docs/health-checks)
4. Build with `npm ci && npm run build`. Deploy the database schema before the application version that requires it. Use one migration runner with a schema migration history table and database lock. A supported pre-deploy hook can run it. On a plan without a hook, bootstrap with an authorized migration command from a trusted client. Use a restricted external DB connection for that single operation if needed, with TLS and provider access controls, then close external access when supported. For the demo's single process, one serialized migration command before server startup is also an option if it has a lock, fails startup on error, and is documented.
5. Confirm a public TLS URL, then run the live smoke script. Warm a free instance immediately before recording and check that the deployment and DB will stay available through the review period.

Example local `.env.example` values for the implementation repository.

```dotenv
PORT=3000
DATABASE_URL=postgresql://orders:orders_local_only@localhost:5432/orders
ORDER_WRITE_API_KEY=replace-with-a-local-dev-key
NODE_ENV=development
```

## Release and production readiness

The assignment deployment demonstrates the API, its database, and reproducible live behavior. Treat the following as production release checks for a real client.

| Area | What to establish | Verification |
| --- | --- | --- |
| Access and data | Authenticated reads with tenant scoping, per-client write credentials, rotation, minimal PII, structured redaction, least-privilege DB roles | Test cross-tenant access, rotate a test key, inspect representative logs |
| Availability | Always-on service, managed PostgreSQL, finite network timeouts, bounded DB pool, graceful shutdown and readiness checks | Restart a replica, simulate DB unavailability, verify drain and recovery |
| Delivery | CI tests and container build, controlled migrations, smoke tests, deployment rollback, staged changes for incompatible schemas | Roll back an app revision in staging and verify schema compatibility |
| Recovery | Encrypted backups, retention, documented restore steps, recovery time and data loss objectives agreed with the client | Restore a backup into an isolated environment and time recovery |
| Runtime limits | Shared write limiter for multiple app instances, known proxy boundary, request caps, PostgreSQL capacity limits | Test across replicas and confirm spoofed forwarding headers have no effect |
| Observability | Structured logs, request IDs, latency and error dashboards, uptime check, on-call ownership | Trigger a staging alert and confirm the responsible owner receives it |
| Shopify | Warm receiver, durable inbox, worker with bounded retries, dead-letter handling, reconciliation | Simulate a downstream outage, verify event recovery and duplicate-effect prevention |
| Commerce rules | Server-owned catalog pricing, actual payment/refund policy, auditing, and an explicit order status policy | Run representative payment and cancellation cases with the client |

## First response to common failures

| Symptom | First checks |
| --- | --- |
| Public endpoint times out | Check service state, cold start, deployed port, health path, and startup logs |
| Ready returns 503 | Check connection timeouts, database status, URL, credentials, network rules, and recent migrations |
| Unexpected 401 | Check secret configuration of the deployed revision and the request header |
| Unexpected 429 | Check window, limiter key, proxy attribution, and whether the runner shares a client IP |
| 5xx increased after release | Correlate request IDs with deployment logs, compare health and errors, roll back if schema compatibility allows |
