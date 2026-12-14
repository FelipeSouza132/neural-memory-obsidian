# Neural Memory

Explore your vault as a living 3D neural network — with confirmed links, explainable local TF-IDF inferred connections, cluster navigation, and 39 real-time visual controls. **100% local, offline, and strictly read-only.**

![Neural Memory 3D overview](docs/screenshots/overview.png)

## Highlights

- **Living 3D Neural Graph:** Interactive amber-glowing 3D neural visualization with ambient synaptic pulses and deterministic cluster layouts.
- **Confirmed & Inferred Connections:**
  - **Confirmed links:** Explicit wikilinks, markdown links, and frontmatter property links (e.g., `sources:`).
  - **Inferred connections:** Subtle dashed suggestions with transparent reasons — rare shared tags, shared frontmatter properties, co-citations, and local TF-IDF lexical similarity.
- **39 Real-Time Visual Controls & 5 Presets (v0.2.0):** Tune bloom, glow, pulse speed, node scale, edge opacity, and camera feel live from the in-view controls panel, or switch between **Iris**, **Original (v0.1)**, **Calm**, **Vivid**, and **Battery** presets (saved in `data.json`).
- **Cluster Navigation:** Jump between semantic clusters using bottom cluster chips or keyboard shortcuts, and return to the full overview in one keypress.
- **Incremental Indexing & Zero-CPU Idle:** Only re-reads notes whose `mtime` or size changed since the last scan. When the view tab is hidden or Obsidian is minimized, the render loop stops completely (`0 FPS`, `~0% CPU`).

## Privacy, Security & Local-First Design

- **Zero network requests:** Neural Memory works 100% offline. No cloud APIs, no AI API keys, no analytics, and no telemetry.
- **Strictly read-only:** The plugin never creates, modifies, moves, or deletes any note in your vault.
- **Vault-isolated cache:** Incremental index data is stored inside the plugin's own vault folder (`cache.json`) and bound to a local vault fingerprint (name + path). Caches copied from another vault are automatically discarded.
- **No plaintext note bodies in cache:** Note body content is never stored in `cache.json` — terms and property values are hashed locally for TF-IDF matching (note titles, paths, and tags remain readable for display and search).

## Installation

### From Obsidian Community Plugins

1. Open **Settings → Community plugins** and disable Restricted Mode.
2. Click **Browse** and search for **Neural Memory**.
3. Click **Install**, then **Enable**.

### Manual Installation

1. Download `main.js`, `manifest.json`, and `styles.css` from the latest [GitHub Release](https://github.com/FelipeSouza132/neural-memory-obsidian/releases).
2. Create the folder `<your-vault>/.obsidian/plugins/neural-memory/`.
3. Copy `main.js`, `manifest.json`, and `styles.css` into that folder.
4. Reload Obsidian and enable **Neural Memory** under **Settings → Community plugins**.

> **Desktop only:** Neural Memory uses WebGL for 3D rendering and is marked `isDesktopOnly: true`.

## Controls & Keyboard Shortcuts

| Action | Control / Shortcut |
| --- | --- |
| Open Neural Memory | Click the brain icon in the left ribbon, or Command Palette (`Ctrl+P`) → **Neural Memory: Open neural network** |
| Orbit / Zoom | Drag to rotate · Mouse wheel or touch pinch to zoom |
| Open note | Single-click a neuron (opens alongside so the 3D view stays visible) |
| Focus & open note | Double-click a neuron |
| Search notes | Search input (top-right); press `Enter` to jump to the top match |
| Visual controls & presets | Controls button next to the search input (39 live sliders + 5 presets) |
| Switch clusters | Click cluster chips at the bottom, or press `[` and `]` |
| Return to overview / clear selection | `Esc` or `H` |

## Settings & Performance Notes

Inside **Settings → Neural Memory**, you can configure:

- **FPS cap** (default `30` FPS) and **render quality**
- **Ambient synaptic pulses** (on/off)
- **Connection inference** (toggle, minimum strength threshold, max suggestions per note, and individual signals)
- **Open note on selection** behavior
- **Excluded folders** (e.g., raw archives or temporary folders)

### Known Scale & Limits

- **Small–medium vaults (~50–250 notes):** ~0.6s rebuild time, ~45 MB memory footprint.
- **Larger vaults (~1,000 notes):** ~3s layout + geometry rebuild, ~400+ MB memory footprint. Use **Excluded folders** and the **Battery** preset if you have a very large vault.
- **Local lexical similarity:** Inferred text links use local TF-IDF (shared vocabulary), not remote LLM embeddings — fast and private, though it matches shared terms rather than abstract synonyms.

## Development & Testing

```bash
npm ci
npm run build   # Type-checks with tsc --noEmit and bundles main.js at the repo root
npm test        # Runs unit tests with Vitest
```

The production build outputs `main.js` at the repository root alongside `manifest.json` and `styles.css`. Copy those three files into `<your-vault>/.obsidian/plugins/neural-memory/` to test locally.

## License

MIT License — see [LICENSE](LICENSE).

---

*Built by [Felipe Souza](https://github.com/FelipeSouza132). If you like local-first workflows on Windows, also check out [Sopro](https://sopro-app-ruddy.vercel.app) (1.5s local Whisper voice dictation for Windows) and [Sopro Bridge](https://github.com/FelipeSouza132/sopro-obsidian-bridge).*
