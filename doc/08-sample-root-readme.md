# Order Management API

A REST API for creating, reading, updating, and cancelling orders. The API persists orders in PostgreSQL. The project includes a design for receiving Shopify webhooks and processing them reliably.

- Live API · [add deployed URL]
- Live request and response examples · [add Postman or published OpenAPI link]
- Shopify design · `doc/04-shopify-webhook-system-design.md`
- Walkthrough · [add recording link]

## Run locally

Prerequisites are Node.js [actual LTS version], npm, and Docker with Compose.

```bash
npm ci
docker compose up -d db
cp .env.example .env
npm run db:migrate
npm run dev
```

The default port is `3000`. The example configuration defines the environment variables. Set a local write key. Send it in `X-API-Key` on create, patch, and cancel. [Explain the private handoff for the deployed demo key.] Use synthetic data.

```bash
curl -fsS http://localhost:3000/health/ready
npm run test:unit
npm run test:integration
```

[Document test database setup and any extra configuration required for a clean checkout.]

## API

| Action | Endpoint |
| --- | --- |
| Create | `POST /v1/orders` |
| Read | `GET /v1/orders/{orderId}` |
| Update | `PATCH /v1/orders/{orderId}` |
| Cancel | `POST /v1/orders/{orderId}/cancel` |

[Add a request example with placeholders and link the actual OpenAPI or Postman file. Document any implemented bonus and link its proof.]

## Design decisions and trade-offs

PostgreSQL stores order headers and line items and applies writes in transactions. The service computes totals in integer minor units and locks the order row before a state change. Pending orders can be edited. A paid order may be shipped or cancelled under the demo policy. A repeated cancellation returns the saved cancelled order.

The demo uses one currency, synthetic product and customer identifiers, and API-key authentication for writes. Customer-scoped read authorization and verified catalog prices are production requirements for real client data. [Describe the trade-offs you actually made and how you would address them.]

## Deployment

[Describe the actual host, runtime settings, migration command, and health check. Link the deployed base URL. Document cold starts if they apply.]
