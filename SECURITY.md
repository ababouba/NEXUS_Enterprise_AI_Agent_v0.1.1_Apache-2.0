# Security Policy

## Supported versions

Until the first tagged release, security fixes are applied to the default development branch. There is no formal support window yet.

## Reporting a vulnerability

Do not publish credentials, exploit details, or sensitive logs in a public issue. Use GitHub's **Report a vulnerability** / private vulnerability reporting feature after it is enabled for this repository. Include the affected version or commit, impact, reproducible steps, and any suggested mitigation. A security advisory should be coordinated before public disclosure.

## Deployment requirements

1. Set `APP_AUTH_USER`, `APP_AUTH_PASSWORD` (at least 20 characters and not the sample value), and a valid 32-byte `NEXUS_ENCRYPTION_KEY`. Production requests fail closed with HTTP 503 when a required value is missing or invalid.
2. Terminate HTTPS at a trusted reverse proxy. Do not send HTTP Basic credentials over plain HTTP. Basic authentication is not a CSRF defense; verify origin/CSRF protections for every state-changing route before internet exposure.
3. Restrict network access to the application and PostgreSQL. Do not expose the database port publicly.
4. Provider API keys are stored only as AES-256-GCM ciphertext; saving or migrating database credentials requires `NEXUS_ENCRYPTION_KEY` in every environment. Production access is blocked without it. Keep the key outside the repository and database, back it up securely, restrict database access, encrypt backups, and rotate credentials after suspected exposure.
5. Add a trusted upstream rate limit / WAF. The in-process request helper is not a reliable enforcement boundary.
6. Do not use the app as a multi-tenant service without adding real user identity, authorization, and tenant-scoped data access.
7. Review the absence or presence of a dedicated Content Security Policy and other browser-side protections; do not treat generic response headers as a complete browser security policy.
8. Keep agent tools least-privileged. Require human review for side effects and test the exact tools enabled in your deployment.

## Security feature limitations

The scanner and policy modules use application-level patterns and heuristics. They are not a substitute for security review, independent penetration testing, provider-side controls, or formal verification. Hash-linked audit events provide tamper evidence but are not immutable when an attacker can modify the database.
