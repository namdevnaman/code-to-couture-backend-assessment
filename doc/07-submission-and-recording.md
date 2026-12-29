# Submission and recording

## Review the package

- [ ] GitHub repo is visible to reviewers and contains the source, migrations, tests, setup README, and system design.
- [ ] Running the README instructions from a clean checkout starts the API.
- [ ] Public HTTPS base URL responds from outside your development machine.
- [ ] OpenAPI/Swagger or exported Postman collection uses the live base URL and includes actual examples for create, read, update, and cancel.
- [ ] The root README explains how to obtain the demo write key via private handoff. Reviewers have an agreed way to get it. Secrets are absent from Git history, examples, and recording.
- [ ] Actual architecture image renders inside the system design write-up on GitHub.
- [ ] Optional bonuses are marked in the README. If rate limiting is enabled, add the live 429 terminal output or screenshot.
- [ ] Recording is 8–12 minutes. Test the sharing settings as the intended viewer.
- [ ] Subject contains `BE-CTC-2026`. Send to both `ashutosh@codetocouture.com` and `hr@codetocouture.com` as directed by the brief.

## A ten-minute recording outline

| Time | Show on screen |
| --- | --- |
| 0:00–0:45 | Introduce the app. Show the deployment URL and a live readiness response. |
| 0:45–3:45 | Send create, read, patch, and cancel to the live URL. Follow the same order ID. Show a rejected write with no key and an invalid request or transition. |
| 3:45–5:30 | Walk through a route schema, service transition, database transaction, and test. |
| 5:30–8:15 | Trace a Shopify delivery using the diagram. Explain commit-before-ack, duplicate delivery, and a temporary downstream outage. |
| 8:15–9:15 | If implemented, show an idempotent replay or the captured rate-limit proof. Otherwise, explain a deliberate stack or data-model trade-off. |
| 9:15–10:00 | Show how to run locally and where to find the API examples and design write-up. |

Use an environment variable or secret Postman value for the demo key and keep headers containing it off-screen. Open the design document and live examples before starting. If showing rate limiting live, do it after the main demo.

## Email draft

```text
To: ashutosh@codetocouture.com, hr@codetocouture.com
Subject: BE-CTC-2026 | Backend Developer Assignment | [Your Name]

Hi Code To Couture team,

I’m sharing my Backend Developer technical assignment.

GitHub repository: [repo URL]
Live API base URL: [HTTPS URL]
Live API examples: [Postman collection or Swagger URL]
Shopify webhook design and diagram: [GitHub document URL]
Recorded walkthrough: [8–12 minute recording URL]

[If applicable] The README documents the optional features, and the
live rate-limit output is available here: [evidence URL].

[Add how reviewers can obtain the isolated demo write key privately.]

Thank you for reviewing my assignment.

[Your Name]
```
