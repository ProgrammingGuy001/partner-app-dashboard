# Modula dashboard redesign — design

Date: 2026-10-27
Scope: `admin_dashboard` (phase 1), `partnerfrontend` (phase 2). `expo-mobile` and backend out of scope.
Approach: one app at a time (admin end-to-end, then partner), both built against one Claude Design System artifact.

## Decisions

| Topic | Decision | Why |
| --- | --- | --- |
| Design source | Design System artifact in Claude ("Modula Ops") | One browsable, shareable spec for both apps |
| Colour tokens | Exact Modula OKLCH light/dark tokens from the `modula-design` skill (`assets/theme.css`) | Same brand (logo byte-identical); repo values had drifted (e.g. primary `#6b4b41` vs brand `#723d1c`, accent grey vs ochre) |
| Typography | Geist Sans + Geist Mono in both apps, replacing Inter (admin) and Montserrat + Nunito (partner) | Brand spec; tabular mono numerals for IDs/counts/money; one family instead of three |
| Font loading | Google Fonts, one variable-weight link per family, `display=swap` | No new dependency |
| Icons | lucide-react only | Already the majority library in both apps |
| Charts | No chart library; admin "Jobs by status" becomes labelled CSS bars | 6 categories read better as labelled bars; drops recharts (~350 KB) |
| Partner dark mode | Not in scope; `.dark` tokens ship with the token block but no toggle | YAGNI until requested |
| Commits | None unless the user asks | User instruction |

CLAUDE.md requires approval to change tokens/typography; this spec is that approval (given 2026-10-27).

## Phase 0 — Design System artifact

Created from the Claude "Design System" artifact type. Contents:

- README: principles — calm, scan-first, borders over shadows, one primary action per task, sparse earth accents, no gradients/glass/gratuitous motion.
- Tokens: exact Modula light/dark OKLCH values; radius scale derived from `--radius: 0.625rem`; Geist type scale (`text-sm` body/controls, `text-xs` supporting, page title `text-3xl sm:text-4xl` semibold with slight negative tracking, mono `tabular-nums` for numbers).
- Components (live previews): Button, StatusBadge (job status → semantic token, dot + text label), Card, KPI tile, DataTable, PageHeader, FilterBar, long-form Dialog, Sheet, Alert, Skeleton.
- Patterns: four-state demo (loading / empty / error / partial data), app shell (sidebar + top bar), dashboard grid.
- Logo: original lockup, unchanged.

### Job status → token mapping

| Status | Badge classes |
| --- | --- |
| created, paused | `border-border bg-muted text-muted-foreground` |
| pending_approval | `border-warning/30 bg-warning/10 text-warning` |
| in_progress | `border-info/30 bg-info/10 text-info` |
| completed | `border-success/30 bg-success/10 text-success` |
| creation_rejected | `border-destructive/30 bg-destructive/10 text-destructive` |

## Phase 1 — admin_dashboard

### Performance

Measured with `npm run build` before and after; sizes reported in a table.

1. Replace recharts bar chart in `pages/Dashboard.tsx` with CSS bars; delete `components/ui/chart.tsx`; remove `recharts` dependency.
2. Replace `@tabler/icons-react` imports with lucide equivalents; remove the dependency.
3. Swap Inter Google Fonts link for Geist + Geist Mono.
4. Lazy-load `JobFormModal` and `JobActionsModal` at their call sites.
5. Add `build.rollupOptions.output.manualChunks` for react / router / react-query vendors.

### Visual

1. Tokens: replace `:root` and `.dark` in `src/App.css` with the Modula block; add mappings for `*-foreground` of success/warning/info/destructive, `earth-*`, `primary-hover`, `font-sans`/`font-mono`/`font-heading`. Move `index.css` html/body rules into the base layer; delete `index.css` if empty.
2. Shell: logo lockup in sidebar header, existing nav groups with lucide icons, sticky compact top bar (breadcrumb, theme toggle, user menu).
3. PageHeader component (title, description, actions slot) used by every page.
4. Remove hardcoded colours (hex, raw Tailwind palette classes such as `blue-500`) in favour of semantic tokens.
5. Tables: sticky header, row hover `bg-muted/50`, numeric columns right-aligned with `font-mono tabular-nums`, horizontal scroll inside the container.
6. Long-form dialogs (`JobFormModal`, `JobActionsModal`): `max-h-[94dvh]`, `w-[calc(100%-1rem)]`, `sm:max-w-5xl`, fixed header/footer, scrolling body.
7. Four-state audit per page: loading (Skeleton matching shape), empty, error with retry, partial data (keep loaded data, name what failed).

### Page order

1. Shell + tokens
2. Dashboard
3. Jobs, JobWorkspace, JobHistory
4. Workers, Attendance, Roster
5. SiteRequisite flow (index, Review, Bucket, Submit), SiteGRN, PurchaseOrders
6. BOMHistory, Checklist, Mappings, DocumentAutomation, Profile, Login, Dev

## Phase 2 — partnerfrontend

1. Tokens: convert hardcoded `@theme` in `src/styles/index.css` to `:root` + `.dark` + `@theme inline` with Modula values; Geist fonts; delete remaining dead legacy component classes.
2. Icons: lucide only; remove `@heroicons/react` and `react-icons`.
3. Mobile-first shell for field partners; interactive targets ≥ 44px.
4. Keep the approved primitives: `components/common/Button`, `Card`, `StatusBadge`, `components/ui/table`.
5. Pages: Dashboard, JobDetail, Requisite flow, SiteGRN, Attendance, DailyReport, auth pages.

## Verification (each phase)

- `npm run build` and `npm run lint` pass.
- Bundle size before/after table.
- Browser check on the dev server at 390px and 1440px, light and dark (admin): keyboard focus visible, labels present, no page-level horizontal overflow, four states reproduced via network throttling/blocking.

## Known follow-ups (not in scope)

- `expo-mobile/src/theme/designSystem.js` will drift from the web tokens.
- Uncommitted WIP already exists in both apps; redesign builds on top of it.
