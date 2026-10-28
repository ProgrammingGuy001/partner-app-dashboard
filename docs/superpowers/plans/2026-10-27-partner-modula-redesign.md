# Partner frontend Modula redesign — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Rebuild `partnerfrontend` to match the approved canvas boards "Partner · Home" and "Partner · Job detail", with exact Modula tokens, Geist fonts, one icon library and a mobile-first shell.

**Spec:** `docs/superpowers/specs/2026-10-27-modula-dashboard-redesign-design.md` (Phase 2)
**Visual reference:** https://claude.ai/artifact/XsAa4525AVg62E6AtmDidd
**Repo:** `partnerfrontend` is its own git repo; work on branch `redesign/modula`. No commits unless asked.

## Global Constraints

- Colour values: exact copy of the modula-design skill `theme.css` `:root` and `.dark`.
- Fonts: Geist + Geist Mono; mono `tabular-nums` for IDs, counts and money.
- Approved primitives only (CLAUDE.md): `components/common/Button`, `Card`, `StatusBadge`, `components/ui/table`. No new `styles/index.css` component classes.
- Interactive targets ≥ 44px on phone layouts.
- Keep every loading / empty / error / partial-data state; preserve routes, verification gating and business rules.
- Gate after each task: `npm run build` passes, `npm run lint` has 0 errors.

## Baseline (2026-10-27)

Main bundle `index` 505.48 kB; `AuthHeader` (zod + react-hook-form) 87.86 kB; CSS 79.81 kB. Lint clean.

### Task 1: tokens and fonts
`index.html`, `src/styles/index.css`: replace the hardcoded `@theme` colours and the shadcn grey `:root`/`.dark` with the Modula blocks; `@theme inline` gains fonts (`--font-sans`, `--font-body`, `--font-heading` → Geist, `--font-mono` → Geist Mono), `*-foreground` for status colours, `earth-*`, `primary-hover`. Keep the existing `--shadow-*` tokens (still referenced). `::selection` uses primary instead of `--color-brand`. Check: token diff script reports no mismatches.

### Task 2: lucide only
Replace `@heroicons/react` and `react-icons/io5` imports with lucide equivalents; uninstall both.

### Task 3: vendor chunks
`vite.config.js`: path-based `manualChunks` for react / router / query (same as admin).

### Task 4: shell
- `Header`: compact `h-14`, `bg-card`, logo `h-6`, 44px menu and avatar buttons.
- `Sidebar` (desktop + drawer): active item `bg-accent text-accent-foreground`, muted icons.
- New `components/layout/BottomNav.jsx` (phones only, `lg:hidden`, shown when the account is ready): Home, Check in, Materials, Deliveries, More (opens the drawer). `aria-current` on the active tab.
- `Layout`: bottom padding for the tab bar on phones; footer hidden on phones.

### Task 5: Dashboard
Order per board: greeting → Today card → 2×2 stats → job queue (status chips, search, list). Status chips 44px, horizontally scrollable. Job cards: mono `#id`, StatusBadge, customer, area · type, due date.

### Task 6: Job detail
Per board: badges + title + dates, site card with call and directions actions, existing progress/checklist/payout sections restyled, primary action bar fixed at the bottom on phones.

### Task 7: remaining pages
Consistent page headings (`text-2xl sm:text-3xl font-semibold tracking-tight` + muted description), mono numerics, no hardcoded colours.

### Task 8: verify
Build size table, lint, browser check at desktop width (phone width if the window can be resized).
