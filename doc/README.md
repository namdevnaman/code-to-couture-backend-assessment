# Code To Couture backend assignment guide

Use this folder to build and submit the order API and the Shopify webhook design within 5–7 days of receiving the brief. Start with the assessment review, then put this `doc/` folder inside your implementation repository. Adapt the sample contracts and starter copy to match your actual implementation.

| Document | What you can do with it |
| --- | --- |
| [01 · Assessment review](01-assessment-review.md) | Map the original requirements to submission evidence and resolve ambiguities |
| [02 · Repository and build plan](02-repository-and-build-plan.md) | Set up your repository and work through the implementation in order |
| [03 · Order API and data design](03-order-api-and-data-design.md) | Implement the routes, validation, database transactions, and optional bonuses |
| [04 · Shopify webhook system design](04-shopify-webhook-system-design.md) | Adapt the system design write-up and its embedded architecture diagram |
| [05 · Testing and live verification](05-testing-and-live-verification.md) | Build a test suite and collect actual live request and response evidence |
| [06 · Deploy and operate](06-deploy-and-operate.md) | Deploy on Render and assess what a client production launch would require |
| [07 · Submission and recording](07-submission-and-recording.md) | Assemble deliverables, rehearse the demo, and prepare the email |
| [08 · Sample root README](08-sample-root-readme.md) | Copy and complete the starting template for your repo |
| [09 · References](09-references.md) | Verify platform and implementation details in official documentation |
| [OpenAPI sample](samples/openapi.json) | Start your API documentation with typed requests, responses, and error examples |
| [Live smoke script](samples/smoke-live.sh) | Verify the happy path, authentication, and selected error paths against a running API |
| [Rate-limit script](samples/rate-limit-live.sh) | Capture a small, bounded rate-limit demo from your own deployment if implemented |
| [Architecture image](diagrams/shopify-webhook-flow.png) | Embed the diagram in GitHub or show it during your recording |

**Suggested stack** · Node.js LTS, TypeScript, Fastify, PostgreSQL, Docker Compose for local PostgreSQL, GitHub Actions, and Render. The assignment lets you choose your stack. Keep the same behavior if you switch tools.

The documents, API examples, and scripts are starting material. The live URL, responses, deployment results, and recording come from your implementation.
