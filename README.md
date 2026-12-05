<div align="center">

# 🛰️ Sonargate

**A lightweight, self-hosted lossless audio ingestion gateway for high-fidelity music collectors.**

Discover, validate, enrich, deduplicate, and organize FLAC audio from Telegram channels, lossless search providers, and local uploads into a clean library ready for **Navidrome**, **Plex**, **Jellyfin**, or **Airsonic**.

![Node.js 22+](https://img.shields.io/badge/Node.js-22%2B-339933?style=flat-square&logo=node.js&logoColor=white)
![Docker Multi-Arch](https://img.shields.io/badge/Docker-amd64%20%7C%20arm64-2496ED?style=flat-square&logo=docker&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-blue?style=flat-square)

</div>

---

## ✨ Highlights

| Capability | What Sonargate Does |
| :--- | :--- |
| **⚡ MTProto Telegram Ingestion** | Streams `.flac` files directly to disk via `GramJS` (no 20 MB bot cap), monitors whitelisted channels live, and supports abortable historical sync with per-channel quotas. |
| **🔍 Lossless Search & Download** | Integrates with **Flacapi v2** (`mornye://` auth callbacks, URL resolution, and extension downloads across Tidal, Qobuz, Deezer, Amazon, Beatport, YouTube Music, SoundCloud, JioSaavn, and Jellyfin). |
| **📤 Bulk Local Ingestion** | Drag-and-drop multiple `.flac` files or folders with live upload progress and validation (ALAC `.m4a` uploads are also supported when `ffmpeg` is available). |
| **🧠 Multi-Tier Quality Dedup** | Deduplicates across all sources using **SHA-256**, **FLAC `STREAMINFO` PCM MD5**, validated **ISRC**, and track signatures—automatically upgrading lower-resolution tracks when Hi-Res (`24-bit` / higher sample rate) copies arrive. |
| **🏷️ Online Metadata & Artwork** | Auto-fills missing tags via **MusicBrainz**, embeds front cover art from **Cover Art Archive**, and supports optional **AcoustID** (`fpcalc`) audio fingerprinting for untagged files. |
| **📂 Library Back-Feed & Sync** | Indexes existing `/library` collections on startup or on demand (**Scan Library** / **Refresh Library**), prunes empty folders, removes duplicates, and writes an advisory `.sonargate/manifest.jsonl` for DB recovery. |
| **💾 Hybrid Storage Ready** | Cross-device safe file moves let you keep `/data` and `/staging` on a **fast SSD** while storing `/library` on a **large HDD or NAS**. |
| **🔐 Secure by Default** | Single-admin setup, `HttpOnly` JWT cookie auth, strict `SameSite` policy, and confirmation guardrails for destructive actions. |

---

## 🏗️ Architecture

Sonargate runs as a single, self-contained **Node.js + Express + SQLite** monolith serving the built **React (Vite)** frontend.

```mermaid
flowchart LR
    subgraph Sources["Ingestion Sources"]
        TG["Telegram Channels\n(GramJS MTProto)"]
        LUP["Local Web Uploads\n(.flac / ALAC .m4a)"]
        FA["Flacapi v2 Search & URL Resolve\n(Tidal / Qobuz / Deezer / Catalog)"]
    end

    subgraph Core["Sonargate Monolith"]
        PRE["Pre-Download Filter\n(Ref & Metadata Match)"]
        STG["Staging Area\n(/app/staging)"]
        Q["FastQ Worker\n(Validate · Enrich · Dedup)"]
        ENR["Online Enrichment\n(MusicBrainz · Cover Art · AcoustID)"]
        SCAN["Library Scanner\n(Scan / Refresh / Reconcile)"]
        DB[("SQLite Ledger\n(/app/data)")]
    end

    subgraph Output["Organized Library (/app/library)"]
        LIB["{Artist}/{Album}/{Track} - {Title}.flac"]
        MAN[".sonargate/manifest.jsonl"]
    end

    TG --> PRE --> STG
    LUP --> STG
    FA --> STG
    STG --> Q
    Q <--> ENR
    Q <--> DB
    Q --> LIB
    SCAN <--> LIB
    SCAN <--> DB
    SCAN --> MAN
    Q --> MAN
```

---

## 🚀 Quick Start (Docker)

### 1. Prerequisites
- **Docker** and **Docker Compose**
- Host mount directories writable by UID `1000` (`node` user inside the container)
- **Audio Tools (Docker):** Bundled with `libchromaprint-tools` (`fpcalc`) for AcoustID fingerprinting. Native `.flac` ingestion (Telegram, Flacapi with `FORCE_FLAC`, local `.flac`, library scans) works out of the box; `ffmpeg` is only needed if uploading ALAC `.m4a` files directly.

### 2. Configure Environment
```bash
cp .env.example .env
```

Edit `.env` (or export variables directly):
```env
# Generate with: openssl rand -base64 32
JWT_SECRET=your-secret-key-goes-here

# Set to 'false' if accessing over plain HTTP (local/LAN); 'true' behind HTTPS
COOKIE_SECURE=false
```

### 3. Deploy with Docker Compose
```yaml
services:
  sonargate:
    container_name: sonargate
    image: ghcr.io/mrgreen007/sonargate:latest
    ports:
      - "3000:3000"
    volumes:
      - ./data:/app/data
      - ./staging:/app/staging
      - ./library:/app/library
    environment:
      - NODE_ENV=production
      - COOKIE_SECURE=false
      - JWT_SECRET=${JWT_SECRET:?Set JWT_SECRET before starting}
    restart: unless-stopped
```

Start the container:
```bash
docker compose up -d
```

> [!TIP]
> Mounting an existing collection with thousands of files? Ensure the host folder is readable and writable by UID `1000` so Sonargate can standardize paths, embed missing tags/artwork, and maintain `.sonargate/manifest.jsonl`.

### 4. First-Run Setup
1. Open `http://localhost:3000` and create your **Admin** account.
2. In **Settings**, configure:
   - **Telegram API** (`API ID`, `API Hash`, phone OTP, and whitelisted channels)
   - **Online Metadata Enrichment** & **Missing Cover Art Download** (MusicBrainz / Cover Art Archive)
   - **AcoustID API Key** *(optional)* for fingerprinting completely untagged tracks
   - **Flacapi Service URL** *(optional)* to enable upstream lossless search
3. If you already have `.flac` files in `/library`, Sonargate automatically indexes them in the background on startup (or trigger **Scan Library** / **Refresh Library** anytime from the Dashboard).

---

## 📂 Storage & Canonical Layout

Sonargate organizes every completed track into a predictable media-server layout:

```text
/library/{Artist}/{Album}/{Track} - {Title}.flac
```

| Volume | Purpose | Recommended Storage |
| :--- | :--- | :--- |
| `/app/data` | SQLite ledger (`sonargate.sqlite`), user auth, settings, and Telegram sessions | Fast local SSD |
| `/app/staging` | Temporary download, hashing, and tag-processing workspace | Fast local SSD |
| `/app/library` | Canonical music library and advisory `.sonargate/manifest.jsonl` manifest | Large HDD / NAS / Media share |

> [!NOTE]
> **Scan Library vs. Refresh Library**
> - **Scan Library**: Incremental scan — fast-skips unchanged indexed files, indexes new files, reconciles missing/moved tracks, and deduplicates incoming additions.
> - **Refresh Library**: Full verification pass — re-checks every `.flac` in `/library` for duplicates, canonical paths, and missing tags or cover art.

---

## 🔒 Environment Variables

| Variable | Description | Default |
| :--- | :--- | :--- |
| `JWT_SECRET` | Secret key used to sign and verify JWT auth cookies *(required in production)*. | — |
| `COOKIE_SECURE` | Set `HttpOnly` auth cookies with `Secure` flag (`false` for HTTP/LAN, `true` behind HTTPS). | `true` in `production` |
| `NODE_ENV` | Runtime mode (`production` serves the built Vite UI from Express). | `development` |
| `PORT` | HTTP server port. | `3000` |
| `DATA_DIR` | Directory storing SQLite database and app data. | `/app/data` (in Docker) |
| `STAGING_DIR` | Temporary staging directory for downloads, uploads, and tagging. | `/app/staging` (in Docker) |
| `LIBRARY_DIR` | Organized `.flac` library root directory. | `/app/library` (in Docker) |
| `DATABASE_PATH` | Explicit path override for the SQLite database file. | `<DATA_DIR>/sonargate.sqlite` |

---

## 🛡️ How Deduplication & Upgrades Work

1. **Pre-Download Filtering (Telegram)**: Skips known `tg_{channel}_{id}` messages and tracks already matched in the ledger before downloading audio bytes, while still allowing potential **Hi-Res upgrades** (`>40%` larger files when your existing copy is `<24-bit`).
2. **Post-Download & Library Layers**:
   - **Tier 1 — Exact File**: `SHA-256` (`content_hash`)
   - **Tier 2 — Uncompressed Audio**: FLAC `STREAMINFO` `audio_md5` (catches identical audio even when tags, cover art, or compression levels differ)
   - **Tier 3 — Track Identity**: Validated `ISRC` (with title/duration guard) and normalized `(artist, album, title, duration)` matching
3. **Quality-Aware Resolution**: Higher `bits_per_sample` (e.g., `24-bit` over `16-bit`), then higher `sample_rate`, automatically replaces the lower-quality file safely without leaving orphans.

---

## 💻 Development Setup

Requires **Node.js 22.x+** (and optionally `fpcalc` / `ffmpeg` on `PATH` if testing AcoustID fingerprinting or ALAC `.m4a` conversion locally outside Docker).

```bash
# 1. Install workspace dependencies
npm install

# 2. Run frontend (Vite :5173) + backend (tsx :3000) in watch mode
npm run dev

# 3. Verify lint, types, and production bundles
npm run lint
npm run typecheck
npm run build

# 4. Run unified production server locally (requires .env)
npm run start
```

---

## ⚙️ CI/CD

- **CI ([`ci.yml`](.github/workflows/ci.yml))**: Runs `npm run lint` (`--max-warnings 0`), `npm run typecheck`, and `npm run build` on pushes and pull requests to `main`.
- **Docker Release ([`docker-publish.yml`](.github/workflows/docker-publish.yml))**: Builds, smoke-tests, and publishes multi-arch (`linux/amd64`, `linux/arm64`) images to GHCR when a `v*` tag is pushed.

---

## 🗺️ Roadmap

- [x] **System Stats Dashboard**: Real-time library size, queue, and scan progress tracking
- [x] **Stop Sync Button**: Abort long-running historical Telegram crawls
- [x] **Bulk Local Ingestion**: Multi-file and folder drag-and-drop uploads
- [x] **Zero-RAM Telegram Downloads**: Direct-to-disk streaming downloads
- [x] **Lossless Search Integration**: Asynchronous Flacapi search and download routing
- [x] **Library Back-Feed & Refresh**: Incremental scan, full refresh, and `.sonargate/manifest.jsonl` recovery
- [x] **Online Enrichment & AcoustID**: MusicBrainz metadata, Cover Art Archive, and `fpcalc` fingerprinting
- [x] **Quality-Aware Deduplication**: PCM MD5, ISRC, and automatic Hi-Res replacement
- [ ] **Multi-User Access**: Granular permissions for multiple librarians

---

## 📜 License & Contributing

Licensed under the **MIT License** — see [LICENSE](LICENSE).  
Contributions, bug reports, and pull requests are always welcome.
