# Security Policy

## Supported Versions

Only the `main` branch is actively maintained for security fixes and updates. Historical commits, older branches, and unreleased snapshots are not supported.

| Version / Branch | Supported |
| --- | --- |
| `main` | Yes |
| Older branches / tags | No |

## Reporting a Vulnerability

Please report suspected security vulnerabilities privately rather than opening a public GitHub issue, pull request, or discussion.

- **Preferred channel:** Use GitHub **Private Vulnerability Reporting** in this repository's **Security** tab (`Security` → `Advisories` → `Report a vulnerability`) when enabled.
- **Do not post publicly:** Never publish suspected vulnerabilities, exploit details, or exposed credentials in public issues or pull requests.

When submitting a report, please include:

- The affected commit SHA, branch, or deployment URL
- Clear step-by-step reproduction instructions or a minimal proof of concept
- Expected vs. actual behavior and potential security impact
- Relevant logs, rule evaluations, or configuration evidence (redacting any sensitive personal data or credentials)

Reports are reviewed by the maintainer on a best-effort basis; no fixed response or remediation SLA is guaranteed.

## Scope

Security reports may cover, but are not limited to:

- **Authentication and authorization:** Firebase Anonymous Auth, email/password upgrade flows, or Cloud Function caller verification
- **Firestore Security Rules:** Unauthorized reads, writes, deletes, or rule bypasses in `firestore.rules`
- **Cross-user data access:** Isolation between user namespaces (`users/{uid}/...`) and paired-device membership (`users/{uid}/members/...`, `pairings/{code}`)
- **Synchronization and account isolation:** IndexedDB `SyncOutbox`, `syncReceipts`, or per-account `localStorage` isolation
- **Secret exposure:** Server-side API keys (such as `LLM_API_KEY` for Cloud Functions), service-account credentials, or unintended non-public tokens
- **Input handling and command execution:** XSS, CSP bypasses, or unsafe DOM/NLU/Cloud Function input handling
- **PWA and browser security:** Service Worker caching of sensitive data, `Content-Security-Policy` headers, or origin/mode checks
- **Dependency vulnerabilities:** Issues in root dev/test dependencies or `functions/` runtime dependencies

> **Note on Firebase Web API keys:** Per [Firebase documentation](https://firebase.google.com/support/faq/), Firebase Web API keys embedded in client configuration (`public/js/firebase-bootstrap.js`) are public identifiers for the Firebase project and are not secrets by themselves. Access control is enforced through Firebase Authentication, Firestore Security Rules, and API key restrictions—not by hiding the client Web API key. However, any unrestricted key, server-side secret, or non-Firebase API key (such as a Gemini Developer API key) exposed in client code or Git history should be reported immediately.

## Responsible Disclosure

Please allow the maintainer a reasonable opportunity to investigate, validate, and remediate a reported issue before disclosing it publicly.
