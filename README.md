# Trilium ImageHost

[简体中文](./README.zh-CN.md)

**Trilium ImageHost** is an embedded, provider-extensible image hosting manager for **TriliumNext**. It runs directly inside Trilium using a Render Note frontend and a Backend Script service—no changes to Trilium core and no separate web service to deploy.

## Features

- **Provider-pluggable architecture**: Clean separation of UI, upload queue, core models/registry, providers, and Trilium infrastructure. **Cloudinary** is included as the first built-in provider.
- **Unified Label-based Provider Instances (v0.2.0)**: Every instance is a regular note under `Data/Instances/<Instance Name>` whose **note title** is the instance name and whose **Trilium Labels (`#hashtag`)** are the single source of truth for provider configuration (`#imageHostId`, `#provider`, `#cloud`, `#apiKey`, `#apiSecret`, `#folder`, `#credential`). Deleting a label never silently falls back to stale JSON.
- **Account identity protection & concurrency safety**: Each instance binds its original account identity (e.g., `cloud`) at creation/migration time, preventing accidental cross-account history reuse or deletion while still allowing API Key / API Secret rotation. Keyed backend fingerprints detect external edits made directly in Trilium's attribute ribbon so stale UI forms never overwrite newer edits.
- **In-app Upgrade Wizard, Backup & Rollback**: Importing a newer Release ZIP automatically detects existing installations (including v0.1.0 and v0.1.1), backs up Runtime scripts and metadata, upgrades Runtime in-place (preserving your original Dashboard Note ID and Data subtree), migrates data from Schema v1 to v2 inside a transaction, and supports 1-click rollback.
- **Manual Version Check**: Check for new stable releases directly in **Settings → About & Version Check** via the GitHub Releases API (ignores drafts and prereleases, provides changelog and Release ZIP link).
- **Resilient upload queue & lost-response recovery**: Configurable concurrency (default `3`), per-file and overall progress, cancellation, bounded exponential-backoff retry for transient errors, and provider-level recovery when an upload succeeded remotely but the HTTP response was lost.
- **Flexible upload inputs & preprocessing**: Drag-and-drop files or folders (recursive), `Ctrl/Cmd+V` clipboard paste, file/directory pickers, magic-byte validation (SVG blocked by default), optional compression/resize/WebP/SHA-256 deduplication, and animation preservation for GIF/AVIF/APNG/animated WebP.
- **Gallery & link copy**: Grid/list views, preview modal with metadata, search/filter/sort/pagination, remote browsing, batch copy (**URL**, **Markdown**, **HTML**, **BBCode**), local-only history removal, and confirmed remote + history deletion.
- **Dynamic usage dashboard**: On-demand usage cards driven by a generic `UsageMetric` model.
- **Embedded Trilium UI**: Shadow DOM style isolation, light/dark theme integration, mobile responsive layout, and English / Simplified Chinese (`auto` / `en` / `zh`).

## Supported Trilium Version

| Target | Version |
| --- | --- |
| TriliumNext | **v0.108.0** |
| Database schema | `242` |
| Sync protocol | `41` |
| ImageHost Data Schema | `v2` (auto-migrates `v1` from v0.1.0 / v0.1.1) |
| Clients | Desktop & Web (responsive for mobile browsers) |

Backend script execution must be enabled on the Trilium instance running ImageHost.

## Architecture

```text
src/
├── core/            # Shared models, ImageHostProvider interface, Registry, Bridge, SemVer/Release helpers
├── application/     # Upload queue, image inspection/preprocessing, upload orchestrator, link formatter
├── providers/
│   └── cloudinary/  # Cloudinary provider (schema, XHR client + recovery, backend signer/admin)
├── infrastructure/  # Trilium bridge, Label-only persistence, v1->v2 migration, in-app upgrade engine, credentials
├── frontend/        # Preact UI mounted in Shadow DOM (Upload, Gallery, Usage, Settings + Upgrade Wizard)
└── backend/         # Allowlisted backend dispatcher, transactional writes, GitHub Releases check
```

Imported note tree (`v0.2.0`, Schema `v2`):

```text
ImageHost                    (#imageHostApp=trilium-imagehost #imageHostVersion=0.2.0 #imageHostRole=app)
├── Dashboard                (Render Note -> ~renderNote -> HTML, #imageHostRole=dashboard)
├── Runtime                  (#imageHostVersion=0.2.0 #imageHostRole=runtime)
│   └── HTML                 (code/html, #imageHostRole=html)
│       └── Frontend         (code/js frontend, #imageHostVersion=0.2.0 #imageHostRole=frontend)
│           └── ImageHostService (code/js backend -> ~imageHostData -> Data, #imageHostRole=backend)
└── Data                     (#imageHostApp=trilium-imagehost #imageHostRole=data #imageHostSchema=2)
    ├── Settings             (#imageHostRole=settings, app-level preferences JSON only)
    ├── Instances            (#imageHostRole=instances)
    │   ├── Cloudinary Personal  (#imageHostId=<UUID> #provider=cloudinary #cloud=... #apiKey=... #apiSecret=...)
    │   └── Cloudinary Backup    (#imageHostId=<UUID> #provider=cloudinary #cloud=... #apiKey=... #credential=BACKUP)
    └── History              (#imageHostRole=history, one child data note per uploaded image)
```

## First-Time Installation (ZIP Import)

1. Download `trilium-imagehost-v0.2.0.zip` (and optionally verify `trilium-imagehost-v0.2.0.zip.sha256`) from GitHub Releases, or build locally with `pnpm package`.
2. In TriliumNext v0.108.0, right-click the parent note (e.g., `root`) and select **Import into note**.
3. Choose `trilium-imagehost-v0.2.0.zip` and **uncheck Safe import** so scripts and relations import properly.
4. Enable backend scripting (see below), then open **ImageHost → Dashboard**.

## Enabling Backend Scripts

TriliumNext v0.108.0 **disables backend scripting by default** for security.

1. Open **Options → Security** in TriliumNext (desktop or web) and enable **Backend scripting**.
2. For headless server/Docker deployments, you can also enable it in `config.ini` inside `TRILIUM_DATA_DIR`:
   ```ini
   [Security]
   backendScriptingEnabled=true
   ```
3. Reload **ImageHost → Dashboard**.

## Hashtag (`#label`) Instance Configuration

Every provider instance lives as its own child note under **`ImageHost → Data → Instances`**:

- **Note title** = Instance name (e.g., `Cloudinary Personal`).
- **Labels** = Single source of truth for provider configuration:
  ```text
  #imageHostId=<UUID>
  #provider=cloudinary
  #cloud=your_cloud_name
  #apiKey=your_api_key
  #apiSecret=your_api_secret
  #folder=trilium/images
  ```
  - `#folder` and `#credential` are optional. Read aliases `#cloudName` (for `#cloud`) and `#key` (for `#apiKey`) are recognized.
  - `Data/Settings` stores only global app preferences (concurrency, default instance, compression, link format, language).
- **Two-way consistency**:
  - Adding or editing an instance in **Settings** creates/updates the child note and its Trilium labels directly.
  - Creating a note manually under `Data/Instances` with `#provider=cloudinary #cloud=... #apiKey=... #apiSecret=...` automatically assigns `#imageHostId` and binds its account identity on next load.
  - Editing or deleting labels in Trilium's attribute ribbon takes effect immediately (deleting a label clears that setting rather than falling back to stale JSON).
  - **Clones vs. duplicates**: Trilium Clones share the same `noteId` and are deduplicated as one instance. Duplicating a note into a second note with the same `#imageHostId` is detected and flagged—assign a fresh UUID to `#imageHostId` on the copied note to separate it cleanly.
  - **Identity protection**: Changing `#cloud` on an existing instance triggers an identity mismatch warning and blocks uploads/deletes/dedup until you restore the original `#cloud` or create a new instance. Rotating `#apiKey` or `#apiSecret` on the same account works normally.
  - Invalid instances show specific errors in **Settings** without breaking other healthy instances.

## Credential Configuration (`#apiSecret` & Env Fallback)

Credentials are resolved strictly within the **current instance** (no cross-note or cross-instance secret fallback):

1. **Instance note label `#apiSecret=<secret>`** (priority):
   - Can be entered in **Settings → Add/Edit instance** (password input) or edited directly in Trilium's attribute bar.
   - In **Settings → Edit**, you can **keep** the stored secret (leave blank), **replace** it, or check **Clear stored `#apiSecret`** to remove the label and fall back to environment variables.
   - The backend never returns `#apiSecret` to the frontend DOM, history, or logs.
   - **Important security note**: Standard Trilium labels are stored in your Trilium SQLite database and participate in **sync, backups, and note exports**. If you prefer keeping API Secrets out of your synced database, clear/omit `#apiSecret` and use environment variables below.
2. **Environment variable fallback** `TRILIUM_IMAGEHOST_SECRET_<ALIAS>` (when `#apiSecret` is absent and `#credential=<ALIAS>` is set):
   - `<ALIAS>` must match `^[A-Z][A-Z0-9_]{0,39}$` (e.g., `PERSONAL` → `TRILIUM_IMAGEHOST_SECRET_PERSONAL`).
   - Desktop and server run separate backend environments, so env vars must be configured on each host.

### Docker Environment Example

```yaml
services:
  trilium:
    image: triliumnext/trilium:v0.108.0
    ports:
      - "8080:8080"
    volumes:
      - ./trilium-data:/home/node/trilium-data
    environment:
      - TRILIUM_IMAGEHOST_SECRET_PERSONAL=your_cloudinary_api_secret
```

### Desktop Environment Example

Quit and relaunch Trilium Desktop after setting environment variables:

- **Windows (PowerShell)**:
  ```powershell
  [Environment]::SetEnvironmentVariable("TRILIUM_IMAGEHOST_SECRET_PERSONAL", "your_cloudinary_api_secret", "User")
  ```
- **macOS**: `launchctl setenv TRILIUM_IMAGEHOST_SECRET_PERSONAL "your_cloudinary_api_secret"`
- **Linux**: Export in `~/.profile` or `~/.config/environment.d/trilium-imagehost.conf`.

## Upgrading from v0.1.0 / v0.1.1 (In-App Upgrade Wizard)

You no longer need to manually repoint `~imageHostData` relations or move `Data` notes. The same Release ZIP supports both fresh installs and upgrades:

1. Download `trilium-imagehost-v0.2.0.zip` (you can check for updates directly inside **Settings → About & Version Check**).
2. Import the ZIP into Trilium (uncheck **Safe import**). Trilium creates a temporary new `ImageHost` subtree alongside your existing installation.
3. Open the newly imported **Dashboard**. ImageHost automatically detects your existing v0.1.0 / v0.1.1 installation and prompts you to open **Settings → Upgrade Wizard**.
4. Select the existing installation to upgrade, review the version & Schema migration (`v1 → v2`), and click **Run in-place upgrade** (ensure no uploads are currently running).
5. Inside a transaction, ImageHost will:
   - Create a pre-upgrade backup note under your existing installation (old Runtime stored as non-executable `text/plain` notes; backup manifest never duplicates plaintext secrets).
   - Migrate legacy JSON instances, `Data/Settings` hashtags, `ImageHost` root hashtags, and mixed JSON+Label notes into unified Label-only notes under `Data/Instances` (preserving existing UUIDs, history links, archived flags, and preferences).
   - Update the old installation's `HTML`, `Frontend`, and `ImageHostService` scripts in-place, preserving your original `Dashboard` Note ID and `Data` subtree.
   - Verify script contents, relations, and Schema v2 readability.
6. Reopen your **original Dashboard** note to use v0.2.0.
7. Only after verifying everything works, optionally click **Clean up this temporary imported copy** (requires explicit confirmation; never deletes your upgraded installation or backups).

### Backup & Rollback

- Every upgrade automatically creates an `Upgrade Backup (...)` note under the upgraded installation root.
- If you need to revert, open **Settings → Upgrade Wizard → Upgrade backups & rollback** and click **Rollback**. Inside a transaction, ImageHost restores the backed-up Runtime scripts, moves any migrated `#apiSecret` labels back to their pre-upgrade note, restores pre-upgrade Settings/instance snapshots, and restores `#imageHostSchema=1` so old code never reads an incompatible schema.
- Automatic downgrade via the Upgrade Wizard is blocked.

## Local Development & Build

Requirements: Node.js LTS (`>=22.12`) and `pnpm`.

```bash
pnpm install        # Install dependencies
pnpm dev            # Local UI dev server at http://127.0.0.1:4173 (mock bridge & provider)
pnpm typecheck      # TypeScript strict type checking
pnpm test           # Run unit tests (migration, labels, identity, upgrade/rollback, recovery, semver)
pnpm build          # Bundle self-contained dist/frontend.js and dist/backend.js
pnpm package        # Generate release/trilium-imagehost-v<version>.zip + .sha256
pnpm verify         # Verify ZIP metadata, app/schema labels, relations, checksums, and secret hygiene
```

## Releasing a New Version

1. Update `"version"` in `package.json` (e.g., `0.2.1`).
2. Commit and push the matching tag:
   ```bash
   git tag v0.2.1
   git push origin main v0.2.1
   ```
3. GitHub Actions (`Release` workflow) runs `CI` checks, verifies tag vs. `package.json` and `HEAD`, checks SHA-256, and publishes the GitHub Release with the ZIP and `.sha256` files.

## Adding a New Provider

ImageHost uses a static Provider Registry:

1. Define `Definition` with `id`, `name`, `capabilities`, `fields` (supporting `optional`, `identity`, `secret`, and `aliases`), and `validate(config)`.
2. Implement the frontend `ImageHostProvider` and backend handlers (`credential`, `test`, `sign`, `recover`, `verify`, `list`, `remove`, `usage`).
3. Register the provider in `src/frontend/entry.ts` and `src/backend/service.ts`.

Provider-specific upload recovery (such as querying a remote resource after a dropped HTTP response) belongs inside the Provider implementation; the shared `Queue` stays provider-agnostic.

## Known Limitations

- **Single built-in provider in v0.2.0**: Only Cloudinary is built in; additional providers can be added via the Provider interface.
- **Manual update download**: Version check queries GitHub Releases API manually on demand and links to the Release ZIP; it does not auto-download or execute remote code.
- **Label sync visibility**: `#apiSecret` stored as a standard Trilium Label syncs with your Trilium database, backups, and exports. Use `TRILIUM_IMAGEHOST_SECRET_<ALIAS>` environment variables if you want secrets excluded from your synced database.
- **Browser SHA-256 deduplication**: Requires a secure context (`https://`, `localhost`, or Trilium Desktop `trilium-app://`).
- **SVG blocked by default**: SVG uploads are rejected for security.
