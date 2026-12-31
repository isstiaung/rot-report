# Signing published site definitions

- **Keys:** Ed25519, two of them. The **current** key signs; the **next** (standby) key exists only so that losing the current one never forces a reinstall. Private halves stay on the user's machine as PKCS#8 PEM, mode 0600, in a 0700 folder: `~/.config/rotreport/definitions-signing.key` and `definitions-signing-next.key` (`npm run keys:create`, `npm run keys:create -- --next`; `ROTREPORT_SIGNING_KEY` / `ROTREPORT_SIGNING_KEY_NEXT` override the paths). Both public halves (raw 32 bytes, base64) are compiled into every build from `sites/definitions-public-key.txt` and `sites/definitions-public-key-next.txt` (core exports `DEFINITIONS_PUBLIC_KEYS`), and are served by nothing else. A manifest is valid if **either** key verifies it.
- **What is signed:** the manifest's `sites` array, serialized as canonical JSON: keys sorted lexicographically at every level, no whitespace, UTF-8. `signature` = base64(Ed25519.sign(privateKey, bytes)).
- **Each site file** is covered through its `sha256` (hex of the exact bytes served) inside the signed manifest.
- **Verification on the device** (extension service worker via WebCrypto `Ed25519`; Quiet Feed native via its platform crypto):
  1. Verify the manifest signature with the bundled public key. Fail → keep last-good.
  2. For each site whose `version` is newer (date part, then `-n` numerically) than what the device has and whose `min_core` ≤ the collector version: fetch the file, check SHA-256, validate against `site-definition.schema.json`.
  3. **Privacy floor**, checked against every definition bundled with the build, by host as well as by id (core `privacyFloorViolation`). Fail → reject that site.
     - A definition with the id of a bundled one must include every entry of the bundled `private_surfaces` (it may add, never remove), each compared as canonical JSON, and must still cover every host the bundled one covers (it may add hosts, never drop one).
     - A definition with any other id must not cover a host of a bundled definition: not the same host, nor one under it or above it (`m.x.com` and `com` both overlap `x.com`). Under a new id it would have no floor of its own and could be the one used for that host.
  4. Store as last-good. Fallback order: newest valid remote → last-good → bundled. A stored definition is checked against the floor again by every build that loads it (a newer build may bundle more), and one that fails is left out. The collector applies the same rule to any update it is handed after it started, against the definitions it started with.
- **Publishing:** `npm run definitions:publish` builds the manifest from `sites/*/site.json`, signs it, and writes manifest + files into the server's D1 table `definition(name, body, sha256, updated_at)` (rows `<id>.json` and `manifest.json`) with `wrangler d1 execute --remote` (the user's own wrangler login; no HTTP write endpoint exists).

## What the privacy floor guarantees

Whoever holds a signing key, these hold for every site bundled with a build:

- Each bundled `private_surfaces` entry is still in force, word for word, on every host the bundled definition lists. No signed definition can remove the entry, drop the host, or put another definition in charge of the host.
- Exclusions, the text policy and the size caps cannot be changed: they live outside definitions.

These are **not** guaranteed, and rest on trusting the signer:

- **What is read on pages that are recorded.** A signed definition can keep more of an address (`keep_params`), take other elements as posts, read other text from them, and change page types and surfaces.
- **An entry that depends on the rest of the definition.** An entry with a `layout` only applies in that layout, and an update can redefine `layouts`. No bundled entry uses `layout` today.
- **Private pages the bundled definition never listed.** The floor keeps entries, it does not know what is private. A site that moves its messages to a new address is unprotected until a definition lists it.
- **Sites with no bundled definition.** A signed definition can add a site. It has no floor: a later signed version can drop its `private_surfaces`. Its pages were already recorded as ordinary pages before it was added.

## Key custody and rotation

- **Never in the repo.** `.gitignore` blocks `*.key`, `*.pem` and `*.p8` as a backstop. Scripts read the key file themselves; it never goes on a command line or through chat.
- **Backup:** both private keys plus a `RESTORE.txt` (restore commands and the expected public keys) are kept by whoever signs, somewhere private that keeps old versions: a password manager, or a storage bucket with public access blocked, versioning on, encryption at rest, and a policy that refuses any request without TLS. Check a restore once after the first upload: download to a private temp folder, compare byte for byte, derive the public keys and match them, and confirm a request without credentials is refused.
- **Signing fails loudly:** `definitions:build` / `definitions:publish` stop if the key file is missing. They warn if it matches neither bundled public key.
- **Rotation (current key lost or leaked):**
  1. Sign with the next key: `ROTREPORT_SIGNING_KEY=~/.config/rotreport/definitions-signing-next.key npm run definitions:publish -- --execute`. Devices accept it immediately.
  2. Make it the current key: move its public half into `definitions-public-key.txt`, then create a fresh next key (`keys:create -- --next`, back it up).
  3. Ship new builds (extension and Quiet Feed), so that the retired key drops out as devices update. Quiet Feed vendors the key files and the collector with checksums: run its `node scripts/update-rot-report.js <info-diet path>` and release the app (the same applies to every collector release).

  A leaked key can still sign until every device has a build without it. That is acceptable for site definitions because of the privacy floor (step 3, and the section above on what it does and does not guarantee): a signed definition cannot open up a page a bundled definition keeps private. It can still add a site, or keep more of an address or read other text on a site it covers, so switch keys promptly when one leaks.
