# Admin dashboard Modula redesign — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild `admin_dashboard` to match the approved Claude design canvas, with the exact Modula tokens, Geist fonts and a smaller bundle.

**Architecture:** Tokens live in `src/App.css` (`:root`, `.dark`, `@theme inline`). Shared presentation lives in `components/PageHeader.tsx`, `components/StatusBadge.tsx`, `components/StatCard.tsx` and `lib/jobStatus.ts`. Pages compose shadcn `ui/*` with these. No new runtime dependencies; recharts and @tabler/icons-react are removed.

**Tech Stack:** React 19, Vite 7, Tailwind v4, shadcn/Radix, lucide-react, TanStack Query.

**Spec:** `docs/superpowers/specs/2026-10-27-modula-dashboard-redesign-design.md`
**Visual reference:** https://claude.ai/artifact/XsAa4525AVg62E6AtmDidd (boards "Admin · Dashboard", "Admin · Jobs", "Foundations & four states")

## Global Constraints

- Colour values: exact copy of `~/.claude/skills/modula-design/assets/theme.css` `:root` and `.dark`; no approximations.
- Fonts: Geist (sans) and Geist Mono (numbers, IDs, money) via one Google Fonts `css2` link; `font-mono tabular-nums` on every count, ID and amount.
- No hardcoded colours, font sizes outside the Tailwind scale, or one-off shadows (CLAUDE.md).
- Every API-backed screen keeps explicit loading / empty / error / partial-data states.
- Preserve business rules, permissions, routes and form behaviour.
- No commits unless the user asks.
- Gate after every task: `npm run build` passes and `npm run lint` reports 0 errors.

## Baseline (2026-10-27, current WIP)

| chunk | raw | gzip |
| --- | --- | --- |
| index (main) | 562.35 kB | 176.35 kB |
| Dashboard | 398.18 kB | 110.81 kB |
| JobFormModal | 194.12 kB | 60.32 kB |
| index.css | 100.88 kB | 16.40 kB |

Lint: 0 errors, 1 warning (`LocationPicker.tsx` exhaustive-deps, pre-existing).

---

### Task 1: Modula tokens and Geist

**Files:** Modify `index.html`, `src/App.css`, `src/index.css`

- [ ] Replace the Inter Google Fonts `<link>` in `index.html` with `https://fonts.googleapis.com/css2?family=Geist:wght@400..700&family=Geist+Mono:wght@400..600&display=swap`. The CSP already allows `fonts.googleapis.com` / `fonts.gstatic.com`.
- [ ] In `src/App.css`, replace the `:root` and `.dark` blocks with the Modula blocks verbatim (including `color-scheme`, `*-foreground` for destructive/success/warning/info, and `earth-*`).
- [ ] Add to `@theme inline`: `--font-sans: "Geist", ui-sans-serif, system-ui, sans-serif; --font-mono: "Geist Mono", ui-monospace, monospace; --font-heading: var(--font-sans); --color-primary-hover: var(--ring); --color-destructive-foreground`, `--color-{success,warning,info}-foreground`, `--color-earth-{clay,sage,ochre,olive}`, `--color-ring-offset-background: var(--background)`.
- [ ] Base layer: `html { @apply font-sans; } body { @apply min-h-svh bg-background text-foreground antialiased; }`.
- [ ] Delete the `font-family: 'Inter'…` line from `src/index.css`.
- [ ] Check: a script diffing the custom properties in `App.css` against the skill's `theme.css` reports no differences; build and lint gate.

### Task 2: lucide only

**Files:** Modify `src/components/app-sidebar.tsx`, `src/components/nav-user.tsx`, `src/pages/Attendance.tsx`, `package.json`

Mapping: `IconDashboard→LayoutDashboard`, `IconListDetails→Briefcase` (Jobs) / `Link2` (Mappings), `IconClipboardList→ClipboardList`, `IconFileSpreadsheet→FileSpreadsheet`, `IconUsers→Users`, `IconCalendarCheck→CalendarCheck`, `IconCalendarWeek→CalendarRange`, `IconPackage→Package`, `IconBox→History` (Requisite history), `IconShoppingCart→ShoppingCart`, `IconShieldLock→ShieldCheck`, `IconAlertCircle→CircleAlert`, `IconCamera→Camera`, `IconCameraRotate→SwitchCamera`, `IconDotsVertical→EllipsisVertical`, `IconDownload→Download`, `IconKey→KeyRound`, `IconLogout→LogOut`, `IconMapPin→MapPin`, `IconRefresh→RefreshCw`, `IconSearch→Search`, `IconTrash→Trash2`, `IconUser→User`, `IconUserCircle→CircleUser`. Site requisite uses `ClipboardCheck`.

- [ ] Swap imports and JSX usages; `npm uninstall @tabler/icons-react`.
- [ ] Check: `grep -r "@tabler" src` is empty; build and lint gate.

### Task 3: shared presentation

**Files:** Create `src/lib/jobStatus.ts`, `src/components/PageHeader.tsx`; modify `src/components/StatusBadge.tsx`, `src/components/StatCard.tsx`

- [ ] `lib/jobStatus.ts` exports `JOB_STATUS: Record<string, { label: string; tone: Status }>` (created/paused → neutral, pending_approval → warning, in_progress → info, completed → success, creation_rejected → danger) and `jobStatusMeta(status)` falling back to `{ label: status.replaceAll('_', ' '), tone: 'neutral' }`.
- [ ] `StatusBadge`: tone backgrounds `/10`, a leading `size-1.5 rounded-full bg-current` dot (`aria-hidden`).
- [ ] `PageHeader({ title, description?, actions? })`: `h1` `text-3xl sm:text-4xl font-semibold tracking-tight`, description `text-sm text-muted-foreground`, actions wrap on narrow screens.
- [ ] `StatCard`: value `font-mono text-3xl font-semibold tabular-nums tracking-tight`.
- [ ] Replace duplicated status→tone maps in `JobWorkspace.tsx`, `JobHistory.tsx`, `Roster.tsx` with `jobStatusMeta` where they describe job status.

### Task 4: Dashboard

**Files:** Modify `src/pages/Dashboard.tsx`; delete `src/components/ui/chart.tsx`; `package.json`

- [ ] Page order matches the board: PageHeader (actions: View roster, Mark attendance, Manage jobs) → partial-failure alert → 4 StatCards → "Jobs by status" labelled CSS bars + "Needs attention" → payout analytics (segmented period buttons with `aria-pressed`, 3 StatCards, IP performance table with right-aligned mono numbers) → recent jobs table.
- [ ] Bars: `<ul>` rows `grid-cols-[8.5rem_minmax(0,1fr)_3rem]`, track `h-2.5 rounded-full bg-muted`, fill width `count/max` with tone classes `bg-muted-foreground|bg-warning|bg-info|bg-success|bg-destructive`.
- [ ] Keep every existing loading/empty/error branch.
- [ ] `npm uninstall recharts`; delete `ui/chart.tsx`.
- [ ] Check: Dashboard chunk < 40 kB raw; build and lint gate.

### Task 5: bundle

**Files:** Modify `src/pages/Jobs.tsx`, `src/components/JobFormModal.tsx`, `vite.config.ts`

- [ ] `Jobs.tsx`: `lazy()` both modals; render inside `<Suspense fallback={null}>` and only while open.
- [ ] `JobFormModal.tsx`: `const LocationPicker = lazy(() => import('@/components/LocationPicker'))`, `<Suspense fallback={<Skeleton className="h-72 w-full" />}>`.
- [ ] `vite.config.ts`: `build.rollupOptions.output.manualChunks = { react: ['react', 'react-dom'], router: ['react-router', 'react-router-dom'], query: ['@tanstack/react-query'] }`.
- [ ] Check: JobFormModal chunk no longer contains leaflet (leaflet in its own LocationPicker chunk); build and lint gate.

### Task 6: shell

**Files:** Modify `src/App.tsx`, `src/components/app-sidebar.tsx`, `src/components/nav-main.tsx`

- [ ] Sidebar header: logo on a `bg-card dark:bg-foreground` plate, `h-7 w-auto`, border, rounded-lg.
- [ ] Active nav item uses `sidebar-accent` (now Modula ochre) with medium weight.
- [ ] Top bar: `h-14`, breadcrumb, theme toggle; main content `max-w-[1320px] mx-auto`, padding `p-4 sm:p-6 lg:px-6 lg:py-8`.

### Task 7: Jobs page and dialogs

**Files:** Modify `src/pages/Jobs.tsx`, `src/components/JobFormModal.tsx`, `src/components/JobActionsModal.tsx`

- [ ] PageHeader (refresh icon button + New job primary); filters in one Card; table IDs `font-mono text-muted-foreground`, rate `text-right font-mono tabular-nums`, status via `StatusBadge` + `jobStatusMeta`.
- [ ] Long-form dialogs: `DialogContent` `flex max-h-[94dvh] w-[calc(100%-1rem)] flex-col gap-0 p-0 sm:max-w-5xl`; header `border-b px-6 py-4`; scroll body `min-h-0 flex-1 overflow-y-auto px-6 py-5`; footer `border-t px-6 py-4`.

### Task 8: remaining pages

**Files:** every file in `src/pages/` not yet touched; `src/components/LocationPicker.tsx`

- [ ] Replace each hand-rolled `<h1>` header with `PageHeader`, moving existing actions verbatim.
- [ ] Numbers, IDs and money in tables and tiles: `font-mono tabular-nums`, numeric columns `text-right`.
- [ ] `LocationPicker` circle colours: read `--info` from `getComputedStyle(document.documentElement)` instead of hex.
- [ ] Check: `grep -rnE "#[0-9a-fA-F]{3,6}\b" src --include=*.tsx` returns nothing outside `ui/`; build and lint gate.

### Task 9: verify

- [ ] `npm run build`, table of sizes before and after.
- [ ] `npm run lint`: 0 errors.
- [ ] Browser (dev server) at 390px and 1440px, light and dark: Dashboard, Jobs, one form dialog; keyboard focus visible; four states reproduced by blocking the API.
