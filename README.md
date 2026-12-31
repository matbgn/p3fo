<div align="center">
  <img src="public/P3Fo_Logo.svg" alt="P3Fo Logo" width="200" />
</div>

# P3Fo ("P-Fo") – short for Plan, Program, Project, and Focus on what matters

A comprehensive productivity and team-management tool built with React, TypeScript, and an optional Node.js backend. P3Fo supports **dual-mode persistence** — run it as a pure static SPA with browser storage, or deploy it with a server for SQLite/PostgreSQL persistence and real-time collaboration.

---

## 🧠 Built for Executive Function

P3Fo isn't just another task manager. It's designed as an **executive-function prosthetic** — a reliable bridge between *knowing* what matters and actually *doing* it.

If you've ever known exactly what you should work on but couldn't start, lost the thread between intention and execution, or found that traditional productivity tools feel useful for a week and then get abandoned — P3Fo was built with you in mind.

In short, **P3Fo is a tool to unload burden**: it carries as much of the executive overhead as possible — deciding, starting, remembering, and closing — so your energy can go into the work itself. Its main design goal is to **support task achievement**, not to measure or judge how much you do.

People with ADHD traits, burnout, depression, anxiety, perfectionism, or simply overloaded executive functions don't need more willpower. They need **systems that make the right action happen by default**, so those abilities are needed as little as possible. P3Fo addresses this across eight dimensions:

### The Eight Dimensions

| # | Dimension | What P3Fo does |
|---|-----------|----------------|
| **1** | **Decision reduction** — "What should I do next?" in one click, not ten | The prioritization engine ranks your tasks, the storyboard shows them in execution order, and the first card *is* your next action. A proactive prompt on first load surfaces it — no decision paralysis. |
| **2** | **Decomposition that feels natural** — vague projects become concrete actions | Tasks are sized with a Fibonacci difficulty scale capped at 8 hours. Anything bigger implicitly needs splitting. The hierarchy, Flow sub-view, and auto-completion cascade make decomposition the path of least resistance — not a chore. |
| **3** | **Protection against task switching** — make switching slightly painful | An enforced WIP limit (default 5/person) prevents context-switching overload. Starting a new task while another is in progress prompts "continue or explicitly abandon?" — friction where it matters, configurable for teams that don't need it. |
| **4** | **Completion rituals** — because most people have a closing problem, not a starting problem | Task templates scaffold common workflows as a parent task with pre-defined children (tests pass, docs updated, stakeholders informed...). The auto-completion cascade ensures the parent can't close until every step is done. The template *is* the ritual. |
| **5** | **Consistency over intensity** — track showing up, not just output | A contribution-style heatmap with three levels: **blue** (you started a task, even without a focus technique), **green** (you used Pomodoro or Traveler technique), **gold** (you worked on something impactful). An exponential moving average score — inspired by habit trackers algorithm means a few missed days gently lower your score instead of snapping a streak to zero. *Showing up at any level keeps your momentum.* |
| **6** | **Communication triggers** — because communication failures sink careers, not productivity failures | Cards age visually (dust, cobwebs) when left idle. When a card crosses an aging threshold, the notification center proactively asks: *"This card is aging — act on it, ask for support, or drop it?"* Blocked tasks trigger escalation prompts. The tool watches your back when you forget. |
| **7** | **Mood-aware task selection** — ACT translated into tooling | After a period of inaction, P3Fo asks how you feel with a simple traffic light: **green** (ready for anything), **orange** (show me something a bit easier), **red** (give me the smallest possible task). The system adapts which storyboard task it recommends based on your current capacity — always showing *a* task, never blocking action. *You don't have to feel ready to start.* |
| **8** | **Recovery after failure** — because real consistency isn't a straight line | Executive-function challenges are non-linear: good days, terrible days, good days again. P3Fo normalizes return. After inactivity, you're greeted with *"Good to see you. Here's today's next action."* — no streak-shaming, no guilt. The EMA score gently decayed while you were away and starts climbing again the moment you do *something*. Recovery matters more than streaks. |

### The philosophy

> Discipline is not forcing yourself to do hard things.
> Discipline is building a life where the right action happens by default.

P3Fo combines four frameworks into one tool:

- **ACT (Acceptance & Commitment Therapy)** — separate mood from action; never wait to feel ready
- **Getting Things Done** — force concrete next physical actions, not vague projects
- **Kanban** — visible work, work-in-progress limits
- **ADHD coaching** — external reminders, friction reduction, artificial accountability

The result is not a planner. It's an **executive-function prosthetic** — strengthening the bridge between knowing and doing.

---

## 🎁 Donation

Your donations are welcomed following this link / button: 

[![LiberaPay](https://liberapay.com/assets/widgets/donate.svg)](https://liberapay.com/matbgn/donate)

---

## 🚀 Features

### Core Functionality
<div align="center">
  <img src="public/P3Fo_umbrella.png" alt="P3Fo Quick Launch Umbrella" width="500" />
</div>


P3Fo is designed to be a comprehensive productivity tool that support a wide range of needs when applying the Ecocracy governance but not only. Here are some of its key features:

- **Multiple View Modes**: 6 views — Celebration, Dream, Plan, Program, Project (Kanban) and Focus
- **Celebration & Dream views**: Celebrate achievements and set new long term goals thanks to tools that supports process facilitating
- **Plan the structure**: Design your structure & policies to promote transparency and accountability
- **Interactive Calendar and Ressources planning**: Program tasks in a calendar view according to actual ressources of the organization
- **Kanban & Focus Board**: Visual management of tasks and focus board to use the Mikado technique efficiently
- **Time Tracking**: Built-in start/stop timer per task with multi-entry time logs
- **Metrics & Tools**: Enhance team Quality of Life and decision making with metrics and tools
- **Notification & Reminders**: Persistent reminders with real-time notification center

### The Umbrella — Dragon Dreaming's Four Faces

P3Fo's navigation is shaped by [Dragon Dreaming](https://dragon-dreaming.com/), the four-phase cycle also used by Ecocracy: **Dream → Plan → Action → Celebration**.

| Face | What it holds |
|------|---------------|
| **Dream** | Vision, intention, long-term goals, the Dream Board and storyboard |
| **Plan** | Structure, policies, circles, roles, resources and the program calendar |
| **Action** | Projects (Kanban) and the Focus board for doing the work |
| **Celebration** | Recognition, learning and closing the loop on what was achieved |

The umbrella is the quick navigator that gathers all four faces — plus tools such as timetable, voting, metrics and settings — in one overlay. Open it **from anywhere** with `Ctrl+K` (`Cmd+K` on macOS) or with a **three-finger tap** on a touch device, then pick the face you need. It also includes a scratch bar to search or capture a task instantly.

### Advanced Features
- **Fertilization Board**: Collaborative brainstorming board with UI-level anonymous (or named) contributions, card linking, voting (Thumbs Up, Up/Down/Neutral, Points, Majority Judgment), moderator controls, hidden edition mode, and promote-to-backlog
- **Anonymous contributions are UI-level only**: Anonymous cards and comments hide author names in the board UI and printouts. Internal ownership (`ownerId` for anonymous cards, `authorId` for anonymous comments) is retained for edit/delete rights and can still be recovered from shared board data, browser devtools, or the snapshot API.
- **Dream Board**: Long-term vision board with time-frame horizons (3mo → 4y), timeline view, and the same voting/collaboration system as Fertilization
- **Comparative Prioritization**: Pair-wise task comparison for intelligent priority ranking
- **Circles**: Organizational structure visualization known as [Company as Code](https://blog.42futures.com/p/company-as-code) with D3.js — roles, circles, groups, and organizations with zoom/pan, descriptions, purpose, domains, and accountabilities
- **Metrics Dashboard**: High-impact task frequency, failure rate, new-capabilities time ratio, hourly balance, vacations tracking, and forecast
- **Quality of Life Index (QLI)**: Per-user QoL survey with cross-user analytics
- **Data Management**: Full JSON export/import for backup and migration, with per-user granularity
- **Realtime Collaboration (Multi-User) Support**: User management with per-user settings, workload, monthly balances, and timezone

---

## 🏗️ Tech Architecture

### High-Level Overview

```mermaid
graph TB
    subgraph Frontend["React Frontend"]
        direction TB
        subgraph UI[" "]
            direction LR
            Views["Views\n(9 tabs)"]
            Hooks["Hooks\n(useTasks,\nuseSettings)"]
            Contexts["Contexts\n(Persistence,\nUser, View)"]
            Zustand["Zustand\nStores"]
        end

        Views & Hooks & Contexts & Zustand --> PA

        PA["PersistenceAdapter\n(interface)"]

        PA --> BrowserJson["BrowserJsonPersistence\n(localStorage)"]
        PA --> HttpApi["HttpApiPersistence\n(fetch → REST)"]

        subgraph Collab["Yjs Collaboration (WebSocket)"]
            Yjs["real-time sync"]
        end

        HttpApi --> Collab
    end

    HttpApi -->|"REST"| REST
    Collab -->|"WebSocket"| YjsServer

    subgraph Server["Node.js Server (Express + WS)"]
        direction LR
        REST["REST API\n/api/*"]
        REST --> DB["DB Adapters\nSQLite | PG"]
        YjsServer["y-websocket\n(Yjs server)"]
    end
```

### Persistence Factory (Dual-Mode)

The app selects its persistence backend **at runtime** via `persistence-factory.ts`:

1. If `VITE_P3FO_FORCE_BROWSER=true` → **BrowserJsonPersistence** (localStorage/sessionStorage)
2. Else if `VITE_P3FO_API_URL` is set → health-check the backend (`GET /api/health`)
   - If healthy → **HttpApiPersistence** (REST calls to Node server)
   - If unreachable → fallback to **BrowserJsonPersistence**
3. Else → **BrowserJsonPersistence** (default for static deploys)

Both adapters implement the unified `PersistenceAdapter` interface covering: Tasks, User Settings, App Settings, QoL Survey, Filters, Fertilization Board, Dream Board, and Circles.

### Real-Time Collaboration (Yjs)

When the server is available, P3Fo uses **Yjs** with a WebSocket provider for CRDT-based real-time sync:

| Shared Map            | Synced Data                    |
|-----------------------|--------------------------------|
| `tasks`               | Task CRUD operations           |
| `userSettings`        | User profiles across clients   |
| `fertilizationState`  | Fertilization board state      |
| `fertilizationCards`  | Fertilization cards            |
| `fertilizationColumns`| Fertilization columns          |
| `dreamState`          | Dream board state              |
| `dreamCards`          | Dream cards                    |
| `dreamColumns`        | Dream columns                  |
| `circles`             | Organizational circles         |
| `systemState`         | Global commands (e.g. Clear All)|

Collaboration is automatically disabled in browser-only mode.

### React Context Hierarchy

```
QueryClientProvider
  └─ TooltipProvider
       └─ PersistenceProvider (adapter selection)
            └─ UserProvider (current user identity)
                 └─ UserSettingsProvider (per-user settings + Yjs sync)
                      └─ ViewProvider (active view state)
                           └─ BrowserRouter + Routes
```

### Server Backend (`server/`)

A **Node.js / Express** server providing:

- **REST API** — Full CRUD for tasks, user settings, app settings, QoL survey, filters, fertilization board, dream board, and circles
- **Database Factory** — `createDbClient(type)` instantiates either:
  - `sqlite` adapter (via `better-sqlite3`, default)
  - `postgres` adapter (via `pg`)
- **WebSocket** — `y-websocket` for Yjs document synchronization
- **Static hosting** — Serves the Vite build in production with SPA fallback routing
- **Health check** — `GET /api/health` for monitoring and persistence auto-detection

### Security & Trust Model

P3Fo supports OIDC login and circle-scoped role-based access control. Set
`P3FO_AUTH_MODE=oidc` plus the `P3FO_OIDC_*` variables to enforce it. Capability-based
access remains in force for public vote links:

- **Moderation link** — adding a vote moderator mints a random `token` and produces the
  link `/v/:slug/m/:token`. Anyone holding that link can moderate that vote (see
  participation, finalize, manage moderators). Treat it like a password.
- **Voter token** — each browser generates a random `voterToken` the first time it saves
  a ballot; it is the key to read back or withdraw that ballot. It is not a login.
- **`ownerId`** — returned by the public vote endpoints. It is an attribution field,
  **not** an authentication claim.

With `P3FO_AUTH_MODE=none` (the development fallback) the API is unauthenticated. Do not
expose that mode to an untrusted network. In production the server refuses to start when
neither `P3FO_AUTH_MODE` nor a complete OIDC configuration is present, so a forgotten
`P3FO_OIDC_*` variable cannot silently disable authentication; a trusted local deployment
must opt in explicitly with `P3FO_AUTH_MODE=none`. In OIDC mode the server authenticates
sessions and applies the circle-scoped permission matrix to tasks, boards, votes,
frameworks, circles, users, settings and data administration.

- `GET /api/votes/:id/moderators` remains capability/admin protected; public vote
  endpoints never return tokens.
- Live participation data (draft progress, last-seen, editing state) requires a
  moderator token; public endpoints only expose submitted ballots.
- The optional `P3FO_API_KEY` remains for local `/mcp` use. In OIDC mode `/mcp` requires
  an OIDC bearer token whose issuer/client id match `P3FO_OIDC_*` and whose subject is
  linked to a P3FO user.

For browser-only/static deployments, set `VITE_P3FO_AUTH_MODE=oidc-pkce` with the public
client variables. PKCE identifies the user, but localStorage remains client-controlled:
permissions there are advisory, not a security boundary.

#### RBAC model

Roles combine `read`, `write`, `manage` and `forbidden` resource lists with inheritance.
Grants attach a role to a user at a circle scope, with allow/deny effects and descendant
coverage. The deepest applicable scope wins; at equal depth deny wins. The owner role is
root-only and the last owner grant cannot be removed.

Per-user private data (settings, filters, QoL, personal reminders/templates/timers) stays
self-scoped. Workspace configuration and user/access administration require root grants.
Domain assets (tasks, boards, votes, frameworks, salary, snapshots, sprints) are circle-scoped.

Live collaboration uses one Yjs room per `(scope, resource)` pair
(`p3fo-<scopeId>:<resource>`), plus a public vote room (`p3fo:vote:<slug>`). A client only
receives the resource maps it may read for that scope, and a parent-scope viewer
subscribes the readable subtree's rooms and aggregates them in the browser. Workspace
rooms require a session and that resource's read permission for the scope; public vote
rooms are read-only. The server prunes Yjs map entries whose `scopeCircleId` does not match
the room and drops sync updates from read-only connections. REST remains authoritative for
persistence; Yjs is not a field-level authorization boundary for writable collaborators.

#### Clearing all data in OIDC mode

`POST /api/admin/clear-all-data` is refused in OIDC mode unless the first-login escape hatch
(`P3FO_ALLOW_FIRST_LOGIN_OWNER=true`) is enabled, because it drops access grants, sessions and
OIDC identity rows; without the escape hatch no account could reclaim Owner afterwards. The
escape hatch is temporary and explicit; unset it after the intended administrator has signed
in.

#### Demo installations without authentication

With `P3FO_AUTH_MODE=none`, the first identity that has no grant becomes Owner when the
workspace has no owner grant. `P3FO_ALLOW_FIRST_LOGIN_OWNER` is OIDC-only and has no
effect in this mode.

For a demo/kiosk where every visitor must be able to manage the workspace, set
`P3FO_DEMO_OPEN_OWNER=true` (only honored with `P3FO_AUTH_MODE=none`). It treats every
identity as Owner at the root virtually, without persisting a grant row per visitor, so
any visitor can manage the whole board, users and data. This deliberately breaks the
single-owner invariant; never enable it on a public or production workspace.

#### Users provisoning to corresponding circle(s)

Strict zero-grant provisioning is enabled by default (`P3FO_STRICT_PROVISIONING`). Later
identities receive **no grant** until an admin assigns them to an organization/circle (via
Access/User management). This keeps a new arrival from seeing any circle content —
including circles they are not assigned to — until an explicit scoped grant is added. In
OIDC mode the same rule applies: a newly created account is not assigned to any
organization by default; an admin must grant it access at the desired circle scope. Set
`P3FO_STRICT_PROVISIONING=false` to restore the legacy behavior: newcomers receive a root
Member grant (a revoked OIDC account with zero grants still stays without access).

### Event Bus & Metrics

- `EventBus` — Lightweight pub/sub for cross-component communication (tasks reload, filter changes, etc.)
- `metrics.ts` — Calculates high-impact task frequency, failure rate, time-on-new-capabilities, all scoped to configurable week windows

### 🛠️ Tech Stack

| Layer | Technology |
|-------|-----------|
| **Frontend framework** | React 18 + TypeScript |
| **Build tool** | Vite 6 |
| **Styling** | Tailwind CSS + Shadcn/UI (Radix primitives) |
| **State management** | React Context, Zustand, React Query |
| **Routing** | React Router v6 |
| **Charts** | Recharts, D3.js (Circles) |
| **Calendar** | react-big-calendar + date-fns |
| **Real-time** | Yjs + y-websocket |
| **Server** | Express 4 |
| **Database** | SQLite (better-sqlite3) or PostgreSQL (pg) |
| **Containerization** | Docker (multi-stage build, non-root user) |
| **Task runner** | justfile |
| **Theming** | next-themes (dark/light) |

---

## 🚀 Dev Quick Start

### Prerequisites
- Node.js 24+
- pnpm (recommended) or npm/yarn
- just

### Installation

1. **Clone and install dependencies:**
   ```bash
   just install
   ```

2. Start dev

   a. **Start fullstack development (frontend + backend with SQLite):**
      ```bash
      just dev
      ```
      This runs both the Vite dev server and the Express backend concurrently .

   b. **Start front development (frontend only — browser persistence):**
      ```bash
      just dev-browser
      ```

   c. **Start full dev with telemetry (Rustrak):**
      ```bash
      just dev-rustrak
      ```
      Starts a local [Rustrak](https://github.com/rustrak/rustrak) container (Sentry-compatible
      error/trace tracker, UI http://localhost:18080) and then the Vite dev server and Express
      backend. Create a project in the Rustrak UI and put its DSN in `.env.local`:

      ```bash
      SENTRY_DSN=http://<key>@localhost:18080/<project_id>
      VITE_SENTRY_DSN=http://<key>@localhost:18080/<project_id>
      ```

      Optional: `SENTRY_ENVIRONMENT` / `VITE_SENTRY_ENVIRONMENT` and
      `SENTRY_TRACES_SAMPLE_RATE` / `VITE_SENTRY_TRACES_SAMPLE_RATE` (0..1, default `1`).
      Leaving the DSNs unset keeps the Sentry SDK disabled. The frontend SDK is still
      built only when `VITE_SENTRY_DSN` is provided at build time (Docker build arg),
      lazy-loaded after first paint so it never blocks initial render.

3. **Check linting and type-checking:**
   ```bash
   just check
   ```

4. **Run tests:**
   ```bash
   just tests
   ```

5. **Build for production:**
   ```bash
   just build
   ```

4. **Create a release:**
   ```bash
   just release
   ```


### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `VITE_BASE_URL` | `/` | Base URL path for the app (e.g. `/p3fo/` for GitHub Pages) |
| `VITE_P3FO_API_URL` | *(empty)* | Backend API URL; if set, enables server persistence |
| `VITE_P3FO_FORCE_BROWSER` | `false` | Force browser-only mode even if API URL is set |
| `P3FO_DB_CLIENT` | `sqlite` | Database engine: `sqlite` or `pg` |
| `P3FO_DB_SQLITE_FILE` | `./p3fo.db` | Path to the SQLite database file |
| `P3FO_DB_URL` | — | PostgreSQL connection string |
| `P3FO_API_KEY` | — | Shared key for `/mcp` routes (unset = no key required). Does not protect `/api` |
| `PORT` | `5172` | Server listen port |
| `WS_TARGET` | `ws://localhost:5172` | WebSocket proxy target (dev mode) |
| `API_TARGET` | `http://localhost:5172` | API proxy target (dev mode) |

---

## 🐳 Docker Deployment

The container runs with `NODE_ENV=production`, where the server refuses to start
until an auth configuration is supplied (see the Security & Trust Model section).
Set `P3FO_AUTH_MODE` before bringing it up, otherwise the container exits and
`restart: unless-stopped` turns that into a crash loop:

```bash
# Trusted local deployment only (unauthenticated — do not expose publicly):
P3FO_AUTH_MODE=none docker compose up -d --build

# Or authenticated: export P3FO_AUTH_MODE=oidc together with P3FO_OIDC_ISSUER,
# P3FO_OIDC_CLIENT_ID, P3FO_OIDC_CLIENT_SECRET, P3FO_OIDC_REDIRECT_URI,
# P3FO_SESSION_SECRET and P3FO_PUBLIC_ORIGIN (or put them in a `.env` file), then:
docker compose up -d --build

# View logs
docker compose logs -f
```

The Docker image uses a **multi-stage build** (Node 24-slim), runs as a non-root `appuser`, and persists SQLite data in a named volume (`p3fo_data`).

### Upgrading an existing stack

`docker restart` keeps the container's existing image. After updating `DOCKER_IMAGE` in
`.env`, recreate the container with `docker compose up -d` (or the Ansible `restart` task)
and confirm `GET /api/health` reports the expected `version` and `schemaVersion`.

Override database and auth configuration via environment variables in `docker-compose.yml` or `.env`.

---

## 📂 Project Structure

```
p3fo/
├── server/                 # Node.js backend
│   ├── index.ts            # Express server + WebSocket + routes
│   └── db/
│       ├── index.ts         # DbClient interface + factory
│       ├── sqlite.ts        # SQLite adapter
│       └── postgres.ts      # PostgreSQL adapter
├── src/
│   ├── App.tsx              # Root component with context hierarchy
│   ├── main.tsx             # Entry point
│   ├── lib/
│   │   ├── persistence-types.ts    # Shared type definitions
│   │   ├── persistence-config.ts   # Runtime config from env vars
│   │   ├── persistence-factory.ts  # Adapter selection logic
│   │   ├── persistence-browser.ts  # Browser (localStorage) adapter
│   │   ├── persistence-http.ts     # HTTP (REST API) adapter
│   │   ├── PersistenceProvider.tsx  # React context provider
│   │   ├── collaboration.ts        # Yjs setup + shared maps
│   │   ├── events.ts               # EventBus (pub/sub)
│   │   └── metrics.ts              # Analytics calculations
│   ├── hooks/                # Custom React hooks (useTasks, useSettings, etc.)
│   ├── context/              # React context providers (User, UserSettings, View)
│   ├── components/           # UI components (views, boards, modals, etc.)
│   ├── pages/                # Route pages (Index, Metrics, Settings, NotFound)
│   ├── features/             # Feature modules (timer)
│   └── utils/                # Utilities (projectedHours, taskSorting, workingdays)
├── docker-compose.yml
├── Dockerfile
├── justfile                  # Build, deploy, and release recipes
├── vite.config.ts
└── package.json
```

---

## 📜 License

See [LICENSE](./LICENSE) for details.
