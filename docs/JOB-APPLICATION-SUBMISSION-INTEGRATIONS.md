# FutureChange job application submission integrations

## Why automatic submission is not enabled yet

Finding a public job posting is not the same as having permission or credentials to submit an application to its employer's ATS.

### Greenhouse

Greenhouse's Job Board API supports multipart application submission through its Job Board API. The submit endpoint requires an employer-issued API key using HTTP Basic Auth. Greenhouse explicitly instructs integrators to proxy requests through their own servers so the secret API key is not exposed in browser code. The application form is job-specific and its required fields must be validated before submission. See:
- https://docs.greenhouse.io/job-board.html
- https://support.greenhouse.io/hc/en-us/articles/10568627186203-Greenhouse-API-overview

### Lever

Lever's Postings API supports application creation at `POST /v0/postings/:site/:posting/apply` using an employer API key. Application questions must be retrieved and answered in the format required for that posting. Lever warns that application-create requests are rate-limited and recommends using its hosted application form when a custom form cannot safely handle rate limits. See:
- https://hire.lever.co/developer/documentation
- https://github.com/lever/postings-api

## FutureChange integration rules

1. Public job discovery may use approved public feeds, but public listing access does not grant submission credentials.
2. Automatic submissions may run only for employers that have explicitly connected and authorized their ATS integration with FutureChange.
3. Employer API keys must be encrypted server-side with a deployment-managed encryption key. They must never be sent to the browser, included in logs, or committed to Git.
4. Applicant advance permission must be active and match the saved job filters, employer exclusions, daily/weekly limits and approved profile version.
5. The worker must retrieve the current posting-specific application questions and validate every required field before submitting.
6. The worker may use only truthful facts from the applicant's profile and explicitly saved answers. It must not invent qualifications, work history, legal declarations or demographic answers.
7. If a required answer is missing, an attachment is unsupported, a CAPTCHA/security challenge appears, or the provider rejects the submission, stop safely and report the reason. Never bypass CAPTCHA, MFA, anti-bot checks or provider security controls.
8. For employers without an active ATS integration, FutureChange may show the official external application link and let the applicant track their own submission. It must not claim that FutureChange submitted the application.

## Current implementation state

- Greenhouse and Lever public job discovery connectors are implemented.
- Applicant job matching and manual application tracking are implemented.
- The automatic submission worker and employer ATS credential vault are not implemented.
- `submissionEnabled` remains false. The UI does not ask applicants to grant advance submission permission until the connected-employer workflow is ready.

This boundary is intentional: it prevents the product from falsely claiming that an application was submitted when it only found or opened a job posting.
