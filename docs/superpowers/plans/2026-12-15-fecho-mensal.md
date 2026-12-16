# Fecho mensal, contas por pessoa e novo painel — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In the app, the monthly close takes only the incomes and creates every movement. There are three accounts (Conjunta, Rui, Jéssica) that are also the owners. The dashboard is visual and follows the mockup.

**Architecture:** New SQL files 27–29 hold the schema, the data migration and the atomic confirm/void functions, in the `*_v1` pattern of files 14–26. The close calculation is a pure TypeScript function (`src/lib/monthly-close.ts`), shared by the screen and the agent's API. Thin routes call `src/server/monthly-close/*`, which talks to the RPCs. The dashboard is redone with the data it already has, plus the reference month on incomes.

**Tech Stack:** Next.js 16.5 (read `node_modules/next/dist/docs/` before touching Next APIs; AGENTS.md), React 19, SWR, Supabase (service_role on the server), Postgres 17, zod 4, Recharts, `tsx --test` (node:test), and the local SQL harness `supabase/tests/run.sh`.

**Spec:** `docs/superpowers/specs/2026-12-15-fecho-mensal-design.md` (read it whole before starting). Dashboard mockup: https://claude.ai/artifact/UrnJXSJ96fq8NuqoqBZ8bb (its source is in this plan's Task 8 notes).

## Global Constraints

- Branch `claude/optimistic-dirac-8nqxv8`. Never touch `main`. Never apply SQL to a real database, and never deploy. Commit after each task.
- No new runtime dependencies (zod is already in the project).
- All UI copy is in formal European Portuguese (PT-PT), the same style as the existing screens.
- SQL goes in `supabase/sql/NN_name.sql`, with a rollback in `supabase/sql/rollback/NN_name.sql`.
  - Idempotent; `SECURITY DEFINER`; `set search_path = pg_catalog, public`.
  - `revoke all … from public, anon, authenticated`, `grant execute … to service_role`, then `notify pgrst, 'reload schema'`.
  - Errors use SQLSTATE `HF400`/`HF403`/`HF404`/`HF409` with a stable snake_case key as the message, mapped in `src/server/finance/rpc-errors.ts`.
  - Every new table: `enable row level security` and no policies (SQL 24 is deny-all).
- Every new SQL file is added to `MIGRATIONS` in `supabase/tests/run.sh`, with a test file `supabase/tests/NN_*_test.sql`. The harness must end with `RESULT: OK`:
  `PGURL='postgresql://postgres@/postgres?host=/var/tmp/homefund-pg-test&port=55433' bash supabase/tests/run.sh`
- Verification for each task (fake env):
  `NEXT_PUBLIC_SUPABASE_URL=https://example.supabase.co NEXT_PUBLIC_SUPABASE_ANON_KEY=dummy SUPABASE_SERVICE_ROLE_KEY=dummy npm run lint && npm run typecheck && npm test && npm run build`
- Money is computed in integer cents in TypeScript and in `numeric` in SQL. The confirm function refuses a close whose lines do not add up to the incomes to the cent.
- Month = the first day of the month as `date` (`YYYY-MM-01`). "Today" is in Europe/Lisbon (`todayInTimeZone` in `src/lib/recurrence.ts`).
- Values copied from the spec:
  - fixed amounts: Conjunta 650, Rui 150, Jéssica 150;
  - fixed savings: Férias 120, Manutenção Carros 55;
  - the events goal is "Presentes/Eventos do mês";
  - the remainder and the cents go to "Fundo de Emergência";
  - the history cut-off is day ≥ 20 → next month.

## Review Focus

1. **Two confirms for the same month at once,** from the screen and the agent: exactly one close is created, and the other gets HF409 `close_already_exists`. *(Task 3 SQL test)*
2. **One person's income below their fixed amount:** no negative transfer. The personal account keeps what came in and the plan shows a deficit. *(Task 2 test)*
3. **A goal whose deadline is in the past, or in the close month itself:** months are never below 1, and an annual goal moves forward a year. Nothing is ever divided by 0. *(Task 2 test)*
4. **Void after someone edited or deleted a movement the close created:** HF409 `close_movements_changed`, and nothing is reverted. *(Task 3 SQL test)*
5. **Archived accounts appearing in pickers, totals or the agent's API** after the migration: they must not. *(Task 7 test on the account list filter)*

---

### Task 1: SQL 27 — schema for the close, owner accounts and reference month, plus 23a in the harness

**Files:**
- Create: `supabase/sql/27_monthly_close_schema.sql`, `supabase/sql/rollback/27_monthly_close_schema.sql`
- Create: `supabase/tests/49_monthly_close_schema_test.sql`
- Modify: `supabase/tests/run.sh`. Add `23a` after `23` (with its rollback in the rollback sequence) and `27` to `MIGRATIONS`.

**Interfaces — Produces (later tasks rely on these exact names):**
- `bank_accounts.owner_member_id uuid null references family_members(id) on delete set null`: null means a shared account (Conjunta).
- `bank_accounts.archived_at timestamptz null`.
- `transactions.reference_month date null`, with check `extract(day from reference_month) = 1`.
- `goals.is_annual boolean not null default false`.
- `monthly_close_settings(family_id uuid pk → families on delete cascade, remainder_goal_id uuid → goals on delete set null, events_goal_id uuid → goals on delete set null, updated_at timestamptz default now())`.
- `monthly_close_account_rules(bank_account_id uuid pk → bank_accounts on delete cascade, family_id uuid not null → families on delete cascade, fixed_amount numeric(14,2) not null check (fixed_amount >= 0))`.
- `monthly_close_goal_rules(goal_id uuid pk → goals on delete cascade, family_id uuid not null, fixed_amount numeric(14,2) not null check (fixed_amount >= 0))`. This table holds fixed savings only; goals with a deadline are calculated.
- `monthly_close_events(id uuid pk default gen_random_uuid(), family_id uuid not null → families on delete cascade, name text not null check (length(btrim(name)) between 1 and 80), month smallint not null check (month between 1 and 12), day smallint null check (day between 1 and 31), amount numeric(14,2) not null check (amount > 0), created_at timestamptz default now())`.
- `monthly_closes(id uuid pk default gen_random_uuid(), family_id uuid not null → families on delete cascade, month date not null check (extract(day from month)=1), status text not null default 'confirmed' check (status in ('confirmed','voided')), created_by uuid not null, created_at timestamptz default now(), voided_at timestamptz null, voided_by uuid null)`, plus a partial unique index `(family_id, month) where status = 'confirmed'`.
- `monthly_close_lines(id uuid pk default gen_random_uuid(), close_id uuid not null → monthly_closes on delete cascade, position smallint not null, kind text not null check (kind in ('income','transfer','allocation')), member_id uuid null, category_id uuid null, from_account_id uuid null, to_account_id uuid null, goal_id uuid null, label text not null, rule_amount numeric(14,2) null, final_amount numeric(14,2) not null check (final_amount >= 0), transaction_id uuid null references transactions(id) on delete set null, transaction_fingerprint text null)`.
- The backfill of `transactions.reference_month` for `type = 'income'` where it is null: `date_trunc('month', date + case when extract(day from date) >= 20 then interval '1 month' else interval '0' end)::date`.

- [ ] **Step 1:** Write `49_monthly_close_schema_test.sql` with these checks:
  1. every new column and table exists;
  2. RLS is on in the 6 new tables and they have 0 policies;
  3. the reference-month backfill: an income on 2026-11-27 → 2026-12-01, and an income on 2026-12-01 → 2026-12-01;
  4. an expense's `reference_month` stays null;
  5. a second `confirmed` close for the same (family, month) fails with unique_violation;
  6. a `voided` one plus a new `confirmed` one is allowed.
- [ ] **Step 2:** Run the harness. Expected: FAIL (the file 27 doesn't exist).
- [ ] **Step 3:** Write `27_monthly_close_schema.sql` with everything above (idempotent: `add column if not exists`, `create table if not exists`, constraints guarded by `pg_constraint`). Write the rollback, which drops the tables and columns. Add `23a` and `27` to `run.sh`.
- [ ] **Step 4:** Run the harness. Expected: `RESULT: OK`.
- [ ] **Step 5:** Run the npm verification and commit: `T701: SQL 27 esquema do fecho mensal, contas por dono e mês de referência`.

### Task 2: Pure close calculation

**Files:**
- Create: `src/lib/monthly-close.ts`, `src/lib/monthly-close.test.ts`

**Interfaces — Produces:**
```ts
export type CloseIncomeInput = { memberId: string; categoryId: string; label: string; amountCents: number };
export type CloseAccountRule = { accountId: string; ownerMemberId: string | null; name: string; fixedCents: number };
export type CloseGoal = { goalId: string; name: string; currentCents: number; targetCents: number | null;
  deadline: string | null; isAnnual: boolean; lastSpendDate: string | null; fixedCents: number | null };
export type CloseEvent = { name: string; month: number; amountCents: number };
export type ClosePlanInput = { month: string /* YYYY-MM-01 */; incomes: CloseIncomeInput[];
  accounts: CloseAccountRule[]; goals: CloseGoal[]; events: CloseEvent[];
  remainderGoalId: string; eventsGoalId: string | null; overrides?: Record<string /* lineKey */, number /* cents */> };
export type CloseLine = { key: string; kind: "income" | "transfer" | "allocation"; label: string;
  memberId?: string; categoryId?: string; fromAccountId?: string; toAccountId?: string; goalId?: string;
  ruleCents: number | null; finalCents: number };
export type ClosePlan = { lines: CloseLine[]; totalIncomeCents: number; distributedCents: number;
  deficitCents: number; goalDeadlineUpdates: { goalId: string; deadline: string }[] };
export function effectiveDeadline(goal: CloseGoal, month: string): string | null;
export function monthsUntil(month: string, deadline: string): number; // inclusive, ≥ 1
export function computeClosePlan(input: ClosePlanInput): ClosePlan;
```
- **Line keys** are stable: `income:<memberId>:<categoryId>`, `transfer:<accountId>`, `goal:<goalId>`, `events`, `remainder`. `overrides` replace `finalCents` by key. The remainder is always recalculated last.
- **Algorithm** (in the order given in spec §5):
  1. **Incomes per member:** each member's personal account (`ownerMemberId`) keeps `min(income, fixed)`. If the income is less than the fixed amount, the difference goes into `deficitCents`. The rest becomes a transfer line to the shared account (`ownerMemberId === null`, which must be unique).
  2. **The shared account:** `available = Σtransfers − fixed`. A negative value is added to the deficit, and `available` becomes 0.
  3. **Allocations, in order:**
     - goals with `fixedCents` (and no deadline);
     - goals with a deadline: `Math.round((target − current) / monthsUntil(M, effectiveDeadline))`, at least 0, and 0 if `current ≥ target`;
     - the events of month M → `eventsGoalId`.
     - Each allocation is capped at what is still available. Anything not covered goes into the deficit.
  4. **The remainder** goes to `remainderGoalId`.
- `distributedCents` = the sum of the personal-account amounts kept + the shared account's fixed amount + the allocations + the remainder. It must equal `totalIncomeCents` when `deficitCents === 0`.
- **`effectiveDeadline`:** for an annual goal, while `deadline < M`, or `lastSpendDate` falls inside `(deadline − 1 year, deadline]`, add 1 year. Each change goes into `goalDeadlineUpdates`. A non-annual goal keeps its deadline.

- [ ] **Step 1: Write the failing tests** in `monthly-close.test.ts`:
  - `"novembro 2026 (modelo novo)"`. Incomes: Rui 160621 + 14260, Jéssica 125100 + 20160. Fixed: Conjunta 65000, Rui 15000, Jéssica 15000. Fixed goals: Férias 12000, Manutenção 5500. Deadline goals: Seguro Audi current 2227, target 24500, deadline 2027-09-30 → 2025; Seguro Moto 7792/14500/2027-04-10 → 1118 (both with month `2026-11-01`). Events: one in month 12 for 4000 (month `2026-12-01` in a second case). Assert:
    - the transfer lines Rui→Conjunta = 160621 + 14260 − 15000 and Jéssica→Conjunta = 125100 + 20160 − 15000;
    - `deficitCents === 0`;
    - `distributedCents === totalIncomeCents === 320141`;
    - remainder = total − 95000 − every allocation.
  - `"rendimento abaixo do fixo pessoal gera défice e nenhuma transferência"`: Jéssica 10000 with a fixed amount of 15000 → no `transfer:<jes>` line, and `deficitCents === 5000`.
  - `"prazo no próprio mês ou passado nunca divide por 0"`: `monthsUntil("2026-12-01","2026-12-15") === 1`; `monthsUntil("2026-12-01","2026-10-01") === 1`.
  - `"anual avança um ano depois de paga"`: an annual goal with deadline 2027-09-30, `lastSpendDate` 2027-08-20 and month 2027-09-01 → effective deadline 2028-09-30, and `goalDeadlineUpdates` has it.
  - `"anual avança quando o prazo passou"`: deadline 2026-10-01, month 2026-12-01 → 2027-10-01.
  - `"override substitui a linha e o resto recalcula"`: override `goal:<ferias>` = 0 → the remainder goes up by 12000.
  - `"objetivo atingido recebe 0"`: the goal "Oferecido" with current 510000 and target 250000 → 0.
- [ ] **Step 2:** `npx tsx --test src/lib/monthly-close.test.ts`. Expected: FAIL (module not found).
- [ ] **Step 3:** Implement the interfaces above in `src/lib/monthly-close.ts` (pure, no imports from server code).
- [ ] **Step 4:** Run the test. Expected: PASS.
- [ ] **Step 5:** Run the npm verification and commit: `T702: cálculo puro do fecho mensal`.

### Task 3: SQL 28 — confirm and void the close atomically

**Files:**
- Create: `supabase/sql/28_monthly_close_rpc.sql`, `supabase/sql/rollback/28_monthly_close_rpc.sql`
- Create: `supabase/tests/50_monthly_close_rpc_test.sql`
- Modify: `supabase/tests/run.sh` (add `28`), `src/server/finance/rpc-errors.ts` (keys and PT-PT messages)

**Interfaces — Produces:**
- `public.confirm_monthly_close_v1(p_user_id uuid, p_family_id uuid, p_month date, p_lines jsonb, p_goal_deadlines jsonb) returns jsonb` → `{close_id, transaction_ids: uuid[]}`.
  - `p_lines` is the `CloseLine[]` from Task 2, in snake_case and in euros: `{key, kind, label, member_id, category_id, from_account_id, to_account_id, goal_id, rule_amount, final_amount}`.
  - `p_goal_deadlines` is `[{goal_id, deadline}]`.
- `public.void_monthly_close_v1(p_user_id uuid, p_family_id uuid, p_close_id uuid) returns jsonb` → `{close_id, status:'voided'}`.
- Error keys:
  - `not_family_member` (HF403);
  - `invalid_month`, `invalid_lines`, `lines_do_not_balance` (HF400);
  - `account_not_found`, `goal_not_found`, `close_not_found` (HF404);
  - `close_already_exists`, `close_movements_changed`, `close_already_voided` (HF409).

**What `confirm` does,** in one transaction, with `pg_advisory_xact_lock(hashtext('monthly_close:' || p_family_id || ':' || p_month))` before checking that the month is not yet closed:
1. **Validates:** membership; every account and goal belongs to the family; the accounts are not archived; no line is negative; for each member, Σ of their transfers ≤ Σ of their incomes; Σ allocations ≤ Σ transfers into the shared account. Otherwise → `lines_do_not_balance`. The server always recalculates the plan before calling (Task 4), so this is a second line of defence.
2. **Income lines:** an `income` transaction on the member's personal account (the account whose `owner_member_id = member_id`), with `category_id`, `assigned_to = member_id`, `reference_month = p_month`, date = today in Lisbon, and `apply_account_balance_delta_v1`.
3. **Transfer lines:** reuses the transfer logic of `create_transaction_v1` (call it with a transfer payload).
4. **Allocation lines:** call `apply_goal_movement_v1(…, 'allocate', …)` from the shared account. The operation id is deterministic: `md5(close_id || key)::uuid`.
5. **Deadlines:** applies `p_goal_deadlines`.
6. **Records** `monthly_closes` and its lines, each with `transaction_id` and `transaction_fingerprint = md5(amount || bank_account_id || date || type)` of the row it created.

**What `void` does:**
1. Locks the close and checks it is `confirmed`.
2. For each line, checks that the transaction still exists and its fingerprint matches; otherwise `close_movements_changed`.
3. Reverses the lines in reverse order:
   - an allocation with `release`, via `apply_goal_movement_v1`;
   - a transfer and an income with `delete_transaction_v1`.
4. Puts the goals' previous deadlines back, which are stored in `monthly_close_lines` with `kind = 'allocation'`. Add a column `previous_deadline date` in SQL 28 with `alter table if exists`.
5. Sets `status = 'voided'`.

- [ ] **Step 1:** Write `50_monthly_close_rpc_test.sql` (fixture: a family with 2 human members, Conjunta plus 2 personal accounts, 3 goals):
  1. a valid confirm creates 4 incomes, 2 transfers and N allocations. The balances end at Conjunta +650, Rui +150, Jéssica +150, and the goals receive what the lines say;
  2. the incomes have `reference_month`;
  3. a second confirm for the same month → HF409 `close_already_exists`;
  4. lines that don't add up → HF400 `lines_do_not_balance`;
  5. an archived account → HF404 `account_not_found`;
  6. a void puts back the balances, goals and deadlines exactly, and sets status `voided`;
  7. after a void, confirming the month again works;
  8. a void after an `update` to the amount of one created transaction → HF409 `close_movements_changed`, and the balances are unchanged;
  9. the privileges: anon/authenticated cannot execute either function.
  - Concurrency, Review Focus 1: add `supabase/tests/monthly-close-concurrency.sh`, modelled on `materialize-concurrency.sh`. It runs 2 confirms in parallel and checks exactly 1 close.
- [ ] **Step 2:** Run the harness. Expected: FAIL.
- [ ] **Step 3:** Implement 28 plus its rollback; map the keys in `rpc-errors.ts`.
- [ ] **Step 4:** Run the harness and the concurrency script. Expected: `RESULT: OK`, and 1 close.
- [ ] **Step 5:** Run the npm verification and commit: `T703: SQL 28 confirmar/anular fecho mensal (atómico)`.

### Task 4: Close service and API (screen + agent)

**Files:**
- Create: `src/server/monthly-close/load.ts`, `src/server/monthly-close/confirm.ts`, `src/server/monthly-close/rules.ts`
- Create: `src/lib/validation/monthly-close.ts` (+ `.test.ts`)
- Create: `src/app/api/monthly-close/route.ts`, `src/app/api/monthly-close/[id]/void/route.ts`, `src/app/api/monthly-close/rules/route.ts`, `src/app/api/monthly-close/events/route.ts`

**Interfaces:**
- Consumes: `computeClosePlan` and the types from Task 2; the RPCs from Task 3; `getRequestUser`, `ensureFamilyMember`, `ensureFamilyOwner`, `toErrorResponse`.
- `loadCloseInput(familyId: string, month: string): Promise<Omit<ClosePlanInput, "incomes" | "overrides"> & { previousIncomes: CloseIncomeInput[]; existingClose: { id: string; status: string } | null }>`
  - The accounts are the non-archived ones with a rule.
  - `previousIncomes` come from the income lines of the last `confirmed` close.
  - The goals are those of the shared account, with `lastSpendDate` = max(date) of `goal_move_type = 'spend'`.
- `confirmClose(ctx: {userId: string; familyId: string}, month: string, incomes: CloseIncomeInput[], overrides: Record<string, number>): Promise<{ closeId: string }>`. It recalculates the plan on the server, so it never trusts lines sent by the client, and refuses with 400 `plan_has_deficit` if `deficitCents > 0`.
- **Routes:**
  - `GET /api/monthly-close?familyId&month` → `{ input, plan, existingClose }`. The plan uses `previousIncomes` by default.
  - `POST /api/monthly-close` with `{familyId, month, incomes, overrides}` → preview when `?preview=1`, confirm otherwise.
  - `POST /api/monthly-close/[id]/void` with `{familyId}`.
  - `GET|PUT /api/monthly-close/rules` with `{familyId, accounts: [{accountId, fixedAmount}], goals: [{goalId, fixedAmount}], remainderGoalId, eventsGoalId}`. PUT is for owners only.
  - `GET|POST|PATCH|DELETE /api/monthly-close/events` (CRUD, owners write).
- **zod:** `month` must match `/^\d{4}-\d{2}-01$/`; amounts are euros, finite, ≥ 0, with at most 2 decimals, converted to cents on the server; at most 10 incomes.

- [ ] **Step 1:** Write the failing tests in `src/lib/validation/monthly-close.test.ts`. A month not on day 1 is refused; a negative amount is refused; 12,345 € converts to 1234500 cents; 11 incomes are refused.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement the schemas, the services and the routes (the routes stay thin; errors go through `toErrorResponse`, and RPC errors through `rpc-errors.ts`).
- [ ] **Step 4:** Run the tests and the npm verification. Expected: PASS.
- [ ] **Step 5:** Write `docs/agent-api.md` in PT-PT. It shows the agent how to preview and confirm a close and read the events, with curl examples using `Authorization: Bearer <token do utilizador Agent>`, and states that expenses go to the accounts Conjunta/Rui/Jéssica. Commit: `T704: serviço e API do fecho mensal (ecrã e agente)`.

### Task 5: SQL 29 — migrating the accounts and goals (staging first)

**Files:**
- Create: `supabase/sql/29_accounts_owner_migration.sql`, `supabase/sql/rollback/29_accounts_owner_migration.sql`
- Create: `supabase/tests/51_accounts_owner_migration_test.sql` (a fixture with the real production names)
- Modify: `supabase/tests/run.sh`

**What it does.** It is idempotent, and every lookup is by exact name within the family with exactly 1 match, otherwise `raise exception` with the name. The names come from staging:
1. **Conjunta:** "Novo Banco" → `name = 'Conjunta'`, `owner_member_id = null`.
2. **Archive** "Moey", "Moey Jé 🐢" and "Santander": `archived_at = now()`.
3. **Move the salaries:** `update transactions set bank_account_id = <conjunta>` where `type = 'income'`, the account is one of those three, and the category is "Salário". That is exactly 8 rows in production; the test checks the count. The rollback stores the original ids in `legacy_salary_move_backup(transaction_id, bank_account_id)`.
4. **Create** the accounts "Rui" and "Jéssica" (balance 0), with `owner_member_id` = the family_member named "Rui Silva" / "Jéssica". Add `account_members` with both users, so both see everything.
5. **Fundo de Emergência:** `target_amount = null, deadline = null`.
6. **Annual goals:** `is_annual = true` on Selo Audi, Seguro Audi, Seguro Moto, Selo Opel and Seguro Opel.
7. **Seed the rules:**
   - `monthly_close_settings`: remainder = Fundo de Emergência, events = "Presentes/Eventos do mês";
   - account rules: Conjunta 650, Rui 150, Jéssica 150;
   - goal rules: Férias 120, Manutenção Carros 55.
8. **Does not touch balances.** The balance adjustment is done by the user on the Accounts screen with the existing "ajustar saldo" (direct balance PATCH, which creates no transaction).

- [ ] **Step 1:** Write `51_…_test.sql` with a fixture that copies the names. Check: the counts of each item above; the 8 salaries moved; a second run changes nothing; the rollback restores names, accounts and goals; and the run fails with a clear message if "Novo Banco" doesn't exist.
- [ ] **Step 2:** Run the harness. Expected: FAIL.
- [ ] **Step 3:** Implement 29 plus its rollback.
- [ ] **Step 4:** Run the harness. Expected: `RESULT: OK`. Run the npm verification.
- [ ] **Step 5:** Commit: `T705: SQL 29 migração para contas Conjunta/Rui/Jéssica e regras iniciais`. **Human checkpoint:** applying 27–29 to `expenses-staging` is done only with the user's authorization (by the parent session, not the executor).

### Task 6: Close and Rules screens

**Files:**
- Create: `src/app/fecho/page.tsx`, `src/app/fecho/loading.tsx`, `src/app/regras/page.tsx`, `src/app/regras/loading.tsx`
- Create: `src/components/ClosePlanView.tsx`
- Modify: `src/components/AppNav.tsx` (the entries "Fecho do mês" and "Regras")

**Interfaces:** Consumes the routes from Task 4 through `src/lib/client-fetch.ts` and SWR, like the other pages. Consumes `CloseLine` and `ClosePlan` from Task 2.

**Screens:**
- **Close** (`/fecho`): a month picker (defaults to the current month).
  - Income fields: one per person and type, prefilled, labelled (`useId`/`htmlFor`), with an "adicionar rendimento" button.
  - The plan is visual: a bar of where each euro goes, and a list of lines whose values can be edited, with a "ajustado" mark when `final ≠ rule`.
  - Deficit in red, and the "Confirmar fecho" button disabled while there is a deficit.
  - A closed month shows a summary and "Anular fecho", with a confirmation in `AppDialog`.
- **Rules** (`/regras`):
  - fixed amounts per account;
  - fixed savings (only goals with no deadline), with "adicionar";
  - the remainder goal and the events goal (`PrettySelect` with `aria-label`);
  - the events list: name, month, optional day, amount; add, edit, delete.
  - Only owners can edit; the others see it read-only.

- [ ] **Step 1:** Write a failing test for the pure UI helper `src/lib/close-view.ts`: `groupPlanForBar(plan): { label, cents, color }[]` (personal accounts, Conjunta, savings, events, remainder; it adds up to `totalIncomeCents`).
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement the helper and the pages, following the style of the dashboard mockup.
- [ ] **Step 4:** Run the npm verification. Expected: PASS.
- [ ] **Step 5:** Commit: `T706: ecrãs Fecho do mês e Regras`.

### Task 7: Archived accounts out of the app, and category budgets out of the UI

**Files:**
- Modify: `src/app/api/bank-accounts/route.ts` (GET filters `archived_at is null` by default; `?includeArchived=1` for the history)
- Modify: `src/lib/api-auth.ts` (`getAccessibleAccountIds` ignores archived accounts)
- Modify: `src/app/categories/page.tsx` (remove the budget field and `BudgetBar`), `src/app/dashboard/page.tsx` (remove the budget widget)
- Delete: `src/components/BudgetBar.tsx`, `src/lib/budget-progress.ts` (+ test), if nothing else uses them (confirm with grep)
- Create: `src/lib/account-filter.ts` (+ `.test.ts`)

**Interfaces — Produces:** `export function activeAccounts<T extends { archived_at?: string | null }>(rows: T[]): T[]`.

- [ ] **Step 1:** Failing test: `activeAccounts` removes rows with `archived_at` and keeps those with `null` or `undefined` (Review Focus 5).
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement it and apply it in the bank-accounts GET, in `getAccessibleAccountIds`, and in transaction creation, which must refuse an archived account with 404 "Conta não encontrada."; remove the budgets UI.
- [ ] **Step 4:** Run the npm verification. Expected: PASS (with no imports of what was deleted left).
- [ ] **Step 5:** Commit: `T707: esconder contas arquivadas e retirar orçamentos por categoria da UI`.

### Task 8: New dashboard

**Files:**
- Create: `src/lib/dashboard-month.ts` (+ `.test.ts`), `src/components/dashboard/{SpendHero,AccountAvailability,CategoryShare,PendingRecurring,SavingsOverview,MonthIncome,SixMonthSpend,AnalysisPanel}.tsx`
- Modify: `src/app/api/dashboard/route.ts`, `src/app/dashboard/page.tsx` (rewrite following the mockup), `src/components/FamilyCharts.tsx` (keep only what the analysis uses)

**Interfaces — Produces:**
```ts
export type DashboardAccountKey = string /* accountId; the shared account is the default */ | "all";
export type MonthSummary = { spentCents: number; fixedCents: number; availableCents: number;
  byCategory: { categoryId: string | null; name: string; color: string | null; cents: number; share: number }[];
  incomeByMember: { memberId: string; name: string; salaryCents: number; allowanceCents: number; otherCents: number }[];
  perAccount: { accountId: string; name: string; fixedCents: number; spentCents: number; availableCents: number }[] };
export function summarizeMonth(rows: DashboardTxRow[], accounts: CloseAccountRule[], month: string, scope: DashboardAccountKey): MonthSummary;
```
- **Counts as spending:** `type = 'expense'` with a date inside the month, including goal "spend". **Does not count:** transfers, allocate/release, and rows without an amount.
- **Incomes** are counted by `reference_month = month`, falling back to the date's month.
- **Category colour** comes from `categories.color`; the salary/allowance classification comes from the category name ("Salário", "Subsídio de alimentação"); anything else goes to `otherCents`.
- **The API** returns `{ month, accounts (active ones with fixedCents), summary, pendingRecurring, savings: {totalCents, goals:[{id,name,cents,color}]}, lastSixMonths: [{month, spentCents, fixedCents}] }`.
  - The default scope is the shared account.
  - `perAccount` is filled only for `scope = all`.
- **The UI follows the mockup:**
  - the tabs Conjunta (default) / Rui / Jéssica / Todas;
  - the dark hero card with the SVG ring;
  - "Disponível por conta" only when on "Todas";
  - categories with an icon, a % bar and "% do gasto";
  - pending recurring items: a segmented bar plus a list;
  - savings: total, a split bar and a compact 2-column list, with no cards;
  - "Entrou este mês": the Rui/Jéssica bar plus salary/allowance;
  - 6 months of columns with a dashed line at the fixed amount;
  - "Análise" below: a month/year picker, spending per account and income per person (Recharts).
  - Phone first; contrast ≥ 4.5:1.

- [ ] **Step 1: Failing tests** in `dashboard-month.test.ts`:
  - spending excludes transfer, allocate and release;
  - an income on 2026-11-27 with `reference_month` 2026-12-01 counts towards December and not November;
  - `availableCents = fixed − spent` (it can go negative and is shown as "excedido");
  - `perAccount` is empty outside "all";
  - `share` adds up to 100 (±1 for rounding).
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement `summarizeMonth`, the route and the components.
- [ ] **Step 4:** Run the npm verification. Expected: PASS.
- [ ] **Step 5:** Commit: `T708: novo painel visual (conta, disponível, categorias, poupanças, rendimentos)`.

### Task 9: End-to-end staging check (human checkpoint)

- [ ] **Step 1:** The parent session asks the user for authorization, then applies 27, 28 and 29 to `expenses-staging` (never to production).
- [ ] **Step 2:** Checks:
  - Conjunta has all 685 − (archived) transactions plus the 8 salaries;
  - Rui and Jéssica exist;
  - the archived accounts are hidden;
  - the rules are seeded;
  - the reference month of the incomes is filled in.
- [ ] **Step 3:** The user tests with `npm run dev` pointing at staging:
  - a close for December 2026 with the real incomes;
  - void and confirm again;
  - the dashboard on the phone.
- [ ] **Step 4:** Write `docs/implementation/DEPLOY_FECHO.md`:
  - **Order:** 27 → 28 → 29 → code;
  - **After that:** the balance adjustments on the Accounts screen; loading the events list; updating the agent from `docs/agent-api.md`.
  - **Rollback:** revert the code, then rollback 29 → 28 → 27.
