# ParikshaHub — Design System

## 1. Visual Identity

ParikshaHub uses a restrained institutional palette designed for high-density examination administration, financial reconciliation, and candidate workflows.

- **Primary**: `#132A4A` (Deep Institutional Navy)
- **Background**: `#F6F7F9` (Neutral Cool Off-White)
- **Surface**: `#FFFFFF` (Crisp White) with `#E2E6EC` 1px borders
- **Primary Text**: `#141A24` (Dark Charcoal)
- **Secondary Text**: `#526075` (Muted Slate)
- **Semantic Status Tokens**:
  - `SUCCESS` / `PAID` / `PUBLISHED` / `VALID`: `#166534` text on `#DCFCE7` surface
  - `WARNING` / `PENDING` / `MANUAL_REVIEW` / `REQUIRES_RECONCILIATION`: `#92400E` text on `#FEF3C7` surface
  - `ERROR` / `FAILED` / `CORRUPT` / `CANCELLED`: `#991B1B` text on `#FEE2E2` surface
  - `INFO` / `PROCESSING` / `SCHEDULED`: `#1E40AF` text on `#DBEAFE` surface

## 2. Typography & Numerals

- Font stack: `'Inter', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`
- Monospace stack for IDs, tokens, and checksums: `'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace`
- `font-variant-numeric: tabular-nums` is enforced on all tables, fees, marks, capacities, and timestamps.

## 3. Layout & Components

- **Application Shell**: Persistent 240px left sidebar (collapsible on mobile), 56px top bar with breadcrumbs, active role badge, and sign-out action.
- **Foundational Components**: `Button`, `Badge`, `StatusIndicator`, `DataTable`, `MetricStrip`, `ConfirmDialog`, `ToastBanner`, `EmptyState`.
- **Accessibility**: Semantic `<nav>`, `<main>`, `<header>`, `<button>`, visible `:focus-visible` outlines, keyboard-operable dialogs, and text+icon status indicators (never colour alone).
