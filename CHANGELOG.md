# Changelog

## v1.4.2 (2026-12-31)

### Bug Fixes

- **auth:** accept OIDC issuer with trailing slash (a59b60b)
- **planner:** split done recurrence subtasks (227c202)

---

## v1.4.1 (2026-12-29)

---

## v1.4.0 (2026-12-29)

### Features

- **user mgmt:** add inline username editing in user list (114afed)
- **planner:** add completion-based daily repeat (70b7e59)

### Bug Fixes

- **planner:** split done recurrence into series (830e3c0)

---

## v1.3.0 (2026-12-28)

### Features

- **auth:** require explicit grants for new users (de8f452)

---

## v1.2.1 (2026-12-28)

### Bug Fixes

- **users:** guarantee unique trigram generation (e29e86c)
- **common:** restore multi-scope backup export/import (5aa03fa)
- **sprints:** allow editing own WHO-5 responses (8b2f44f)

---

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
