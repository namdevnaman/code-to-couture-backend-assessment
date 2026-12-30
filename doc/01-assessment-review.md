# Assessment review

The pasted brief combines a job description with the technical assignment. The deliverable is a deployed order management API plus a Shopify webhook architecture write-up. Shopify, payment, and AI integrations mentioned in the role description are separate from the coding exercise.

## Requirements and evidence

| Scope | What the brief asks for | Evidence to submit |
| --- | --- | --- |
| Required | Create, read, update, and cancel orders | Four working endpoints in the repository and on the live deployment |
| Required | Customer, line items with product/quantity/price, status, timestamps | API schema, tests, and deployed JSON examples |
| Required | API key or JWT for writes, validation, sensible errors | API-key tests, live validation examples, and request schemas |
| Required | Unit tests for core logic | Status transitions, totals, and any bonus behavior you implement |
| Required | README with setup, design choices, and time-pressure trade-offs | Root `README.md` that matches a clean checkout |
| Required | Shopify webhook design covering intake, retries, duplicates, and monitoring | Write-up with an actual embedded diagram image |
| Required | Live deployment with a public base URL | HTTPS URL checked from a clean client before submission |
| Required | Postman export or OpenAPI/Swagger demonstrating actual live requests and responses | Documented deployed server URL and saved examples captured from every order endpoint |
| Required | 8–12 minute screen recording | Shareable link with a live API demo, source walkthrough, and diagram explanation |
| Required | Subject contains `BE-CTC-2026` | Exact code in the submission email subject |
| Bonus | Idempotent order creation | Same key and request returns the original order, including under concurrent requests |
| Bonus | Write rate limiting | Document behavior and include live evidence of a `429` |

The proof-of-work section makes the rate-limit screenshot/output conditional. The final checklist lists it without that qualifier. If time permits, implement rate limiting and submit terminal output to cover both readings. If you skip it, state that in the README and prioritize all mandatory proof.

## Proposed implementation boundaries

- Use a single currency, synthetic customers and products, and accurate integer minor-unit amounts. Record this as a project assumption.
- Require an API key on writes by default. The separate public sandbox accepts synthetic orders without credentials and supports reads by order ID.
- Use PostgreSQL for persistence so the order API survives process restarts and supports transactional updates.
- Treat the Shopify pipeline as a design deliverable. An actual Shopify installation or webhook worker is optional.
- The brief gives examples of statuses but leaves transition rules open. Document your chosen rules and show a conflict case in the demo.
