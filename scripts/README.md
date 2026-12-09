# Maintenance scripts

- `generate-encryption-key.mjs` prints a cryptographically random 32-byte `NEXUS_ENCRYPTION_KEY`. Copy it to a secret manager or local `.env`; this script never writes secrets to disk.

The one-off source patch scripts from the development process are intentionally not shipped in the public repository.
