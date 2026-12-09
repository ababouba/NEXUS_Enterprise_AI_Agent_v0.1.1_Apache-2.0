# Pre-release checklist

This checklist is intentionally conservative. Do not mark a release as production-ready until each applicable item has evidence.

## Repository hygiene

- [ ] Confirm the project contributors have the legal right to publish all source files under Apache-2.0.
- [ ] Generate and commit `package-lock.json` (`npm install`) so CI and deployments can use reproducible `npm ci` installs.
- [ ] Review the third-party dependency licenses and current advisories (`npm audit`, plus a license inventory).
- [ ] Review the legacy patch scripts in `scripts/`; remove them if they are not part of the project's intended maintenance workflow.
- [ ] Confirm GitHub repository visibility, description, topics, branch protection, private vulnerability reporting, and Dependabot settings.

## Build and functional verification

- [ ] Run `npm run typecheck`.
- [ ] Run `npm run lint`.
- [ ] Run `npm run build` with a valid build-time environment.
- [ ] Run against a clean PostgreSQL database using reviewed migrations.
- [ ] Check the `/api/health` endpoint and the dashboard.
- [ ] Verify simulation mode without a provider key.
- [ ] Verify a live Groq request with a low-cost supported model.
- [ ] Test streaming, run cancellation, human approval, resume, and checkpoint branching.
- [ ] Test memory write, recall, consolidation, retention, and audit-chain verification.
- [ ] Exercise the attack-test route and inspect both false positives and false negatives.

## Security and operations

- [ ] Set strong `APP_AUTH_USER` and `APP_AUTH_PASSWORD` values in the production secret manager.
- [ ] Put the application behind HTTPS and a trusted reverse proxy.
- [ ] Add upstream rate limiting and request-size/time limits.
- [ ] Verify CSRF/origin protections for all state-changing routes; HTTP Basic authentication alone does not provide CSRF protection.
- [ ] Review and define a Content Security Policy appropriate to the application.
- [ ] Restrict PostgreSQL to the application network; use least-privilege credentials and encrypted backups.
- [ ] Decide whether to add application-level encryption for provider keys stored in PostgreSQL.
- [ ] Add real identity/authorization and tenant isolation before allowing multiple users.
- [ ] Review SQL paths, external fetch allow-lists, prompt-injection handling, and every tool with side effects.
- [ ] Define retention, backup restoration, incident response, and credential rotation procedures.
- [ ] Run an independent security review / penetration test before handling sensitive or customer data.

## Release artifacts

- [ ] Update version and release notes.
- [ ] Tag the tested commit.
- [ ] Verify the source archive includes `LICENSE` and `NOTICE`.
- [ ] Publish the known limitations and supported deployment topology.
