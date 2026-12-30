# Expense Tracker (Supabase + Next.js)

Multi-user expense tracking with families, bank accounts, and shared members. Uses Supabase Auth/DB/RLS and Next.js 16 + Tailwind.

## Stack
- Next.js App Router, TypeScript, RSC-first
- Tailwind CSS v4
- Supabase Auth, Postgres, RLS
- Supabase Edge Functions (`recurring-runner`)
- Recharts for charts

## Arranque
```bash
cp .env.example .env.local   # preencher os valores
npm ci
npm run dev
```

## Verificações
```bash
npm run lint
npm run typecheck
npm test
npm run build
```

### SQL (local, descartável)
`supabase/tests/run.sh` aplica `supabase/sql/*` e testa os RPC financeiros (SQL 15–20) num
PostgreSQL **local e descartável** — nunca em produção nem no Supabase. Ver
[`supabase/tests/README.md`](supabase/tests/README.md).

### Concorrência de saldos (T306, manual)
Prova que 20 deltas de saldo em paralelo (`apply_account_balance_delta_v1`, SQL 16) não se perdem.
**Só em staging e com uma conta bancária de teste dedicada** (o saldo muda durante a execução e é
reposto no fim com um único delta). `CONFIRM_TARGET` tem de repetir o URL — trava contra correr em
produção por engano:
```bash
NEXT_PUBLIC_SUPABASE_URL=https://<staging>.supabase.co \
SUPABASE_SERVICE_ROLE_KEY=<chave service role de staging> \
ACCOUNT_ID=<uuid da conta de teste> \
CONFIRM_TARGET=https://<staging>.supabase.co \
npx tsx scripts/check-balance-concurrency.ts
```
Termina com `0` (saldo exato e reposto) ou `1`. A versão local (sem Supabase) corre dentro de
`supabase/tests/run.sh` (`balance-concurrency.sh`, que também mostra que o antigo
*read-modify-write* perde atualizações).

## Setup
1. Install deps
```bash
npm ci
```
2. Environment: ver `.env.example` (copiar para `.env.local`). Para aceder ao dev server a partir de outras origens (IP de LAN, túnel), definir `NEXT_ALLOWED_DEV_ORIGINS` (hostnames separados por vírgulas).
   Os headers de segurança (CSP em modo report-only, HSTS só em produção) estão em `next.config.ts`.
3. Database migrations (run in order)
```
01_schema.sql
02_rls.sql
03_accounts_created_by.sql
04_fix_account_policy.sql
05_account_members_default.sql
06_families_schema.sql
07_families_rls.sql
08_migrate_old_to_families.sql
```
4. Edge functions
```bash
supabase functions deploy recurring-runner
```
Schedule `recurring-runner` via Supabase cron to run daily. Since T405 it is a thin wrapper around the SQL RPC `materialize_recurring_v1`; the preferred scheduling is `pg_cron` (human action, instructions in `supabase/sql/22b_schedule_materialize_recurring.sql`), after which this function can be removed.

**Autenticação do runner (T110).** O `recurring-runner` responde `401` a qualquer pedido sem o header `x-cron-secret` correto; se `CRON_SECRET` não estiver definido, recusa tudo (falha fechada).
- Ação humana: definir o segredo no Supabase (não em `.env`): `supabase secrets set CRON_SECRET=<valor longo aleatório>`.
- Ação humana: configurar o agendador externo para enviar `x-cron-secret: <mesmo valor>` em cada chamada à função. Fazer isto **antes** do deploy: um agendador sem o header deixa o runner de correr.
- As Edge Functions verificam o JWT por omissão (`verify_jwt`), por isso o agendador/curl precisa também de `Authorization: Bearer <chave>` (anon ou service role) além de `x-cron-secret`; em alternativa, a função tem de ser implantada com `supabase functions deploy recurring-runner --no-verify-jwt` (decisão humana: nesse caso o `x-cron-secret` passa a ser a única proteção).
- Teste manual: `curl -i -X POST -H "Authorization: Bearer <chave>" -H "x-cron-secret: <valor>" https://<projeto>.supabase.co/functions/v1/recurring-runner` (sem `x-cron-secret` correto deve devolver `401`; com `--no-verify-jwt` o header `Authorization` é dispensável).

### Recuperação de palavra-passe (T509)
- Ação humana (Supabase → Auth → URL Configuration → Redirect URLs): adicionar `<origem>/reset-password` para produção, *preview* e local (ex.: `http://localhost:3000/reset-password`). Sem isto, a ligação do email falha.
- Ação humana: rever o modelo de email "Reset Password" (deve usar `{{ .ConfirmationURL }}`).
- O fluxo é PKCE: a ligação tem de ser aberta no mesmo navegador em que o pedido foi feito.

### Subsídios e cartão de refeição

Depois das migrações anteriores, aplicar `supabase/sql/34_meal_allowance_cards.sql` numa transação no SQL Editor. Em **Regras → Subsídios de alimentação**, escolher a entrada na conjunta para o Rui e a totalidade para um goal da conjunta para a Jéssica. Criar esse goal primeiro em Poupança. O disponível conta para o total poupado; o cartão por receber aparece separado.

As devoluções e anulações estão no detalhe do goal e em `/api/goals/card-movements`; a configuração e receitas do agente estão em [docs/agent-api.md](docs/agent-api.md#15-subsídios-de-alimentação-e-cartão-a-receber-sql-34). A migração não altera fechos anteriores. Aplicar a migração antes de publicar o novo código. O rollback 34 só é permitido antes de existir histórico financeiro de cartão; depois disso, preservar os dados e corrigir com uma nova migração.

### Editar e eliminar despesas de poupanças

Aplicar `supabase/migrations/20261230154612_goal_spend_mutations.sql` antes de publicar o código.
A migração acrescenta o RPC e uma auditoria interna, sem alterar despesas ou saldos existentes.
Em Movimentos, editar ajusta a diferença no goal/conta e no empréstimo realmente ligado; eliminar
repõe os efeitos registados uma única vez. A conta da despesa permanece a conta do goal.
O rollback `supabase/sql/rollback/35_goal_spend_mutations.sql` preserva auditoria financeira existente.

## Notable features
- Family model with real/fictitious members, bank accounts, categories, recurring transactions
- Step-based transaction wizard (IN/OUT/TRANSFER → member → account → amount → category)
- Dashboard with totals, per-member/category charts, pagination, EUR formatting
- Persistent auth (Supabase JS with localStorage, auto refresh)
- RLS strictly scoped by family membership

## Performance
- Server components for data fetching
- Pagination on transactions (20/page)
- Indexes on family_id/account_id/date/etc
- Loading skeletons for dashboard

## Currency
- Stored as numeric; formatted as EUR using `Intl.NumberFormat('pt-PT', 'EUR')`

## CRUD status
- Families, members, bank accounts, categories, transactions created via UI; goals/loans tables exist (UI minimal) and can be extended.

## Background jobs
- `recurring-runner` calls the SQL RPC `materialize_recurring_v1` (the single executor of due recurring transactions); the browser and `GET` no longer write recurrences, only the manual "Recalculate now" (POST `recalculate`) does.

