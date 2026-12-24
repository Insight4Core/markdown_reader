# `scripts/` — Repository Maintenance Scripts

> Parent: [Repository README](../README.md)

Standalone Node.js utility scripts for release operations and metrics.

## Scripts

| File | Command | Purpose |
|---|---|---|
| `download-stats.mjs` | `npm run downloads [-- --latest --snapshot --json]` | Queries the public GitHub Releases API for `Insight4Core/markdown_reader` and aggregates installer download counters by platform (`windows`: `.exe`/`.msi`, `macos`: `.dmg`, `linux`: `.deb`/`.rpm`/`.AppImage`, and `updater`: `.app.tar.gz` separately, ignoring `.sig`/`latest.json`). `--snapshot` persists a gitignored JSON baseline under `.local-stats/downloads/` and reports net delta since the previous matching scope. |

## Notes

- `download-stats.mjs` uses Node's built-in `fetch` with a 15s timeout and exports `assetCategory` and `summarizeReleases` for reuse or testing.
- Local snapshots in `.local-stats/` are created with `0o700` / `0o600` permissions and must never be committed.
