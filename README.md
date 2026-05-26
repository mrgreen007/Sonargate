# 🛰️ Sonargate

**Sonargate** is a lightweight, self-hosted, monolithic audio ingestion gateway designed for high-fidelity media collectors. It automates the complex pipeline of discovering, validating, and organizing high-quality audio (FLAC) from Telegram channels and local uploads into a structured library optimized for streaming servers like **Navidrome**, **Airsonic**, or **Plex**.

---

## 🌟 Key Features

*   **⚡ High-Performance MTProto Ingestion**: Leverages `GramJS` to bypass standard Telegram Bot API limits (20MB), using **Zero-RAM streaming** to download multi-gigabyte files directly to disk.
*   **🔍 Lossless Catalog Search & Downloader**: Direct asynchronous search integration supporting **Apple Music**, **Spotify Web**, **Tidal**, and **Qobuz** with active provider status/health indicators and auto-ingest routing.
*   **📤 Bulk Local Uploads**: Enhanced local ingestion zone supporting **drag-and-drop for multiple files or entire folders** with real-time batch processing feedback.
*   **📂 Automated Library Organization**: Automatically parses FLAC tags to build a structured folder hierarchy: `/library/{Artist}/{Album}/{Track} - {Title}.flac`.
*   **🛡️ Multi-Tier Deduplication**: 
    *   **Tier 1**: Channel-qualified Telegram Message ID tracking (`tg_{channel}_{id}`) or upstream ISRC checking to prevent collisions across sources.
    *   **Tier 2**: SHA-256 Content Hashing to detect identical files even if they have different names or sources.
*   **🛠️ Interactive Management**: 
    *   **System Stats Dashboard**: Real-time grid showing total library size, ingestion progress, and system health metrics.
    *   **In-flight Progress Tracking**: Real-time percentage bars for active Telegram downloads and discovery feedback.
    *   **Self-Healing Ledger**: Automatically cleans up "ghost" records if files are manually deleted from the library.
    *   **Non-Blocking Startup**: Optimized background initialization ensures the UI and API are available instantly even during complex syncs.
*   **🛡️ Multi-Layer Security**: JWT-based authentication with `HttpOnly` cookies, strict `SameSite` policies, and confirmation guardrails for all critical system actions.
*   **🎨 Premium Branding**: Custom-designed visual identity with a modern favicon, high-fidelity polished dropdowns, and a consistent glassmorphic design system.
*   **💾 Hybrid Storage Optimized**: Built-in logic to handle cross-device transfers, allowing you to use a **fast SSD for staging/hashing** and a large **HDD or NAS for your permanent library**.

---

## 🏗️ Technical Architecture

Sonargate is designed as an **event-driven monolith** to minimize infrastructure overhead.

```mermaid
graph TD
    subgraph "External Sources"
        TG[Telegram Channels]
        LUP[Local Web Uploads]
        FA[Flacapi Search Upstreams]
    end

    subgraph "Sonargate Monolith"
        E[Express.js API]
        GS[GramJS Listener]
        Q[FastQ Processing Queue]
        D[SQLite Database]
        FS[Flacapi Poller Service]
    end

    subgraph "Host Filesystem"
        S[Staging Area]
        Lib[Organized Library]
    end

    TG -->|MTProto| GS
    LUP -->|Multipart| E
    FA -->|Search/Async Download| E
    GS -->|Download| S
    E -->|Upload| S
    FS -->|Fetch Completed FLAC| S
    S --> Q
    Q -->|Metadata & Hash| D
    Q -->|Validate & Move| Lib
```

---

## 🚀 Quick Start (Docker)

The recommended way to deploy Sonargate is via Docker Compose.

### 1. Requirements
*   **Docker** and **Docker Compose** (for production deployment)
*   **Node.js 22.x LTS** (for development and manual builds)

### 2. Environment Setup
Sonargate requires a few environment variables for security.
1.  Copy the example template:
    ```bash
    cp .env.example .env
    ```
2.  Open `.env` and provide a secure `JWT_SECRET`.
    *   *Note: Telegram `API_ID` and `API_HASH` are handled via the Web UI after first-run setup.*
3.  Configure `COOKIE_SECURE` based on your environment:
    *   Set to `true` (default) for production with HTTPS.
    *   Set to `false` if running without SSL for local testing.

### 3. Deployment (Docker)
Create a `docker-compose.yml`:

```yaml
services:
  sonargate:
    image: ghcr.io/mrgreen007/sonargate:latest
    container_name: sonargate
    ports:
      - "3000:3000"
    volumes:
      - ./data:/app/data
      - ./staging:/app/staging
      - ./library:/app/library
    environment:
      - NODE_ENV=production
      - COOKIE_SECURE=false
      - JWT_SECRET=your_secure_secret_here
    restart: unless-stopped
```

Run the stack:
```bash
docker-compose up -d
```

### 4. First-Run Setup
1.  Navigate to `http://localhost:3000`.
2.  Create your **Admin Account** via the bootstrapping screen.
3.  Log in and head to **Settings** to configure your Telegram API credentials.
4.  Authenticate via the **Telegram Integration** card (requires OTP).

---

## 📂 Volume Structure

| Volume | Description | Recommended Mount |
| :--- | :--- | :--- |
| `/app/data` | Stores SQLite database and persistent Telegram sessions. | Local SSD |
| `/app/staging` | Temporary space where files are validated before being moved. | Local SSD |
| `/app/library` | The final organized output. | Large HDD / NAS / Media Share |

---

### Development Setup
If you wish to contribute or build from source:

#### 1. Installation
Sonargate uses **npm workspaces**. You only need to run install at the root:
```bash
npm install
```

#### 2. Development Mode
Start both frontend (Vite) and backend (Nodemon) concurrently from the root:
```bash
npm run dev
```

#### 3. Production Build
To generate a production-ready bundle:
```bash
# 1. Build workspaces
npm run build

# 2. Start the unified production server (Ensure JWT_SECRET is in .env)
npm run start
```

---

## 🛠️ CI/CD & Quality Control

Sonargate implements a strict quality-first CI/CD pipeline using **GitHub Actions**:
- **Continuous Integration (`ci.yml`)**: Automatically triggers on pull requests to `main`. It enforces strict linting (`--max-warnings 0`), type checking, and production builds across the entire workspace.
- **Continuous Deployment (`docker-publish.yml`)**: Automatically builds and pushes a multi-stage Docker image to the **GitHub Container Registry (GHCR)** whenever a new version tag (e.g., `v1.0.0`) is pushed.

---


---

## 🗺️ Roadmap
- [ ] **Multi-user access**: Granular permissions for different librarians.
- [x] **System Stats Dashboard**: Real-time library metrics and health monitoring.
- [x] **Stop Sync Button**: Allow aborting long-running historical crawls.
- [x] **Bulk Local Ingestion**: Support for multiple file/folder drag-and-drop.
- [x] **Zero-RAM Ingestion**: Streaming binary downloads for high-fidelity audio.
- [x] **Upstream Lossless Music Search & Downloader**: Direct asynchronous lossless downloads from search providers (Apple Music, Spotify, Tidal, Qobuz).
- [ ] **Export Playlists**: Generate `.m3u` files from ingestion batches.
- [ ] **AcoustID Support**: Automatic fingerprinting for files without tags.

---

## 📜 License
This project is licensed under the **MIT License**. See [LICENSE](LICENSE) for details.

---

## 🤝 Contributing
Contributions are welcome! Please open an issue or submit a pull request for any bugs or feature requests.

Created with ❤️ by the Sonargate Team.
