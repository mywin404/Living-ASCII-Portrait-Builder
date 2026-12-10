# Living ASCII Portrait Builder

A privacy web application that transforms uploaded portrait photos into animated, interactive ASCII art with blinking eyes, cursor gaze tracking, flowing hair wind, and shareable expiring links.

Original photos are processed **entirely in your browser** and are never uploaded or stored on the server—only the generated ASCII matrix and animation metadata are persisted.

## Features

- **Client-Side ASCII Synthesis**: Converts `JPG`, `PNG`, and `WEBP` images (up to 10 MB) locally using HTML5 Canvas and MediaPipe Face Landmarker (`@mediapipe/tasks-vision`), with optional 3-point manual eye calibration and a brightness-based fallback when no face is detected.
- **Living Animations & Effects**:
  - **Eye Blink & Gaze**: Natural blinking and subtle pupil tracking toward the viewer's cursor.
  - **Hair Wind**: Directional breeze sway (`Breeze Right`, `Breeze Left`, `Calm`) with flyaway wisps.
  - **Camera Zoom**: Close-up eye reveal that pulls back into the full portrait.
  - **Visual Polish**: Bloom glow, animated film grain, drifting ASCII backdrop with dust motes, and optional light background removal.
- **Themes & Character Sets**:
  - Themes: **Cool Silver**, **True Color ASCII**, and **Amber Terminal**.
  - Ramps: **Classic Rich**, **Minimal Clean**, and **Ultra Dense**.
- **Private & Expiring Links**:
  - Configurable link expiration from **5 minutes** to **7 days**.
  - Optional **Passcode Protection** (hashed with `crypto.scrypt` and verified with timing-safe comparison).
  - **Burn After 1st View** mode to permanently delete a portrait immediately after it is viewed once.
  - Built-in **QR code** generation for mobile sharing.
- **Interactive Viewer (`/p/:id`)**:
  - Live theme switching, manual zoom (`+` / `-`), hair wind toggles, intro replay (`R`), PNG snapshot export (`S`), standalone offline HTML export, and fullscreen mode.
- **Hardened Backend**:
  - Helmet Content Security Policy, CORS, and tiered rate limiting (`express-rate-limit`).
  - Automatic background cleanup of expired portraits with `410 Gone` tombstone tracking.
  - `/health` endpoint and optional webhook error alerting.

## TechStack

- **Frontend**: Vanilla HTML, CSS, ES Modules, HTML5 Canvas, `@mediapipe/tasks-vision`, `qrcode-generator`
- **Backend**: Node.js (`>=18.0.0`), Express 4, `helmet`, `cors`, `express-rate-limit`, file-based JSON storage

## GettingStarted

### Prerequisites

- [Node.js](https://nodejs.org/) `>= 18.0.0`

### Installation & Running

```bash
git clone https://github.com/mywin404/Living-ASCII-Portrait-Builder.git
cd Living-ASCII-Portrait-Builder
npm install
```

Start the server:

```bash
# Production
npm start

# Development (auto-reload with Node watch mode)
npm run dev
```

Open `http://localhost:3000` in your browser.

## ProjectStructure

```
Living-ASCII-Portrait-Builder/
├── client/
│   ├── index.html          # Portrait builder & upload UI
│   ├── viewer.html         # Interactive portrait viewer & controls drawer
│   ├── styles.css          # Application & viewer styling
│   ├── ascii-generator.js  # Client-side Canvas + MediaPipe ASCII synthesis
│   ├── portrait-engine.js  # Real-time animation & rendering engine
│   ├── upload.js           # Form handling, eye calibration, QR & share flow
│   └── viewer.js           # Viewer state, passcode unlock, HUD & export logic
├── server/
│   ├── server.js           # Express app, security headers, rate limits & /health
│   ├── cleanup.js          # Periodic expired portrait cleanup job
│   ├── alerts.js           # Structured error logging & webhook alerting
│   ├── db/
│   │   └── store.js        # File-based portrait storage, scrypt passcodes & tombstones
│   └── routes/
│       └── portraits.js    # Portrait API & /p/:id viewer routes
├── LICENSE
└── package.json
```
