# Trilium ImageHost

[简体中文](./README.zh-CN.md)

**Trilium ImageHost** is an embedded, provider-extensible image hosting manager for **TriliumNext**. It runs directly inside Trilium using a Render Note frontend and a Backend Script service—no changes to Trilium core and no separate web service to deploy.

## Features

- **Provider-pluggable architecture**: Clean separation of UI, upload queue, core models/registry, providers, and Trilium infrastructure. **Cloudinary** is included as the first built-in provider.
- **Multiple provider instances**: Create, edit, switch, and archive multiple accounts (e.g., personal and backup Cloudinary accounts). Archiving an instance keeps existing history links and remote-deletion credentials intact.
- **Flexible upload inputs**:
  - Drag and drop single images, multiple images, or entire folders (recursive scan; non-image files ignored).
  - Paste screenshots and clipboard images with `Ctrl+V` / `Cmd+V`.
  - Multi-file picker and directory picker (gracefully falls back to file selection when `webkitdirectory` is unavailable).
  - Supports PNG, JPEG, WebP, GIF, AVIF, and BMP (verified via file magic bytes; SVG is blocked by default for safety).
- **Resilient upload queue**: Configurable concurrency (default `3`), per-file and overall progress bars, cancellation, bounded exponential-backoff retry for transient errors (network/408/420/429/5xx) without blind retries on auth/config errors, batch retry of failed items, and non-racing auto-copy after a batch completes.
- **Optional image preprocessing**: Defaults to original quality; optionally supports preview thumbnails, compression, max longest-edge resize, WebP conversion, quality slider, and instance/recipe-scoped SHA-256 deduplication. Animated GIF, AVIF, APNG, and animated WebP files are automatically skipped during canvas conversion so animations are preserved.
- **Gallery & link copy**: Grid and list views, image preview modal with full metadata, filename search, instance filter, chronological sorting, pagination, single/multi-select, batch copy in **URL** (default), **Markdown**, **HTML**, or **BBCode**, local-only history removal, and confirmed remote + history deletion.
- **Dynamic usage dashboard**: On-demand account usage cards and progress bars driven by a generic `UsageMetric` model (no hardcoded billing units in shared code).
- **Embedded Trilium UI**: Shadow DOM style isolation, automatic light/dark theme integration with Trilium CSS variables, responsive mobile layout, and English / Simplified Chinese UI (`auto` / `en` / `zh`).
- **Security-first credentials**: API secrets are read exclusively on the Trilium backend from environment variables (`TRILIUM_IMAGEHOST_SECRET_<ALIAS>`) and never appear in frontend bundles, notes, history, or browser storage.

## Supported Trilium Version

| Target | Version |
| --- | --- |
| TriliumNext | **v0.108.0** |
| Database schema | `242` |
| Sync protocol | `41` |
| Clients | Desktop & Web (responsive for mobile browsers) |

Backend script execution must be enabled on the Trilium instance running ImageHost.

## Architecture

```text
src/
├── core/            # Shared models, ImageHostProvider interface, Registry, Bridge contract
├── application/     # Upload queue, image inspection/preprocessing, upload orchestrator, link formatter
├── providers/
│   └── cloudinary/  # First provider (definition/schema, browser XHR client, backend signer/admin)
├── infrastructure/  # Trilium frontend bridge, sharded note persistence, env CredentialStore
├── frontend/        # Preact UI mounted in Shadow DOM (Upload, Gallery, Usage, Settings)
└── backend/         # Backend script dispatcher (allowlisted actions + transactional writes)
```

In Trilium, the imported note tree separates runtime code from user data:

```text
ImageHost
├── Dashboard          (Render Note -> ~renderNote -> HTML)
├── Runtime
│   └── HTML           (code/html container)
│       └── Frontend   (code/js frontend bundle)
│           └── ImageHostService (code/js backend bundle -> ~imageHostData -> Data)
└── Data               (#imageHostSchema=1)
    ├── Settings       (#imageHostRole=settings, JSON preferences)
    ├── Instances      (#imageHostRole=instances, one child data note per instance)
    └── History        (#imageHostRole=history, one child data note per uploaded image)
```

- **Direct-to-provider upload**: For Cloudinary, the Trilium backend validates parameters and signs the upload request; the browser uploads directly to Cloudinary via `XMLHttpRequest`. Image binaries never pass through Trilium's server and are not stored as Trilium attachments.
- **Sharded persistence**: Each instance and history entry is stored as its own child JSON data note under `Data/Instances` and `Data/History` with indexed labels and optimistic `revision` checks inside `api.transactional(...)`, avoiding monolithic JSON rewrites.

## Installation (ZIP Import)

1. Download `trilium-imagehost-v0.1.0.zip` (and optionally verify its `.sha256` checksum) from the GitHub Releases page, or build it locally with `pnpm package`.
2. In TriliumNext v0.108.0, right-click the target parent note (e.g., `root`) and select **Import into note**.
3. Choose `trilium-imagehost-v0.1.0.zip`.
4. **Important**: Uncheck **Safe import** so that the frontend/backend scripts and `renderNote` / `imageHostData` relations are preserved during import.
5. Open **ImageHost → Dashboard** to launch the app.

## Enabling Backend Scripts

TriliumNext v0.108.0 **disables backend scripting by default** for security. Trilium ImageHost requires backend scripts so `ImageHostService` can read environment credentials, sign uploads, call provider management APIs, and write history/settings notes.

1. Open **Options → Security** in TriliumNext (desktop or web).
2. Enable **Backend scripting** (if you open **ImageHost → Dashboard** first, Trilium will also display a banner with an **Open security settings** shortcut).
   - For headless server/Docker setups, you can also enable it in `config.ini` inside your `TRILIUM_DATA_DIR`:
     ```ini
     [Security]
     backendScriptingEnabled=true
     ```
3. Make sure **Safe import** is unchecked when importing the ZIP package, then reload **ImageHost → Dashboard**.

## Cloudinary Setup (Free Tier)

1. Create a free account at [cloudinary.com](https://cloudinary.com/).
2. Open the **Dashboard / Programmable Media → API Keys** page in the Cloudinary Console.
3. Note your:
   - **Cloud Name** (e.g., `my-cloud`)
   - **API Key** (numeric string)
   - **API Secret** (keep private; do **not** put this into Trilium notes)
4. Configure the API Secret in your Trilium backend environment (see below).
5. In Trilium ImageHost → **Settings → Add instance**:
   - **Instance name**: e.g., `Personal Cloudinary`
   - **Provider**: `Cloudinary`
   - **Cloud name**: your Cloud Name
   - **API key**: your API Key
   - **Credential alias**: e.g., `PERSONAL` (uppercase letters, digits, underscores; corresponds to `TRILIUM_IMAGEHOST_SECRET_PERSONAL`)
   - **Upload folder** *(optional)*: e.g., `trilium/images`
6. Click **Save instance**, then click **Credential** (should report configured) and **Test** (calls Cloudinary `ping` API).

## Credential Configuration

ImageHost resolves secrets on the **backend process** using the naming convention:

```text
TRILIUM_IMAGEHOST_SECRET_<ALIAS>
```

- `<ALIAS>` must match `^[A-Z][A-Z0-9_]{0,39}$` (for example, `PERSONAL` → `TRILIUM_IMAGEHOST_SECRET_PERSONAL`, `BACKUP` → `TRILIUM_IMAGEHOST_SECRET_BACKUP`).
- Different instances can reference different aliases.
- **Desktop and Server run separate backend environments**: if you use both Trilium Desktop and a self-hosted Trilium Server (synced together), configure the same `TRILIUM_IMAGEHOST_SECRET_<ALIAS>` environment variable on **both** machines.

### Docker / Self-Hosted Server Example

`docker-compose.yml`:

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
      - TRILIUM_IMAGEHOST_SECRET_BACKUP=your_backup_cloudinary_api_secret
```

Restart the container after changing environment variables.

### Desktop Credential Configuration

After setting environment variables, **completely quit and relaunch Trilium Desktop** so the Electron main/backend process inherits them.

- **Windows (PowerShell, persistent user environment variable)**:
  ```powershell
  [Environment]::SetEnvironmentVariable("TRILIUM_IMAGEHOST_SECRET_PERSONAL", "your_cloudinary_api_secret", "User")
  ```
  Or launch from a terminal for a single session:
  ```powershell
  $env:TRILIUM_IMAGEHOST_SECRET_PERSONAL="your_cloudinary_api_secret"
  & "$env:LOCALAPPDATA\trilium\trilium.exe"
  ```
- **macOS**:
  Set via `launchctl setenv` (or a LaunchAgent plist for persistence across reboots) before opening Trilium:
  ```bash
  launchctl setenv TRILIUM_IMAGEHOST_SECRET_PERSONAL "your_cloudinary_api_secret"
  ```
- **Linux**:
  Export in `~/.profile`, `~/.config/environment.d/trilium-imagehost.conf`, or wrap the desktop launcher:
  ```bash
  TRILIUM_IMAGEHOST_SECRET_PERSONAL="your_cloudinary_api_secret" trilium
  ```

## Upgrading Without Losing Data

TriliumNext v0.108.0 **remaps all Note IDs** when importing a ZIP archive, so importing a newer ZIP does **not** overwrite the previous installation in place. To upgrade while preserving all settings, instances, and upload history:

1. **Back up** your Trilium database (recommended before any upgrade).
2. Import the new `trilium-imagehost-vX.Y.Z.zip` into Trilium (with **Safe import** unchecked). This creates a new `ImageHost` subtree alongside your existing one.
3. Open the **new** `ImageHost → Runtime → HTML → Frontend → ImageHostService` note and edit its **`~imageHostData`** relation so that it points to your **old** `ImageHost → Data` note.
4. Move your **old** `Data` note into the **new** `ImageHost` subtree (or keep it at its current location) and delete the empty `Data` note that came with the newly imported ZIP.
5. Open the **new** `ImageHost → Dashboard` and verify your instances, preferences, and gallery history appear intact.
6. Delete the **old** `ImageHost` subtree (only after moving/verifying `Data` is preserved).

> Data notes carry `schema: 1`. If a future release introduces a newer schema version, the backend rejects mismatched schemas rather than silently corrupting data.

## Local Development & Build

Requirements: Node.js LTS (`>=22.12`) and `pnpm`.

```bash
pnpm install        # Install dependencies
pnpm dev            # Local UI dev server at http://127.0.0.1:4173 (mock bridge & mock provider)
pnpm typecheck      # TypeScript strict type checking
pnpm test           # Run core unit tests (registry, signatures, queue, usage, persistence)
pnpm build          # Bundle self-contained dist/frontend.js and dist/backend.js
pnpm package        # Build and generate release/trilium-imagehost-v<version>.zip + .sha256
pnpm verify         # Verify ZIP metadata, relations, checksums, and secret hygiene
```

Development mocks (`dev/`) are completely excluded from `dist/` and `release/`.

## Releasing a New Version

1. Update `"version"` in `package.json` (e.g., `0.2.0`).
2. Commit the change, create a matching annotated or lightweight tag `v0.2.0`, and push:
   ```bash
   git tag v0.2.0
   git push origin main --tags
   ```
3. GitHub Actions (`Release` workflow) runs the full `CI` pipeline, checks that the tag matches `package.json` and `HEAD`, verifies the SHA-256 checksum, and publishes a GitHub Release with:
   - `trilium-imagehost-v0.2.0.zip`
   - `trilium-imagehost-v0.2.0.zip.sha256`
   - Auto-generated release notes
4. Manual `workflow_dispatch` builds and uploads workflow artifacts only unless an explicit existing `vX.Y.Z` tag is supplied. No real Cloudinary credentials are needed in CI or Release workflows.

## Adding a New Provider

ImageHost uses a static provider registry—no complex dynamic plugin loader is required. Adding a new provider takes three steps:

1. Define the provider metadata, configuration schema, capabilities, and validation (`Definition`).
2. Implement the frontend `ImageHostProvider` (direct upload, signed browser upload, or backend-relayed upload) and corresponding backend handler.
3. Register the provider in `src/frontend/entry.ts` (`new Registry(...)`) and `src/backend/service.ts` (`providers` map).

### Minimal Example

```ts
// src/providers/example/definition.ts
import type { Config, Definition, Field } from "../../core/models"

const fields: Field[] = [
  { key: "endpoint", label: ["Endpoint", "接口地址"], pattern: "https://[a-zA-Z0-9.-]+(?:/.*)?", identity: true },
  { key: "credential", label: ["Credential alias", "凭证别名"], pattern: "[A-Z][A-Z0-9_]{0,39}", placeholder: "EXAMPLE" }
]

export const exampleDefinition: Definition = {
  id: "example",
  name: "Example Host",
  fields,
  capabilities: {
    upload: true,
    delete: false,         // Unsupported features are automatically hidden in UI
    list: false,
    usage: true,           // Optional: set false if provider has no usage API
    uploadProgress: true,
    cancellation: true
  },
  validate(config: Config) {
    for (const f of fields) {
      const value = config[f.key] ?? ""
      if (!new RegExp(`^(?:${f.pattern})$`).test(value)) throw Error(`Invalid ${f.label[0]}`)
    }
  }
}
```

```ts
// src/providers/example/client.ts
import type { ImageHostProvider, UsageMetric } from "../../core/models"
import type { Bridge } from "../../core/bridge"
import { exampleDefinition } from "./definition"

export function exampleProvider(call: Bridge): ImageHostProvider {
  return {
    ...exampleDefinition,
    test: instance => call("test", instance.id),
    parseResult(_instance, raw) {
      const r = raw as { id: string; url: string; width: number; height: number; bytes: number; mime: string }
      return { remoteId: r.id, url: r.url, width: r.width, height: r.height, bytes: r.bytes, mime: r.mime, metadata: { id: r.id } }
    },
    async upload(instance, input) {
      const ticket = await call("sign", { instanceId: instance.id, id: input.id })
      // Upload with XMLHttpRequest (calling input.progress and honoring input.signal),
      // then parse and return the normalized Asset via this.parseResult(instance, response).
      void ticket
      throw Error("Implement transport here")
    },
    usage: (instance): Promise<UsageMetric[]> => call("usage", instance.id)
  }
}
```

Any `UsageMetric[]` returned by the provider (`{ id, label, used, limit?, unit, resetAt?, description? }`) is rendered automatically on the **Usage** tab.

## Known Limitations

- **Single built-in provider in v0.1.0**: Only Cloudinary is implemented in the initial release; additional providers can be added via the Provider interface above.
- **Environment-based secrets only**: v0.1.0 reads API secrets from backend environment variables (`TRILIUM_IMAGEHOST_SECRET_<ALIAS>`). Secrets cannot be entered in the UI (intentionally, to avoid storing plaintext or pseudo-encrypted secrets in synced notes).
- **Separate desktop & server environments**: Credentials must be configured independently on each Trilium desktop or server host where you run uploads or management actions.
- **Browser SHA-256 deduplication context**: Client-side `crypto.subtle.digest` requires a secure context (`https://`, `localhost`, or Trilium Desktop's `trilium-app://`). On plain HTTP LAN deployments, disable deduplication or serve Trilium over HTTPS.
- **No in-place ZIP upgrade**: Because Trilium v0.108.0 remaps note IDs on ZIP import, upgrading requires repointing `~imageHostData` to your existing `Data` subtree as documented above.
- **SVG blocked by default**: SVG uploads are rejected for security because SVG files can embed active scripts.
