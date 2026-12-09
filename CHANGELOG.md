# Changelog

All notable changes to this project will be documented in this file.

## 0.1.0 — Initial public-preparation baseline

- Prepared the application for source control and GitHub publication.
- Added Apache License 2.0, project documentation, security policy, and contribution guidance.
- Added environment examples, PostgreSQL Compose setup, and Drizzle Kit commands.
- Added a production fail-closed HTTP Basic access gate and common security headers.
- Added GitHub Actions CI and Dependabot configuration.
- Documented known limitations and pre-release verification requirements.

## 0.1.1 — 2026-12-09

- Package version aligned with this release entry.

- Fixed Groq key-pool eligibility and priority-aware least-recently-used rotation.
- Added AES-256-GCM encryption for database-stored Groq credentials and required `NEXUS_ENCRYPTION_KEY` for credential storage in all environments and application access in production.
- Stopped silently replacing failed live Groq calls with simulated answers.
- Kept the sample Basic Auth password usable only for local development; production rejects sample/weak passwords.
- Updated the built-in model catalogue and model-specific Groq `reasoning_effort` mapping; added unit tests.
