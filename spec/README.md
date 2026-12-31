# Rot Report spec (codename info-diet)

The contracts every part of the system builds against. If code and this folder disagree, this folder wins until it is changed on purpose.

| File | What it defines | Used by |
|---|---|---|
| [`records.md`](records.md) | Capture records (`visit`, `focus_span`, `item`) and their merge rules | core, extension, Quiet Feed native, server |
| [`api.md`](api.md) | Device-facing HTTP API: pairing, ingest, settings, definitions | extension, Quiet Feed native, server |
| [`site-definition.md`](site-definition.md) + [`site-definition.schema.json`](site-definition.schema.json) | The `site.json` format for adapters | core adapter runtime, `sites/*`, server (publishing) |
| [`kinds.md`](kinds.md) | Item kind vocabulary, shared with Quiet Feed | adapters, server panels, Quiet Feed |
| [`fixtures.md`](fixtures.md) | Fixture file layout and the `.expected.json` format | `sites/*` tests, Quiet Feed |
| [`signing.md`](signing.md) | Ed25519 signing of published definitions | publish script, extension, Quiet Feed native |
| [`collector-api.md`](collector-api.md) | The page-side collector entry point | extension content script, Quiet Feed WebView |

Quiet Feed links to `kinds.md`, `fixtures.md` and the folder layout in `site-definition.md`. Each project keeps its own engine (D-18).
