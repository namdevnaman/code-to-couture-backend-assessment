# Submission and recording

## Review the package

- [ ] GitHub repo is visible to reviewers and contains the source, migrations, tests, setup README, and system design.
- [ ] Running the README instructions from a clean checkout starts the API.
- [ ] Public HTTPS base URL responds from outside your development machine.
- [ ] OpenAPI/Swagger or exported Postman collection uses the live base URL and includes actual examples for create, read, update, and cancel.
- [ ] The public sandbox runs every request without credentials. Default API-key mode is covered by tests.
- [ ] Actual architecture image renders inside the system design write-up on GitHub.
- [ ] Optional bonuses are marked in the README. If rate limiting is enabled, add the live 429 terminal output or screenshot.
- [ ] Recording is 8–12 minutes. Test the sharing settings as the intended viewer.
- [ ] Subject contains `BE-CTC-2026`. Send to both `ashutosh@codetocouture.com` and `hr@codetocouture.com` as directed by the brief.

## A ten-minute recording outline

| Time | Show on screen |
| --- | --- |
| 0:00–0:45 | Introduce the app. Show the deployment URL and a live readiness response. |
| 0:45–3:45 | Send create, read, patch, and cancel to the live URL. Follow the same order ID. Show a validation error or an invalid status transition. |
| 3:45–5:30 | Walk through a route schema, service transition, database transaction, and test. |
| 5:30–8:15 | Trace a Shopify delivery using the diagram. Explain commit-before-ack, duplicate delivery, and a temporary downstream outage. |
| 8:15–9:15 | If implemented, show an idempotent replay or the captured rate-limit proof. Otherwise, explain a deliberate stack or data-model trade-off. |
| 9:15–10:00 | Show how to run locally and where to find the API examples and design write-up. |

Open the design document and live examples before starting. If showing rate limiting live, do it after the main demo.

## Email draft

```text
To: ashutosh@codetocouture.com, hr@codetocouture.com
Subject: BE-CTC-2026 | Backend Developer Assignment | [Your Name]

Hi Code To Couture team,

I’m sharing my Backend Developer technical assignment.

GitHub repository: https://github.com/namdevnaman/code-to-couture-backend-assessment
Live API base URL: https://code-to-couture-backend-assessment.onrender.com/
Live API examples: https://code-to-couture-backend-assessment.onrender.com/docs/
Shopify webhook design and diagram: https://github.com/namdevnaman/code-to-couture-backend-assessment/blob/main/doc/04-shopify-webhook-system-design.md
Recorded walkthrough: [8–12 minute recording URL]

Live rate-limit evidence: https://github.com/namdevnaman/code-to-couture-backend-assessment/blob/main/doc/evidence/rate-limit.txt.

The hosted sandbox is open for synthetic orders without a login or API key.

Thank you for reviewing my assignment.

[Your Name]
```
