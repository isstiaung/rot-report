# Signing published site definitions

- **Keys:** Ed25519, two of them. The **current** key signs; the **next** (standby) key exists only so that losing the current one never forces a reinstall. Private halves stay on the user's machine as PKCS#8 PEM, mode 0600, in a 0700 folder: `~/.config/rotreport/definitions-signing.key` and `definitions-signing-next.key` (`npm run keys:create`, `npm run keys:create -- --next`; `ROTREPORT_SIGNING_KEY` / `ROTREPORT_SIGNING_KEY_NEXT` override the paths). Both public halves (raw 32 bytes, base64) are compiled into every build from `sites/definitions-public-key.txt` and `sites/definitions-public-key-next.txt` (core exports `DEFINITIONS_PUBLIC_KEYS`), and are served by nothing else. A manifest is valid if **either** key verifies it.
- **What is signed:** the manifest's `sites` array, serialized as canonical JSON: keys sorted lexicographically at every level, no whitespace, UTF-8. `signature` = base64(Ed25519.sign(privateKey, bytes)).
- **Each site file** is covered through its `sha256` (hex of the exact bytes served) inside the signed manifest.
- **Verification on the device** (extension service worker via WebCrypto `Ed25519`; Quiet Feed native via its platform crypto):
  1. Verify the manifest signature with the bundled public key. Fail → keep last-good.
  2. For each site whose `version` is newer (date part, then `-n` numerically) than what the device has and whose `min_core` ≤ the collector version: fetch the file, check SHA-256, validate against `site-definition.schema.json`.
  3. **Privacy floor:** the new definition's `private_surfaces` must include every entry of the bundled definition's `private_surfaces` (it may add, never remove). Fail → reject that site.
  4. Store as last-good. Fallback order: newest valid remote → last-good → bundled.
- **Publishing:** `npm run definitions:publish` builds the manifest from `sites/*/site.json`, signs it, and writes manifest + files into the server's D1 table `definition(name, body, sha256, updated_at)` (rows `<id>.json` and `manifest.json`) with `wrangler d1 execute --remote` (the user's own wrangler login; no HTTP write endpoint exists).

## Key custody and rotation

- **Never in the repo.** `.gitignore` blocks `*.key`, `*.pem` and `*.p8` as a backstop. Scripts read the key file themselves; it never goes on a command line or through chat.
- **Backup:** both private keys plus a `RESTORE.txt` (restore commands and the expected public keys) are kept in a private S3 bucket. The bucket has:
  - all four Block Public Access settings on;
  - versioning on (no expiry), so a deleted or overwritten file can be recovered;
  - SSE-S3 encryption with a bucket key;
  - a policy that denies any request without TLS;
  - bucket-owner-enforced ownership.

  This is the same setup the user's other projects use. A restore is checked once after upload: download to a private temp folder, compare byte for byte, derive the public keys and match them, confirm an anonymous request gets 403.
- **Signing fails loudly:** `definitions:build` / `definitions:publish` stop if the key file is missing. They warn if it matches neither bundled public key.
- **Rotation (current key lost or leaked):**
  1. Sign with the next key: `ROTREPORT_SIGNING_KEY=~/.config/rotreport/definitions-signing-next.key npm run definitions:publish -- --execute`. Devices accept it immediately.
  2. Make it the current key: move its public half into `definitions-public-key.txt`, then create a fresh next key (`keys:create -- --next`, back it up).
  3. Ship new builds (extension and Quiet Feed), so that the retired key drops out as devices update. Quiet Feed vendors the key files and the collector with checksums: run its `node scripts/update-rot-report.js <info-diet path>` and release the app (the same applies to every collector release).

  A leaked key can still sign until every device has a build without it. That is acceptable for site definitions: the privacy floor (spec/signing.md step 3) means a definition can never widen what is captured beyond the bundled one.
