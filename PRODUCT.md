# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Primary: individuals with executive-function challenges — ADHD traits, burnout, depression, anxiety, perfectionism, or general overload — who know what matters but struggle to start, sustain, and close work. Secondary: self-managed teams and organizations applying Ecocracy governance, circles, roles, and shared planning. Individuals come first; team features exist to support them.

## Product Purpose

P3Fo ("P-Fo", short for Plan, Program, Project, Focus) is an executive-function prosthetic: it carries as much executive overhead as possible — deciding, starting, remembering, and closing — so the user's energy goes into the work itself. Success is task achievement and reduced burden, not measuring or judging output. It is the bridge between knowing what matters and actually doing it.

## Positioning

A productivity tool that makes the right action happen by default rather than demanding more willpower. It combines four frameworks in one system — ACT (separate mood from action), Getting Things Done (concrete next actions), Kanban (visible work, WIP limits), and ADHD coaching (external reminders, friction reduction, artificial accountability) — across eight dimensions: decision reduction, natural decomposition, task-switch protection, completion rituals, consistency over intensity, communication triggers, mood-aware selection, and recovery after failure. A conventional task manager could not truthfully copy this stance while keeping output secondary to sustained action.

## Operating Context

Used daily for planning, doing, and closing work, often under low executive capacity. Navigation follows Dragon Dreaming's cycle — Celebration, Dream, Plan, Action (Project/Focus) — plus tools for timetable, voting, metrics, and settings, reachable from an umbrella overlay (Ctrl/Cmd+K or a three-finger tap) and a scratch bar for instant capture. Team use adds circles and roles, resource-aware program calendars, shared boards, voting, and quality-of-life tracking.

## Capabilities and Constraints

Confirmed capabilities: six views (Celebration, Dream, Plan, Program, Project/Kanban, Focus); task hierarchy with Fibonacci difficulty capped at 8 hours; enforced WIP limit (default 5 per person) with continue-or-abandon friction; task templates with auto-completion cascade; contribution heatmap and exponential moving average; dust/cobweb aging cues and notification center; mood-aware (traffic-light) task selection; fertilization and dream boards with multiple voting modes; pairwise prioritization; circles visualization; metrics dashboard and Quality of Life Index; per-task timers; reminders; JSON export/import; multi-user real-time collaboration.

Technical constraints: React + TypeScript + Vite front end with shadcn/Radix UI and Tailwind; optional Express backend with SQLite or PostgreSQL; dual-mode persistence (pure static SPA with browser storage, or server-backed with real-time collaboration); OIDC auth; i18n via `public/locales`; local MCP server wraps the REST API.

## Brand Commitments

Calm, supportive, non-judgmental voice: no streak-shaming, guilt, or output judgment; returning after inactivity is framed as recovery, not failure. Dragon Dreaming's Dream → Plan → Action → Celebration framing and vocabulary are binding, alongside the Ecocracy governance concepts it shares.

## Evidence on Hand

Extensive product truth in `README.md` (eight dimensions, philosophy, feature set, architecture). Existing brand asset: `public/P3Fo_Logo.svg`. Working app in `src/`, REST/MCP server in `server/` and `mcp-server/`, specs in `src/specs`. No testimonials, customer case studies, benchmarks, pricing, or press were found; future work must not fabricate them.

## Product Principles

1. Make the right action the default; reduce decisions rather than add options.
2. Support showing up over output; effort at any level counts and missed days do not punish.
3. Protect focus: visible work and deliberate friction against task switching.
4. Ritualize completion so closing does not depend on willpower.
5. Design for recovery: real consistency is non-linear and returning must feel welcome.

## Accessibility & Inclusion

WCAG 2.2 AA is the target for all new and changed UI. The audience's executive-function needs make clarity, low cognitive load, keyboard operability, and forgiving error handling product requirements, not extras.
