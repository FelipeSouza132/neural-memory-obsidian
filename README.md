<p align="center">
  <img src="docs/banner.png" alt="Neural Memory" width="100%">
</p>

<h1 align="center">Neural Memory</h1>

<p align="center">
  <strong>Explore your Obsidian vault as a living 3D neural network.</strong><br>
  Your links, explainable local suggestions, cluster navigation and live visual controls.<br>
  100% local, offline and strictly read-only.
</p>

<p align="center">
  <a href="https://github.com/FelipeSouza132/neural-memory-obsidian/releases/latest"><img alt="Version" src="https://img.shields.io/github/manifest-json/v/FelipeSouza132/neural-memory-obsidian?color=e7763a&label=version&labelColor=111113"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/github/license/FelipeSouza132/neural-memory-obsidian?color=e7763a&labelColor=111113"></a>
  <img alt="Obsidian plugin" src="https://img.shields.io/badge/Obsidian-plugin-e7763a?logo=obsidian&logoColor=white&labelColor=111113">
  <img alt="Desktop only" src="https://img.shields.io/badge/desktop-only-3a3a40?labelColor=111113">
  <img alt="Offline" src="https://img.shields.io/badge/network-offline-3a3a40?labelColor=111113">
</p>

<p align="center">
  <img src="docs/screenshots/overview.png" alt="Neural Memory 3D overview" width="900">
</p>

---

## Features

| | |
| --- | --- |
| **Living 3D neural graph** | Amber-glowing WebGL network with organic cell bodies, branching dendrites, ambient synaptic pulses and deterministic cluster layouts. |
| **Your links** | Solid lines: wikilinks, markdown links and frontmatter property links (e.g. `sources:`). |
| **Suggestions** | Dashed lines with transparent reasons: rare shared tags, shared frontmatter properties, co-citations and local TF-IDF text similarity. Never written to your notes. |
| **Live visual controls** | Tune space, links, pulses, neurons, camera and light from the in-view panel, or pick a preset: **Íris**, **Original** (v0.1 look), **Calmo**, **Vivo** and **Bateria**. Saved per vault in `data.json`. |
| **Backgrounds** | **Tecido neural** (out-of-focus neural tissue, default), **Nebulosa** (ember clouds and stars) or **Sem fundo** (plain black), with an intensity slider. Painted once on the GPU, then only read each frame. |
| **Cluster navigation** | Fly between clusters by name along the bottom edge or with `[` / `]`, and return to the overview in one keypress. |
| **Incremental indexing** | Only re-reads notes whose `mtime` or size changed since the last scan. |
| **No startup cost** | With the network closed the plugin reads nothing and keeps nothing in memory. When a network tab is restored, it waits until Obsidian is ready and idle. |
| **Never blocks the window** | Text similarity, layout and geometry are computed in a background worker. |
| **Zero-CPU idle** | When the tab is hidden or Obsidian is minimized, the render loop stops completely. |

<p align="center">
  <img src="docs/screenshots/settings.png" alt="The Ajustes panel: presets and collapsible groups of live controls" width="900">
  <br><sub>The <b>Ajustes</b> (<i>settings</i>) panel. Demo vault with sample notes.</sub>
</p>

## Installation

### Manual

1. Download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/FelipeSouza132/neural-memory-obsidian/releases/latest).
2. Create the folder `<your-vault>/.obsidian/plugins/neural-memory/`.
3. Copy the three files into that folder.
4. Reload Obsidian and enable **Neural Memory** under **Settings → Community plugins**.

> [!NOTE]
> **Desktop only.** Neural Memory renders with WebGL and is marked `isDesktopOnly: true`. Requires Obsidian `1.7.2` or later.

## Usage

> [!TIP]
> The plugin's interface is currently in **Portuguese**. Command and button names below are shown as they appear in the app, with a translation.

| Action | How |
| --- | --- |
| Open Neural Memory | Brain icon in the left ribbon, or Command Palette → **Neural Memory: Abrir a rede neural** (*open the neural network*) |
| Orbit / zoom | Drag to rotate · mouse wheel or pinch to zoom |
| Open a note | Single-click a neuron (opens alongside, the 3D view stays visible) |
| Focus and open | Double-click a neuron |
| Search | Search box at the top right; `Enter` jumps to the top match |
| Visual controls and presets | Sliders icon next to the search box |
| Switch clusters | Cluster names at the bottom, or `[` and `]` |
| Back to overview / clear selection | `Esc` or `H` |

Other commands: **Reindexar o cofre do zero** (*reindex the vault from scratch*) and **Medir desempenho** (*20 s performance measurement, with the network open*).

## Settings

In **Settings → Neural Memory**:

- **Performance**: FPS cap (15 to 60, default 30) and render quality (auto, ultra, high, medium, low; auto steps down by itself when frames lag).
- **Suggestions**: show them or not, how strict they are, how many per note, and each signal on its own: tags, properties, context (co-citations) and text similarity.
- **Notes**: open the note on selection, and excluded folders (one per line; Obsidian's own excluded files are skipped too).

### Scale and limits

- **Small to medium vaults (~50–250 notes):** the network is computed in ~0.1 to 0.6 s, with ~10 MB of JavaScript memory.
- **Larger vaults (~1,000 notes):** ~2 s in the background, with ~25 MB. The window stays responsive meanwhile. Use **excluded folders** and the **Bateria** preset for very large vaults.
- Editing text never rebuilds the network; only new, removed, renamed or relinked notes do.
- **Lexical, not semantic:** text suggestions use local TF-IDF (shared vocabulary), not remote embeddings. Fast and private, but it matches shared terms rather than synonyms.

## Privacy

- **No network requests.** No cloud APIs, no API keys, no analytics, no telemetry.
- **Strictly read-only.** The plugin never creates, modifies, moves or deletes a note.
- **Vault-isolated cache.** The incremental index lives in the plugin's own folder (`cache.json`), bound to a local vault fingerprint; caches copied from another vault are discarded.
- **No note bodies in the cache.** Terms and property values are hashed locally for TF-IDF; only titles, paths and tags stay readable for display and search.

## Development

```bash
npm ci
npm run build   # type-checks with tsc --noEmit and bundles main.js at the repo root
npm test        # unit tests with Vitest
```

The build writes `main.js` next to `manifest.json` and `styles.css`. Copy those three files into `<your-vault>/.obsidian/plugins/neural-memory/` to test locally.

## License

[MIT](LICENSE) © Felipe Souza
