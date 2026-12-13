# Changelog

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

## v0.39.2 (2026-11-08)

---

## v0.39.1 (2026-11-07)

### Bug Fixes

- **prioritization:** gate Bradley-Terry stop rule + improve Zermelo convergence (fa51346)

---

## v0.39.0 (2026-11-07)

### Features

- **planner:** add weekly planner with recurrence (3ca0a65)

---
