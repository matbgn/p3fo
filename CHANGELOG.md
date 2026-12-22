# Changelog

## v1.2.0 (2026-12-22)

### Features

- **board:** add printable board export with comment and author options (ea9be25)
- **board:** add column rename, color picker, and drag reorder (35cd1ba)
- **board:** add comments shortcut to offline-vote panel (04aae00)
- **board:** show live participant roster from presence (f39ace4)
- **board:** add card comments with anonymous option (01d2a64)
- **board:** preserve anonymous card ownership while hiding author (abc4464)
- **board:** enforce column locks on card mutations (b68cb43)
- **board:** confirm destructive actions and delete groups atomically (9e6496b)
- **board:** drag cards and groups to move or merge (52edea4)

### Bug Fixes

- **board:** hide group pin action while column is locked (5f17090)
- **collaboration:** terminate slow WebSocket clients with excess backpressure (22e3108)
- **types:** remove duplicate columnOrder field (bb62d7f)

---

## v1.1.0 (2026-12-14)

### Features

- **auth:** add demo open-owner mode (4778320)

### Bug Fixes

- **common:** keep reminders with missing task links (4bf889d)
- **common:** keep operator profile on reset (370271f)

---

## v1.0.0 (2026-12-13)

### Features

- **metrics:** add guarded sprint reopen (8567b11)
- **metrics:** add sprint driving metrics snapshots (d69cb19)
- **auth:** add OIDC auth and circle-scoped RBAC (973a182)

### Bug Fixes

- **common:** harden workspace reset and import (310ad07)
- **sprints:** add per-user sprint retrospectives (added1e)
- **metrics:** restore person-level forecast metrics (2b43650)

### Breaking Changes

- production refuses to boot without OIDC configuration or

---

## v0.47.0 (2026-12-10)

### Features

- **common:** add forecast and burndown spotlight charts (f476972)

---

## v0.46.0 (2026-12-08)

### Features

- **boards:** add board snapshot history and restore (c61a716)
- **planner:** add deep links and apply-to-series (c2f7f5d)
- **boards:** add card grouping (ac7b153)
- **onboarding tour:** add umbrella demo to product tour (0c9980d)
- **roles:** link tasks to roles (450429f)
- **users:** archive and restore users (030d053)
- **common:** add first-run product tour (51ab35f)
- **reports:** add timetable PDF export (630b55f)

### Bug Fixes

- **settings:** persist non-action period per user (aab0505)
- **common:** open umbrella on three-finger tap for mobiles (2ed8ab7)

---

## v0.45.0 (2026-11-28)

### Features

- **voting:** add monopoly budget variation (dcca632)
- **voting:** add poker planning vote mode (f9babdb)

### Bug Fixes

- **boards:** track nested scroll for link lines (eba7f0c)

---

## v0.44.0 (2026-11-26)

### Features

- **voting:** add moderator matrix repair tools (f95a3b6)
- **voting:** add voter comments across vote modes (f8d6584)
- **voting:** add rich text vote descriptions (135e8c9)
- **planner:** add editable categories and colors (fd04bf7)

### Bug Fixes

- **planner:** support quick-add syntax in scratch search (6564fa2)
- **voting:** improve scheduling coverage heatmap (d912ddb)
- **voting:** name presence-only participants (32453f7)

---

## v0.43.0 (2026-11-25)

### Features

- **voting:** add scheduling vote mode (452e931)
- **voting:** add event attendance RSVP mode (73ee059)

---

## v0.42.0 (2026-11-24)

### Features

- **timer:** add cross-device tracking and restore (b20446d)

### Bug Fixes

- **timer dial:** render timer splash as modal dialog (6d58884)
- **planner:** show done tasks on completion day (796b6fd)
- **timer dial:** isolate dialog interactions from draggable cards (54d06fb)

---

## v0.41.0 (2026-11-20)

### Features

- **voting:** add live drafts and participation (f473e57)

---

## v0.40.0 (2026-11-12)

### Features

- **planner:** add day hover card and filter sync (17c8c5f)
- **comparative tool:** add comparative vote UI (6db33b7)
- **comparative tool:** add ranking export menu (d9f0590)
- **comparative tool:** add live ranking ballot API (49dd113)
- **comparative tool:** persist and back up ranking ballots (be4f41e)
- **comparative tool:** add weighted partial-ranking vote engine (4a7aacf)

### Bug Fixes

- **common:** add dedicated all-day due time for tasks (d432ef3)
- **planner:** clear planned and due times in the UI (53fe839)

---
