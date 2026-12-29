# Repository and build plan

Copy this bundle into the implementation repository as `doc/`. Keep the project name and package scripts consistent across the root README, CI, and deployment settings.

```text
order-management-api/
├── README.md
├── .env.example
├── .gitignore
├── .github/workflows/ci.yml
├── package.json
├── package-lock.json
├── tsconfig.json
├── Dockerfile
├── compose.yaml
├── migrations/
│   ├── 001_create_orders.sql
│   └── 002_create_idempotency_keys.sql   # if implemented
├── src/
│   ├── app.ts                           # builds Fastify, dependency injection
│   ├── server.ts                        # config, connection, listen, shutdown
│   ├── config.ts
│   ├── db/pool.ts
│   ├── http/
│   │   ├── api-key.ts
│   │   └── errors.ts
│   └── orders/
│       ├── order.routes.ts
│       ├── order.schemas.ts
│       ├── order.service.ts
│       ├── order.repository.ts
│       └── order.rules.ts
├── test/
│   ├── unit/order.rules.test.ts
│   └── integration/orders.test.ts
└── doc/
    ├── 04-shopify-webhook-system-design.md
    ├── diagrams/
    ├── samples/
    └── evidence/                       # actual sanitized live responses
```

- **Route layer** parses and validates requests, calls the service, and serializes responses. Centralize error mapping.
- **Service layer** enforces transitions, computes totals, and owns the business transaction boundary.
- **Repository layer** uses parameterized SQL and passes the same transaction client through related operations.
- **App factory** accepts configuration and DB dependencies for tests. The server entry point starts listening and handles shutdown.

## Build sequence

| Day | Work | Exit check |
| --- | --- | --- |
| 1 | Initialize TypeScript, Fastify, configuration validation, PostgreSQL, migrations, and CI. Set up the deployment early. | A clean checkout builds and can call the health endpoints. |
| 2 | Add order and line-item tables, create/read routes, validation, money handling, and write authentication. | Create and read persist the same validated order. |
| 3 | Add patch/cancel, enforce status transitions, and test domain rules and transaction rollback. | A terminal status cannot transition and an update cannot partially replace lines. |
| 4 | Deploy the mandatory API, update the published contract, and capture deployed responses. | All four endpoints work on the public HTTPS URL. |
| 5 | Finalize the Shopify design, verify the embedded diagram on GitHub, check fresh setup, and rehearse the recording. | A reviewer can use the repo and live API with the documented instructions. |
| 6–7, if available | Add bonuses with tests and live evidence. Re-run the full proof, record, and submit. | All links work and evidence reflects the final deployment. |

If your window is five days, record and submit on day five. Fit any bonus work in after the base functionality and initial deployment. Revisit the live URL after making bonus changes.

## Expected commands

Wire these scripts into `package.json`, then use the same commands in the README and CI.

```bash
npm ci
docker compose up -d db
cp .env.example .env
npm run db:migrate
npm run dev
npm run typecheck
npm run test:unit
npm run test:integration
npm run build
npm start
```

Configure the app and migration script to load local `.env` values. Use validated platform environment variables when deployed. Commit the lockfile. At startup fail clearly if required configuration is absent. Use a separate test database when running integration tests.
