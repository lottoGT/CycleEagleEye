[繁體中文](README.md) | **English**

# CycleEagleEye

Road cycling group ride coordinator and 3D spectator room.

CycleEagleEye (CEE, pronounced like *see*) lets riders easily share their live location while on the road, so friends and family at home or work can follow the ride in 3D, check live roadside CCTV cameras, and cheer in chat — where rider replies fly across the screen as danmaku!

[![Spectator room highlight: the mobile 3D spectator room showing each rider's live speed and power, standings, the support van and the elevation profile (click to watch the V1 overview video)](docs/tutorial/media/v1-spectator.gif)](https://youtu.be/R3n94uPQCv4)

▶️ [Watch the V1 overview video (3:42, YouTube, Chinese narration with English subtitles)](https://youtu.be/R3n94uPQCv4) — demo data; satellite imagery EOX Sentinel-2 cloudless CC BY 4.0

- [I am a Rider: How to Connect →](#4-riders-how-to-connect)
- [I am a Host: Install & Launch →](#5-hosts-install--launch)
- [Tutorial Videos →](#3-tutorial-videos-zh-tw--en-subtitles)

---

## 2. Three Roles in 10 Seconds

> 🖼️ [Three-Role Overview Graphic in production] (planned path: `docs/tutorial/media/v1-roles.png`)

| Role | What you do | App / Software needed |
|---|---|---|
| **Host** | Run CycleEagleEye on your Mac, plan routes, create rides, share links | Yes (Mac `.dmg` app) |
| **Rider** | Open the invite link, report location via Garmin / Karoo, Traccar App, or phone browser | No Tailscale needed on your phone |
| **Spectator** | Open the watch link in any browser to follow the 3D ride, roadside CCTV, and chat | No login, no installation needed |

**Privacy & Ride-End Safeguards**: Location reporting stops automatically once the event end time (`endsAt`) is reached. Riders can hide the start and finish areas (300 m by default) and choose whether to share heart rate and power publicly.

---

## 3. Tutorial Videos (ZH-TW + EN Subtitles)

Each video is 1–4 minutes long. YouTube links will be added once published.

| # | Topic | Duration | Link |
|---|---|---:|---|
| **V1** | What is CycleEagleEye (Overview & 3D Spectator Room) | 3:42 | [YouTube](https://youtu.be/R3n94uPQCv4) |
| **V2** | Host: Install & Launch | 2:48 | (To be added after upload) |
| **V3** | Host: Password & Optional API Keys | 3:24 | (To be added after upload) |
| **V4** | Host: Create Events, Draw Routes & Share Links | 2:34 | [YouTube](https://youtu.be/lefQnYhlklY) |
| **V5** | Riders: Karoo / Garmin Bike Computers & Traccar Phone Tracking | 2:43 | [YouTube](https://youtu.be/Q_flrTu2iqc) |
| **V6** | Support Vehicles: Driver Location Sharing, Big Map & Chat | 2:08 | [YouTube](https://youtu.be/u2WOZMJ0yUs) |

---

## 4. Riders: How to Connect

> ▶️ [Watch the V5 rider connection tutorial (2:43, YouTube, Chinese narration with English subtitles)](https://youtu.be/Q_flrTu2iqc) — Karoo 0:40, Garmin 1:12, Traccar phone 1:55

Open the **Rider Invite Link** from the host, enter your name and a 4+ character recovery PIN (to restore your session if you switch phones or close the tab), choose your privacy toggles, agree to the ride rules, and pick a tracking device. **Riders do not need to install Tailscale.**

| Priority | Method | Why choose it |
|---:|---|---|
| **1 (Best)** | **Garmin / Karoo Bike Computer** | Full experience: built-in data field/dashboard, route/map integration, and live chat on your head unit |
| **2 (Best on Phone)** | **Traccar Client App** | Free app that keeps reporting reliably with your phone screen turned off |
| **3 (Temporary)** | **Mobile Web Browser** | Zero installation, but requires keeping your screen awake and the tab in the foreground |

<details>
<summary><b>Step-by-step setup by device (Garmin / Karoo / Traccar / Phone Browser)</b></summary>

1. **Garmin Edge** (Connect IQ data field named **CycleEagleEye**)
   - Supported devices (Connect IQ API 5.0+): Edge 540, 550, 840, 850, 1040, 1050, 1060, Explore 2 / 3 / 3 Plus, and Edge MTB (older Edge 530 / 830 / 1030 are not supported).
   - First time only: Install the **CycleEagleEye** data field from the Connect IQ Store button on the join page ([details in apps/garmin/README.md](apps/garmin/README.md)) and add it to a data screen or above your map page.
   - Each ride: Open **Garmin Connect App → Devices → Your Edge → Connect IQ Apps → CycleEagleEye → Settings** and enter the **6-digit pairing code** shown on the join page. Keep your phone with Bluetooth on during the ride.
2. **Hammerhead Karoo 3** (extension named **CycleEagleEye**)
   - First time only: If the host provides the APK, tap "Share to Hammerhead" on the join page and select the Hammerhead companion app over Wi-Fi (or sideload via USB `adb install`).
   - Each ride: Open **CycleEagleEye** on your Karoo and enter the **6-digit pairing code** from the join page; you can also share the route directly to Hammerhead for navigation.
   - Supports live rider map layer, combined dashboard, and chat field; the bike computer only displays chat—use the mobile web chat room to send messages ([details in apps/karoo/README.md](apps/karoo/README.md)).
3. **Traccar Client App (iOS / Android)**
   - Select "Traccar Client App" on the join page and open the 6-step setup guide: install the free app → tap the one-click config link (or copy server URL & device ID) → turn on tracking and grant "Always" background location → tap "Send location" to verify. Turn tracking off after the ride.
4. **Mobile Web Browser**
   - Choose "This phone's browser", allow location access, and keep the screen awake and the page in the foreground (reporting starts 30 minutes before the ride). Tap "Finish Ride" when done.

</details>

---

## 5. Hosts: Install & Launch

> 🎬 [V2 Host Install & Launch GIF in production] (planned path: `docs/tutorial/media/v2-install.gif`)

> 🖼️ [Architecture Diagram in production] (planned path: `docs/tutorial/media/v2-architecture.png`: Host Mac = server, Tailscale = secure public portal, Riders & Spectators = regular browser links)

Choose one of three ways to run CycleEagleEye:

| Option | Best for | Summary |
|---|---|---|
| **① Mac App Bundle (Recommended)** | Anyone who just wants to host a ride | Apple Silicon (M1+) Mac: download `.dmg` and drag to Applications. **No Node or Java setup required.** |
| **② Let an AI Agent Install It** | Users of Claude Code, Codex, Cursor, etc. | Paste one sentence to your AI assistant following [DEPLOY_WITH_AI.md](DEPLOY_WITH_AI.md) |
| **③ Build & Customize from Source** | Developers & DIY tinkerers | Clone the repo and run `安裝-Mac.command` (MIT licensed, forks welcome) |

Windows and Linux installers are **in progress**; currently only source scripts are available (**not yet tested on real hardware**).

### ① Mac App Bundle (Primary Flow)

Requirements: **Apple Silicon Mac (M1 or later)**, **macOS 13+** (tools required for recap videos target **macOS 15+**; macOS 13 and 14 have not been tested), 8 GB+ RAM, **2 GB+ free disk space** (~285 MB `.dmg` download, ~845 MB installed app; on first launch it also downloads the ~70 MB road network and ~8 MB of video tools). Intel Mac installers are in progress; use Option ③ for now.

1. Download `CycleEagleEye-<version>-arm64.dmg` (and `SHA256SUMS-<version>.txt`) from [Releases](https://github.com/<owner>/<repo>/releases/latest).
2. Open the `.dmg` and drag **CycleEagleEye** into the **Applications** folder, then eject the disk image.
3. Launch **CycleEagleEye** from Applications. On first launch, macOS Gatekeeper will block it — use **Open Anyway** below (only needed once).
4. On first launch, set your **Host Password** (required). Meanwhile, the app downloads the Taiwan BRouter road network (~68 MB, ~71 MB extracted) in the background with a progress bar at the bottom; route planning unlocks as soon as it finishes. It also downloads the **video tools** (FFmpeg and friends, ~8 MB) from the official npm registry — the installer does not contain FFmpeg. Recap videos unlock when that finishes; if you are offline it retries automatically, or press **重試 (Retry)** in Host Settings.
5. **Public URL (4-Step Guide)**: The setup page detects Tailscale and walks you through installing, signing in, and turning on the public URL with one click. On your very first use, Tailscale prompts you to click **Enable** on their website. **Riders and spectators do not need Tailscale on their phones — only the host computer does.**

![Public URL 4-Step Guide: First-time approval on Tailscale website](docs/tutorial/media/funnel-guide-approve.png)

![Public URL 4-Step Guide: Completed with demo-mac.example.ts.net example URL](docs/tutorial/media/funnel-guide-done.png)

While the app is open, the server keeps running. Closing the window minimizes it to the menu bar wheel icon; choose **Quit** from the menu bar icon to shut down the server. User data is stored in `~/Library/Application Support/CycleEagleEye/`.

#### First Launch Blocked by macOS: "Open Anyway"

Because this is a free open-source personal project without a paid Apple Developer signature/notarization, macOS shows `"CycleEagleEye" cannot be opened` or `Apple could not verify…` on the first run. It is not malware — **never** disable Gatekeeper globally.

1. Click **Done** (do **not** click Move to Trash).
2. Open **Apple menu → System Settings → Privacy & Security** and scroll down to **Security**.
3. Click **Open Anyway** next to CycleEagleEye and enter your Mac login password (available for ~1 hour after being blocked). After that, double-clicking works normally.

<details>
<summary><b>Verify SHA-256 checksum (optional)</b></summary>

Download `SHA256SUMS-<version>.txt` into the same folder as the `.dmg` and run:

```bash
cd ~/Downloads
shasum -a 256 -c SHA256SUMS-<version>.txt   # Expect "…dmg: OK"
```

</details>

### ② Let an AI Agent Install It

Paste this prompt into an AI coding assistant with terminal access (Claude Code, Codex, Cursor, etc.):

> Please install CycleEagleEye by following DEPLOY_WITH_AI.md in https://github.com/<owner>/<repo>

The agent will follow [DEPLOY_WITH_AI.md](DEPLOY_WITH_AI.md) to verify your Mac, download the release, check `SHA256SUMS`, copy the app to `/Applications`, and guide you through setup. The instructions forbid disabling Gatekeeper or signing into Tailscale on your behalf.

### ③ Build & Customize from Source (MIT / DIY Welcome)

CycleEagleEye is licensed under the [MIT License](LICENSE). **You are welcome to clone or fork it** into your own running, rowing, or hiking tracker — see [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines.

<details>
<summary><b>Source installation (Mac wizard / downloaded components / Linux & Windows)</b></summary>

#### Requirements (Source Install)
- **Mac** (macOS 15 Sequoia+, Apple Silicon or Intel; only tested on macOS).
- 8 GB+ RAM (16 GB recommended for local recap video rendering), **6 GB+ free disk space** (+1 GB if installing local Taiwan OSM).
- Administrator account (for Homebrew, Node 24, Java 21, Tailscale).

#### Mac: Double-click `安裝-Mac.command`
1. Download ZIP or `git clone https://github.com/<owner>/<repo>.git` into a permanent folder (do not move it after setup).
2. Double-click `安裝-Mac.command` (or run `bash 安裝-Mac.command` in Terminal).
3. The 11-step interactive wizard explains each step and skips completed ones. Preview without installing via:

```bash
bash 安裝-Mac.command --dry-run
bash 安裝-Mac.command --dry-run --assume-missing
```

This creates `CycleEagleEye Dev.app` (separate from the `.dmg` `CycleEagleEye.app`, though both default to port 3300 — do not run both at the same time).

#### What Gets Downloaded (Measured on Apple Silicon Mac)

| Component | Purpose | Size |
|---|---|---|
| [Homebrew](https://brew.sh) | macOS package manager | ~0.5–1 GB (incl. Xcode CLT, approx.) |
| Node.js 24+ (`brew install node`) | Server runtime & web build | ~100–200 MB (approx.; Node 77 MB) |
| Java 21 (`brew install openjdk@21`) | BRouter routing engine | 333 MB (with dependencies) |
| [Tailscale](https://tailscale.com) (`brew install --cask tailscale-app`) | HTTPS public URL (Funnel) | 75 MB |
| npm packages (`npm ci`) | App, map, 3D & video dependencies | 485 MB |
| Electron | Host desktop app | 259 MB |
| BRouter & Taiwan road network (`npm run brouter:setup`) | Snap routes onto roads | 70 MB |
| Built web assets (`npm run build`) | Host, rider & spectator UI | 13 MB |
| (Optional) osmium-tool + local Taiwan OSM (`npm run osm:setup`) | Faster local 3D map queries for long rides | 730 MB (314 MB PBF + 416 MB SQLite) |

#### Linux & Windows (Installers in progress; scripts untested)
- **Linux (Ubuntu/Debian)**: `bash scripts/install/install-linux.sh` (supports `--dry-run`). **Not yet tested on real hardware.**
- **Windows**: Install WSL2 Ubuntu (`wsl --install` in admin PowerShell), then follow the Linux script inside Ubuntu (WSLg required for the desktop window, or run `npm start` and open `http://localhost:3300`). **Not yet tested.**

</details>

### Updating, Uninstalling & External Drives

- **Updating (installer version)**: When a new version is available, a notice appears at the top of the host pages. Click "Update now" and the app downloads it, checks its signature, installs it and reopens. If the new version cannot start, the old one is restored automatically. You cannot update while a ride is live or starts within 30 minutes, or while a recap video is being made. You can also check manually from the app menu, or turn off automatic checks on the Settings page. If the app is in a folder it cannot write to, the new `.dmg` opens instead: quit the app, then drag the new one into Applications. Your data and settings are kept.
- **Updating (source version)**: Run `git pull` in the folder, then run `安裝-Mac.command` again.

<details>
<summary><b>How to Uninstall (back up data first, move to Trash)</b></summary>

**App Bundle (`.dmg`)**:
1. Quit from the menu bar wheel icon.
2. **Back up first**: Open `~/Library/Application Support/CycleEagleEye` in Finder (`⇧⌘G`) and copy `.env` and `data/*.sqlite`.
3. Drag **CycleEagleEye** from Applications to the Trash.
4. Drag `~/Library/Application Support/CycleEagleEye` (contains `.env`, `data/`, 71 MB road network, and any updated `video-pack/` downloads) to the Trash.
5. Optionally remove `~/Library/Logs/CycleEagleEye` and matching `com.cycleeagleeye.desktop` entries (or legacy `Cycle God's Eye Live` / `com.cyclegodseye.desktop` from before 2026-12-07) in `~/Library/Caches`, `HTTPStorages`, `Preferences`, and `Saved Application State`.

**Source Install**: Double-click `移除-Mac.command` (or `bash 移除-Mac.command --dry-run`). It backs up `.env`, databases, and videos to a zip in Downloads, checks `data/install-manifest.txt` so it only asks about tools installed by the wizard (keeping existing tools by default), and moves the folder to the Trash.

You can also ask an AI agent to follow Section D of [DEPLOY_WITH_AI.md](DEPLOY_WITH_AI.md).

</details>

<details>
<summary><b>Can I install or store files on an external drive?</b></summary>

- **App & database**: The `.dmg` bundle stores its runtime data in `~/Library/Application Support/CycleEagleEye/` on the internal drive. Source installs can live on an **APFS** (or Mac OS Extended) external drive (exFAT/FAT/NTFS lack symlink support and will be rejected; do not unplug during a ride and disable drive sleep).
- **Recap videos**: Both `.dmg` and source installs let you save rendered recap MP4s to an external drive via **"選擇資料夾…" (Choose Folder)** in Host Settings (see Section 7).

</details>

### FAQ

1. **Does it cost anything?**
   CycleEagleEye is free and MIT-licensed. Tailscale's free Personal plan includes Tailscale Funnel. All external API keys (maps, weather, traffic CCTV, Strava) are **optional** (Cesium Community, CWA, TDX basic tier, and Strava personal apps all offer free tiers; Google Map Tiles API offers 1,000 free root requests/month with a billing account). Remotion for recap videos is free for individuals, companies up to 3 people, and non-profits.
2. **Does my computer have to stay on?**
   Yes, during an active ride. The desktop app automatically prevents Mac sleep while running and stays active in the menu bar even if you close the window.
3. **Can outsiders see files on my computer?**
   No. The packaged app listens only on `127.0.0.1` by default, Tailscale Funnel forwards only the CycleEagleEye web port, and `/host/setup` plus all API key endpoints are strictly restricted to localhost (returning 403 over external URLs).
4. **What if I forget the host password (`ADMIN_PASSCODE`)?**
   - **Desktop app (`.dmg` or `npm run app`)**: Open **CycleEagleEye → 重設主辦人密碼… (Reset Host Password…)** from the top app menu (also available in the menu bar wheel menu and on error status pages), enter the new password twice (at least 8 characters), and confirm. The app atomically updates `.env` and restarts the server so existing host sessions expire. If the app is attached to an external server, it leaves files untouched and asks you to edit that server's `.env` instead. Advanced users can also choose **打開設定檔所在資料夾 (Open Config Folder)** from the menu or status page to reveal `.env` in Finder.
   - **Terminal / npm (`npm start` / `npm run dev`)**: Edit `ADMIN_PASSCODE=` in `.env` at the repository root on the host machine (at least 8 characters, no `"` or `\`), save, and restart the server.

---

## 6. Hosts: Password & Optional API Keys

> 🎬 [V3 Password & API Keys GIF in production] (planned path: `docs/tutorial/media/v3-setup.gif`)

> 🖼️ [With vs. Without API Keys Comparison in production] (planned path: `docs/tutorial/media/v3-compare.png`)

On first launch, you will create a **Host Password** (at least 8 characters, no `"` or `\`).

All API keys are **optional** and configured via cards on the Setup page — no manual `.env` editing required. Each card explains what changes with/without the key and links directly to the signup page. Click Save → **Restart Now** → log back in with your Host Password. Saved secrets stay in local `.env` and are never sent back to the browser.

| Setup Card | Without key (graceful fallback) | With key | Signup URL (built into Setup page) |
|---|---|---|---|
| **Host Password** (`ADMIN_PASSCODE`, required) | Cannot create events | Create events, draw routes, manage riders | Self-chosen (min 8 chars) |
| **Cesium ion Token** (`CESIUM_ION_TOKEN`) | Flat globe without elevation | 3D mountain terrain & climb relief | <https://ion.cesium.com/signup/> |
| **Google Maps Key** (`GOOGLE_MAPS_API_KEY`) | Standard satellite / 2D maps | Photorealistic 3D Tiles buildings & terrain | <https://console.cloud.google.com/google/maps-apis/> |
| **CWA Weather Key** (`CWA_API_KEY`) | Open-Meteo hourly forecast only | Live observations from CWA stations within 5 km | <https://opendata.cwa.gov.tw/userLogin> |
| **TDX Client ID & Secret** (`TDX_CLIENT_ID`, `TDX_CLIENT_SECRET`) | Highway & provincial road CCTVs only | Adds city intersection CCTV cameras | <https://tdx.transportdata.tw/register> |
| **Strava Client ID & Secret** (`STRAVA_CLIENT_ID`, `STRAVA_CLIENT_SECRET`) | Draw on 2D map or upload GPX/TCX/FIT | One-click Strava route import (requires Strava subscription to export routes) | <https://www.strava.com/settings/api> |

<details>
<summary><b>Other optional Setup fields (Garmin Store URL & Port)</b></summary>

- **Garmin Store URL** (`GARMIN_STORE_URL`): When set, displays the Garmin Connect IQ install option on the rider join page.
- **Server Port** (`PORT`): Defaults to `3300`.

</details>

---

## 7. Hosts: Events, Routes, Sharing Links & Recap Videos

> ▶️ [Watch the V4 host tutorial (2:34, YouTube, Chinese narration with English subtitles)](https://youtu.be/lefQnYhlklY) — draw a route 0:37, create the event 1:17, share links 1:31

![Event page share links: the rider invite and spectator links already use the public URL, with support vehicles below (demo URL)](docs/tutorial/media/v4-share-links.png)

1. **Plan a Route**: Click points on the 2D editor (BRouter snaps along roads), upload GPX / TCX / FIT, or import from Strava.
2. **Create an Event**: Set date/time, meetup point, ride rules, and attach the route.
3. **Share Links**: Once the public URL is enabled, the **Rider Invite Link** and **Spectator Watch Link** automatically switch to your Tailscale HTTPS address with copy and QR code buttons.

### Which Link Should You Share?

When the public URL is enabled, your computer gets a root host address (for example, `https://your-mac.example.ts.net`). **Do not share this root host URL directly with riders or spectators**:

- **For riders**: Share the **Rider Invite Link** (`/join/…`) from the event detail page so riders can join and report GPS telemetry.
- **For support-vehicle drivers**: Share each vehicle's invite link from the Support Vehicles panel (see the [V6 support vehicle tutorial](https://youtu.be/u2WOZMJ0yUs)).
- **For spectators**: Share the **Spectator Watch Link** (`/watch/…`) from the event detail page for the live 3D watch room.
- **For host login**: Open `http://127.0.0.1:3300/host` on the host computer, or `<public-url>/host` (for example, `https://your-mac.example.ts.net/host`) from another computer or phone.

### Post-Ride Recap Videos

![Painted post-ride recap video demo frame showing demo cyclists with name and live power tags on the road, roadside cheer crowds holding "轉個彎就到了" and "Allez!" signs, a barking stray dog, Taiwanese townhouses with rooftop tin additions, water tanks, single-character shop signs, parked scooters, power poles, a glowing neon betel nut stand, coastal aquaculture ponds, wind turbines, and distant hillside tea rows](docs/tutorial/media/recap-painted-showcase.png)

*Painted-style recap video demo frame (purely synthetic demo data; rendered videos are 1080×1920 vertical): automatically combines riders and live power tags, roadside cheer crowds, Taiwanese streetscapes and neon betel nut stands, coastal fish ponds and wind turbines, hillside tea rows, and roadside animals.*

- **Video templates built into the Mac app**: the `.dmg` includes the video pack (pre-bundled templates and headless Chrome), so you do not need to install Chrome or ffmpeg yourself. **FFmpeg and the other video tools are not in the installer**: on first launch the app downloads a pinned version (~8 MB) from the official npm registry, verifies its checksum, and recap videos become available. Host Settings and the event page show progress, or the failure reason with a retry button. Apple Silicon Mac only; the recap video tools target **macOS 15+**, and macOS 13/14 have not been tested. When newer pack releases become available, update from Host Settings via **"下載更新版套件" (Download Updated Pack)**.
- **Consistent Built-in Styles**: Provides two fixed vertical (1080×1920) styles — **3D Map (`map3d`)** and **Painted (`cute`)** — using pre-bundled templates and tools so output is consistent across machines.
- **Remotion License**: Video generation uses Remotion, which is **free for individuals, companies up to 3 people, and non-profits**; larger commercial teams should review [remotion.dev/license](https://www.remotion.dev/license).
- **Custom Storage Folder (External Drives Supported)**: Pick a mounted external drive or click **"選擇資料夾…" (Choose Folder)** in Host Settings to store videos outside your internal drive.
- **Automatic Overpass Retry**: If public Overpass servers are busy or rate-limited, CycleEagleEye rotates through fallback endpoints and automatically queues background retries (`waiting_map`), resuming video generation once map data is complete.

![Host Event Detail: Automatic retry while waiting for Overpass map data](docs/tutorial/media/recap-waiting-map.png)

---

## 8. Advanced & Developers

<details>
<summary><b>Manual Setup & All npm Scripts (package.json)</b></summary>

Requires Node.js 24+ and JDK 21 (for BRouter).

```bash
npm install
cp .env.example .env      # Set at least ADMIN_PASSCODE
npm run brouter:setup     # First time: download BRouter & Taiwan segments to data/brouter/
npm run brouter:start     # Start BRouter (127.0.0.1:17777)
npm run dev               # Dev mode: server (3300) + web (5173)
```

Production & developer commands:

```bash
npm run dev:server        # Server only
npm run dev:web           # Web only
npm run build             # Build web assets to apps/web/dist
npm start                 # Production server on port 3300 (API + dist)
tailscale funnel 3300     # Expose local server via Tailscale Funnel
npm run app               # Launch dev Electron desktop app
npm run app:dev           # Same with CGEL_DESKTOP_DEV=1
npm run typecheck         # TypeScript check across shared, server, web, video, desktop
npm test                  # Run full Vitest suite
npm run test:watch        # Vitest watch mode
npm run demo:ride         # Run simulated demo ride script
npm run package:mac       # Build Mac .dmg bundle (requires JDK 21 jlink)
npm run release:mac       # Build .dmg, SHA256SUMS & draft release command
npm run pack:video        # Build Video Pack zip & .sha256
```

</details>

<details>
<summary><b>Environment Variables (.env.example & apps/server/src/config.ts)</b></summary>

| Variable | Default / Description |
|---|---|
| `ADMIN_PASSCODE` | **Required**. Host login password (min 8 chars, no `"` or `\`) |
| `PORT` | `3300`. HTTP & WebSocket port |
| `HOST` | `0.0.0.0` (`127.0.0.1` by default in packaged Mac app) |
| `BROUTER_URL` | `http://127.0.0.1:17777`. BRouter endpoint |
| `OSM_LOCAL` / `OSM_LOCAL_DB` | `auto` (set `off` to disable) / `data/osm/taiwan.sqlite` |
| `OVERPASS_ENDPOINTS` | Comma/space-separated Overpass endpoints (defaults to 3 built-in mirrors) |
| `GOOGLE_MAPS_API_KEY` | Google Map Tiles API key (Photorealistic 3D Tiles) |
| `CESIUM_ION_TOKEN` | Cesium ion token (3D World Terrain) |
| `CWA_API_KEY` | Taiwan CWA open weather API key |
| `TDX_CLIENT_ID` / `TDX_CLIENT_SECRET` | TDX transport API credentials (city intersection CCTVs) |
| `STRAVA_CLIENT_ID` / `STRAVA_CLIENT_SECRET` | Strava API credentials for route import |
| `KAROO_APK_PATH` | `data/karoo/cgel-karoo.apk`. Optional APK served at `/downloads/cgel-karoo.apk` |
| `GARMIN_STORE_URL` | Connect IQ Store page URL for the Garmin data field |
| `RECAP_VIDEO_ENABLED` | Set to `1` in source/local mode (packaged mode defaults to `1` when the bundled pack is valid, degrading to `0` otherwise) |
| `RECAP_CHROME_PATH` / `FFMPEG_PATH` | Chrome & ffmpeg paths for local recap rendering (`/opt/homebrew/bin/ffmpeg`) |
| `RECAP_VIDEO_BASE_URL` / `RECAP_VIDEO_NICE` | Recap capture URL (`http://127.0.0.1:<PORT>`) / process `nice` priority (`10`) |
| `DATA_DIR` / `CGEL_ENV_FILE` | Data directory (`data/`) / custom `.env` path |
| `VIDEO_PACK_DIR` / `VIDEO_PACK_BUNDLED_DIR` / `VIDEO_PACK_URL` | User-downloaded Video Pack dir / bundled read-only Video Pack dir / download URL override |
| `VIDEO_TOOLS_DIR` | Where the video tools (FFmpeg etc.) are downloaded (the desktop app sets it to `video-tools/` under userData). The download source and version are hard-coded |

(Internal desktop/packaged runtime variables: `CGEL_APP_ROOT`, `CGEL_WEB_DIST`, `CGEL_ENV_EXAMPLE`, `CGEL_SUPERVISED`, `CGEL_PACKAGED`, `CGEL_BROUTER_SETUP_FILE`.)

</details>

<details>
<summary><b>Local Taiwan OSM Database (Optional, Recommended for Long Routes)</b></summary>

For routes over 90 km or faster 3D recap generation without relying on public Overpass servers:

```bash
brew install osmium-tool            # Once (no Java or Docker needed)
npm run osm:setup                   # Download Geofabrik Taiwan PBF (~314 MB) & build SQLite (~416 MB)
npm run osm:setup -- --update       # Re-download and rebuild
npm run osm:setup -- --rebuild      # Rebuild SQLite without re-downloading
```

</details>

<details>
<summary><b>Repository Structure & Module Docs</b></summary>

| Directory | Contents | Docs |
|---|---|---|
| `packages/shared` | Data contracts (Zod schemas, API paths) & pure calculations | [CLAUDE.md](CLAUDE.md) |
| `apps/server` | Node backend (Hono, WebSocket, `node:sqlite`) | [CLAUDE.md](CLAUDE.md) |
| `apps/web` | Frontend (Vite, React, CesiumJS, Leaflet) | [CLAUDE.md](CLAUDE.md) |
| `apps/video` | Recap & tutorial video Remotion templates | [package.json](apps/video/package.json) |
| `apps/desktop` | Host Electron desktop app & Mac packaging config | [apps/desktop/README.md](apps/desktop/README.md) |
| `apps/karoo` | Hammerhead Karoo 3 extension (Kotlin) | [apps/karoo/README.md](apps/karoo/README.md) |
| `apps/garmin` | Garmin Edge Connect IQ data field (Monkey C) | [apps/garmin/README.md](apps/garmin/README.md) |
| `scripts` | Install/uninstall wizards, BRouter, OSM, packaging & release scripts | [CONTRIBUTING.md](CONTRIBUTING.md) |

</details>

---

## 9. License & Third-Party Notices

- **Project Code**: [MIT License](LICENSE). Portions adapted from [gods-eye-view](https://github.com/bilawalsidhu/gods-eye-view) (MIT; see [LICENSE.gods-eye-view](LICENSE.gods-eye-view)).
- **Third-Party Notices**: Full inventory and license notices for bundled packages and runtimes are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) (also included in `Contents/Resources/licenses/` inside the Mac app bundle).
- **Security**: Please do not report security vulnerabilities in public issues. See [SECURITY.md](SECURITY.md) for private reporting and security design details.
- **Remotion (Recap Video Engine)**: [Remotion](https://www.remotion.dev) is source-available under a custom license (not open-source). Free for individuals, companies with up to 3 people, and non-profits (including commercial use); companies with 4+ people require a [Company License](https://www.remotion.dev/license).
- **Google Photorealistic 3D Tiles**: For interactive live 3D viewing in the web app only. Per Google Map Tiles API terms, map tiles may not be exported or recorded into recap videos.
- **Poly Haven**: Realistic sunset recap assets are sourced from [Poly Haven](https://polyhaven.com) (CC0 1.0 Public Domain) and fetched locally via `npm run fetch:polyhaven -w @cgel/video` (not committed to git).
- **EOX Sentinel-2 cloudless**: Satellite imagery layer used in no-Google-key mode and tutorial media under CC BY 4.0.
- **OpenStreetMap**: Roadside POI and Taiwan road network data © OpenStreetMap contributors (ODbL 1.0).
- **Tutorial Background Music**: `Music: "Limit 70" by Kevin MacLeod (CC0 1.0)` (license verification recorded in [apps/video/src/tutorial/MUSIC_CREDITS.md](apps/video/src/tutorial/MUSIC_CREDITS.md)).
