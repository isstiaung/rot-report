# Signing published site definitions

- **Key:** Ed25519. The private key stays on the user's machine (`~/.config/rotreport/definitions-signing.key`, PKCS#8 PEM, created by `npm run keys:create`). The public key (raw 32 bytes, base64) is compiled into the collector at build time from `sites/definitions-public-key.txt` and is also served by nothing else.
- **What is signed:** the manifest's `sites` array, serialized as canonical JSON: keys sorted lexicographically at every level, no whitespace, UTF-8. `signature` = base64(Ed25519.sign(privateKey, bytes)).
- **Each site file** is covered through its `sha256` (hex of the exact bytes served) inside the signed manifest.
- **Verification on the device** (extension service worker via WebCrypto `Ed25519`; Quiet Feed native via its platform crypto):
  1. Verify the manifest signature with the bundled public key. Fail → keep last-good.
  2. For each site whose `version` is newer (date part, then `-n` numerically) than what the device has and whose `min_core` ≤ the collector version: fetch the file, check SHA-256, validate against `site-definition.schema.json`.
  3. **Privacy floor:** the new definition's `private_surfaces` must include every entry of the bundled definition's `private_surfaces` (it may add, never remove). Fail → reject that site.
  4. Store as last-good. Fallback order: newest valid remote → last-good → bundled.
- **Publishing:** `npm run definitions:publish` builds the manifest from `sites/*/site.json`, signs it, and writes manifest + files into the server's D1 table `definition(name, body, sha256, updated_at)` (rows `<id>.json` and `manifest.json`) with `wrangler d1 execute --remote` (the user's own wrangler login; no HTTP write endpoint exists).
