# Project Architectural Context: Sonargate

## 1. Product Vision
Sonargate is a lightweight, self-hosted, monolithic web application functioning as an automated ingestion gateway for digital audio (specifically `.flac` files). It provides a unified pipeline to ingest media from dynamic Telegram channels and local web uploads. The system automatically validates file integrity, deduplicates entries to prevent re-downloading, and moves the validated media into a structured library directory for downstream consumption by streaming servers like Navidrome.

## 2. Architectural Pattern & Tech Stack
* **Architecture:** Monolithic Event-Driven application running as a single Node.js process. The frontend is bundled and served statically by the backend to keep it a single container.
* **Backend Framework:** Node.js using Express (or Fastify) for the REST API and static file serving.
* **Concurrency & Queuing:** An internal, memory-efficient worker queue (e.g., standard Node `EventEmitter` or a lightweight library like `BullMQ` without requiring external Redis if possible, or `fastq`) to handle background processing without blocking the API event loop.
* **Telegram Integration:** `GramJS`, the premier TypeScript implementation of the MTProto protocol, bypassing standard Telegram Bot API file size limits (20MB+).
* **Database:** Embedded SQLite (e.g., using `better-sqlite3` for synchronous, high-performance local queries) for maintaining configuration states and the ingestion ledger.
* **Frontend:** Single Page Application (SPA) built with React and Vite.

## 3. Core Workflows & Pipelines
### A. UI-Driven MTProto Authentication
* Users configure Telegram via a React UI modal (no CLI required).
* **Flow:** Input `API_ID` & `API_HASH` -> Submit Phone Number -> Receive OTP on Telegram app -> Enter OTP in UI -> GramJS generates a permanent MTProto string session (or saves the state to the SQLite DB / a local `.session` file).
* Subsequent container restarts automatically reuse this session to reconnect the background listener without user intervention.

### B. Ingestion & Deduplication
* **Telegram:** GramJS background listeners monitor user-selected channels. Upon a `NewMessage` event containing a `.flac` document, the system checks the SQLite ledger for the Telegram `message_id`. If it exists, the event is ignored. If not, the file is chunk-downloaded to `/staging/`.
* **Local Web Uploads:** The React UI provides a drag-and-drop zone with chunked background uploading. Upon completion in `/staging/`, the Node backend calculates a file hash (e.g., MD5/SHA256 via Node's native `crypto` module). If the hash exists in the ledger, the file is deleted as a duplicate.

### C. The Processing Engine (Internal Queue)
Once a file lands in `/staging/` and passes the deduplication check, a job object is pushed to the internal worker queue. The worker executes:
1. **Validation:** Verifies file integrity (e.g., checking for valid FLAC headers using a native library like `music-metadata` or spawning a lightweight `flac -t` child process).
2. **Tag Processing:** Reads basic existing metadata (Artist, Album, Title).
3. **Organization:** Moves the file from `/staging/` to `/library/{Artist}/{Album}/{Title}.flac` using Node's `fs.promises`.
4. **Ledger Update:** Writes a final record to SQLite marking the job as `COMPLETED`.

## 4. Data Schema (SQLite)
* **Table: `ledger`**
    * `id` (Primary Key, UUID/Integer)
    * `source_type` (String/Enum: 'TELEGRAM', 'LOCAL')
    * `source_reference` (String: Telegram Message ID or Local File Hash)
    * `original_filename` (String)
    * `final_path` (String)
    * `status` (String/Enum: 'PENDING', 'COMPLETED', 'FAILED')
    * `error_reason` (String, nullable)
    * `created_at` (Timestamp)
* **Table: `telegram_configs`**
    * `id` (Primary Key)
    * `api_id` (String)
    * `api_hash` (String)
    * `active_channels` (JSON string mapping to Channel IDs)

## 5. Storage & Volume Mapping
The application is stateful but container-friendly, relying strictly on three directory paths mapped from the host:
* `/app/data/`: Persistent application state. Holds `sqlite.db` and the GramJS session data.
* `/staging/`: Temporary scratch space. Requires fast Read/Write/Delete operations for downloading and validation.
* `/library/`: The final, organized destination. The Node application requires Write access; downstream media servers will mount this exact host directory as Read-Only.

## 6. UI/UX Specifications
* **Dashboard:** Features a real-time activity stream polling the Node backend (or using Server-Sent Events/WebSockets) for queue status (e.g., "[Downloading] track.flac", "[Moving] track.flac"). Includes a global drag-and-drop overlay for local file uploads.
* **Sources Grid:** Visual cards representing active integrations. Includes an "Add Telegram Source" card that triggers the React MTProto setup modal.
* **Ledger View:** A data table displaying historical jobs, statuses, and paths, with the ability to view error reasons and trigger a backend API route to retry failed ingestion jobs.

## 7. Deployment Constraints
* The application must be specifically designed for a standard home Docker setup (no K3s or Kubernetes manifests required).
* The Frontend Vite build must be output to a `dist` folder that the Express backend serves directly.
* The entire stack (Frontend + Backend + SQLite) must be containerized into a single `Dockerfile`.
* Deployment is orchestrated using a single, clean `docker-compose.yml` file defining the service and mapping the three required volumes (`/app/data`, `/staging`, `/library`) directly to the host system.

## 8. Configurable Rules Engine (Processing & Output)
The system must not hardcode the organization paths or validation strictness. These must be configurable globally (or per source) via the React UI and stored in the SQLite database.

### A. Processing Rules (Validation & Tagging)
The UI must provide a "Processing Settings" page where users define how the worker handles edge cases:
* **Missing Metadata Action:** What happens if a FLAC file has no embedded tags?
    * *Option 1:* "Quarantine" (Move to `/library/Unknown/` and flag in ledger).
    * *Option 2:* "Reject" (Delete file, mark as `FAILED` in ledger).
    * *Option 3:* "Use Filename" (Attempt to parse `Artist - Title.flac` using a regex fallback).
* **Audio Validation Strictness:** * *Strict:* Reject if the `music-metadata` library detects a corrupted header or fake FLAC (e.g., an MP3 renamed to .flac).
    * *Lenient:* Accept as long as the file is readable.

### B. Output Rules (Naming Conventions)
The system must use a dynamic template engine for file moving, configurable in the UI.
* **Path Template String:** Users can define their exact folder structure using variables. 
    * *Default Example:* `/library/{{artist}}/{{album}}/{{track}} - {{title}}.flac`
    * *Alternative Example:* `/library/{{genre}}/{{artist}} - {{title}}.flac`
* **Sanitization:** The Node.js worker must automatically sanitize tags before creating folders (e.g., replacing `/`, `\`, `:`, `*`, `?`, `"`, `<`, `>`, `|` with underscores or spaces) to prevent filesystem errors.

### C. Schema Updates for Rules
* **Table: `system_settings`** (Key-Value store)
    * `key` (String, PK) - e.g., `output_template`, `missing_tag_action`, `validation_mode`
    * `value` (String) - e.g., `/library/{{artist}}/{{album}}/{{title}}.flac`, `quarantine`, `strict`

## 9. Security & Authentication
The application must be completely secured behind a login screen. There is no public registration or signup flow.

### A. First-Run Bootstrapping
* On startup, the Node.js backend must check if any users exist in the database.
* If 0 users exist, the API locks down and signals the React frontend to display a "First-Run Setup" screen to create the initial Admin account.
* Once the first user is created, the setup route is disabled, and the standard Login screen takes over.

### B. Authentication Strategy
* Passwords must be hashed using `bcrypt` before saving to SQLite.
* Sessions are managed via JWT (JSON Web Tokens). Upon successful login, the backend sets an `HttpOnly`, `SameSite=Strict` cookie containing the JWT. The React frontend relies on this cookie for all authenticated API requests.
* All API routes (except `/api/login` and `/api/setup`) must be protected by an authentication middleware.

### C. Schema Updates for Auth
* **Table: `users`**
    * `id` (Primary Key, UUID)
    * `username` (String, Unique)
    * `password_hash` (String)
    * `role` (String/Enum: 'ADMIN', 'USER')
    * `created_at` (Timestamp)