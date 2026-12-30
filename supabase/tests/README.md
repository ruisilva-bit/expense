# Testes SQL (harness local)

> **Só para PostgreSQL local e descartável. NUNCA para produção nem para o Supabase de staging.**
> O `run.sh` cria e apaga bases de dados, cria os papéis `anon`/`authenticated`/`service_role` e o
> schema `auth`. Recusa correr sem `PGURL`, com um URL do Supabase, com um servidor que não esteja em
> socket Unix/loopback, ou com um utilizador que não seja superuser.

Valida a sério os ficheiros `supabase/sql/15`–`26` (T207, T301–T305, T401–T408, T602, T604): aplica-os, chama as funções
diretamente e confirma saldos, `remaining_amount`, metas e linhas com `ASSERT`.

## Como correr

Precisa de um PostgreSQL 16 local com um superuser (por exemplo, um cluster criado com `initdb` numa
pasta temporária):

```bash
PGURL='postgresql://postgres@localhost:5432/postgres' supabase/tests/run.sh
# ou por socket Unix:
PGURL='host=/caminho/do/socket port=55432 user=postgres dbname=postgres' supabase/tests/run.sh
```

`KEEP_DB=1` mantém a base temporária (`homefund_test_<pid>_<epoch>`) para depuração.
Termina com `RESULT: OK` (código 0) ou `RESULT: FAILED` (código 1).

## O que faz, por ordem

1. Cria uma base temporária e aplica `00_supabase_shim.sql`: imita só o que os SQL do repo precisam
   do Supabase (`auth.users`, `auth.uid()`, papéis da API, `pgcrypto`, e os privilégios por omissão
   do Supabase em `public` — tudo concedido a `anon`/`authenticated`/`service_role`, para que os
   `REVOKE` dos ficheiros sejam realmente testados).
2. Aplica os SQL legados `01`–`14` instrução a instrução e **reporta** os erros sem parar (ver abaixo).
3. Aplica `15`–`21`, `21b`, `21c`, `22`, `23`, `23a`, `23b`, `24`, `25`, `26`, `27`, `28`, `29`, `30`, `31`, `32` e `33`, cada um numa transação (como o SQL Editor), **duas vezes** (idempotência).
   Antes do primeiro `21b` guarda o `md5` de `pg_get_functiondef` + ACL das 5 funções que o `21b` redefine;
   antes do primeiro `23b`, o mesmo para as 5 que o `23b` redefine; antes do primeiro `30`, o mesmo para
   `materialize_recurring_v1`.
4. Corre os testes `NN_*.sql` (10–89) por ordem:
   - `10_finance_rpc_test.sql` — `apply_account_balance_delta_v1`, `apply_loan_remaining_delta_v1`,
     `create_transaction_v1` (normal, despesa com empréstimo, transferência), `update_transaction_v1`
     (montante, conta, tipo, empréstimo, transferência, movimento de meta, leitura desatualizada → 409),
     `delete_transaction_v1` (normal, empréstimo, transferência, meta allocate/release, meta de outra
     família → 404) e `record_loan_payment_v1`/`delete_loan_payment_v1` (com e sem conta, legado,
     montante acima do remanescente → 400). Cada erro esperado confirma SQLSTATE + chave da mensagem e
     que **nada** mudou (saldos, empréstimos, metas, linhas). Os payloads `jsonb` usam exatamente as
     chaves enviadas pelo TypeScript (`src/server/transactions/payload.ts`, `update-plan.ts`,
     `delete-plan.ts`, `src/server/loans/payment-rpc.ts`).
   - `20_privileges_test.sql` — `EXECUTE` revogado a `anon`/`authenticated` e concedido a
     `service_role` (`has_function_privilege` e chamadas reais com `SET ROLE`), `SECURITY DEFINER`
     com `search_path` fixo.
   - `30_family_members_kind_test.sql` — SQL 15 com dados: backfill de `kind` (só `app_metadata`),
     índice único só sem duplicados, `CHECK` fica `NOT VALID` com valores inválidos.
   - `40_transaction_metadata_test.sql` — SQL 21 (T401): remove o 21, insere transações com cada tipo de tag
     (goal, goal-move, transfer com/sem lado, loan, recurring, hex maiúsculo, tags mal formadas, nomes de tag
     em maiúsculas, sem tag), volta a aplicar o 21 e confirma as colunas; 2.ª execução reescreve 0 linhas;
     não sobrescreve colunas existentes; checks, índices (recurring não único), relatório de duplicados e cobertura.
   - `41_rpc_dual_write_test.sql` — SQL 21b (T402): cada RPC preenche as colunas certas e as descrições/tags
     ficam iguais (`create_transaction_v1` normal/empréstimo/transferência, tags com outro id → 400;
     `update_transaction_v1` normal — `loan_id` segue a tag, as outras colunas mantêm-se —, transferência e
     meta; `apply_goal_movement_v1` allocate/spend com e sem empréstimo; `record_loan_payment_v1` sem `loan_id`);
     `delete_transaction_v1`/`delete_loan_payment_v1` leem primeiro as colunas e só depois as tags; no fim,
     coluna ⇔ tag em todas as linhas escritas.
   - `42_rpc_read_columns_test.sql` — SQL 21c (T403): `update_transaction_v1` lê as colunas primeiro (linhas só com
     coluna, só com tag, com ambas): meta, transferência (linhas ligadas por `transfer_id`/`transfer_side` sem tags),
     empréstimo; editar uma ocorrência recorrente mantém `recurring_id`/data **e** repõe a tag `[recurring:]`
     (normal e movimento de meta); no ramo normal `goal_id`/`goal_move_type` seguem a tag de meta removida.
   - `43_materialize_recurring_test.sql` — SQL 22 (T404): reaplicar o 22 com duplicados de ocorrências (deixados por
     40/42) não cria o índice único nem falha (NOTICE); depois de os resolver, o índice é criado. Funções auxiliares
     iguais ao TypeScript (`recurrence_next_occurrence_v1` com os casos de `src/lib/recurrence.test.ts`,
     `recurring_occurrence_id_v1` com os vetores de `src/server/recurring/occurrence-id.test.ts`).
     `materialize_recurring_v1`: 4 ocorrências mensais em atraso (31/28/31/30), linhas iguais às do caminho TS (id,
     descrição com `[members:]` + `[recurring:]`, colunas, categoria, `assigned_to`, autor), 2.ª chamada cria 0 e não
     muda nada; receita com `[goal:]` (saldo e meta), empréstimo (só da própria família), sem categoria
     (`Recurring`), tag `[recurring:]` da regra substituída; ocorrências já existentes (só tag, outra conta, linha do
     TS) não duplicam; anual 29 fev → 28 fev, `anchor_day` NULL preenchido, `created_by` NULL → owner, regra futura,
     `p_family_id`; `p_today` NULL = hoje em Europe/Lisbon; o índice único recusa uma 2.ª linha da mesma ocorrência.
   - `44_legacy_retirement_step1_test.sql` — SQL 23 (T406): FK de `account_members`/`transactions`/`goals`/`loans`
     `account_id` em `bank_accounts` (validadas, ON DELETE cascade / set null), colunas legadas nullable, insert sem
     `account_id`/`user_id`/`category`, id só em `accounts` recusado; órfãos (linha só no espelho) → NOTICE e a FK
     fica em `accounts`, nada apagado; FK com outro nome encontrada por `pg_constraint`; rollback com e sem NULLs.
   - `45_rpc_no_legacy_test.sql` — SQL 23b (T407), numa família própria com contas SEM espelho em `accounts`:
     `create_transaction_v1` (normal com empréstimo, transferência), `update_transaction_v1` (linha antiga com
     colunas legadas movida de conta → `account_id`/`category` limpos; transferência), `apply_goal_movement_v1`
     (allocate e spend com empréstimo — antes falhava sem espelho), `record_loan_payment_v1` e
     `materialize_recurring_v1`: nenhuma linha com `account_id`/`user_id`/`category`, nenhuma linha nova em
     `accounts`, saldos/empréstimos/metas/tags iguais. Parte A: `loans.bank_account_id` com FK (cascade) validada,
     índice e back-fill a partir de `account_id` (idempotente, nunca sobrescreve). Guarda: o 23b recusa correr com
     `account_members.account_id` ainda a referenciar `accounts`.
   - `47_category_budgets_test.sql` — SQL 25 (T602): `category_budgets` (RLS ligada sem políticas, `monthly_amount > 0`,
     um orçamento por categoria, cascade); `category_spend_v1` só soma despesas (inclui `spend` de metas; exclui
     receitas, transferências, `allocate`/`release`, sem categoria, fora do período, outra família/conta), soma
     2500 linhas sem limite de 1000, `EXECUTE` só para `service_role`; `anon`/`authenticated` não leem a tabela.
   - `48_dashboard_totals_test.sql` — SQL 26 (T604): `dashboard_totals_v1` com EXATAMENTE a fixture de
     `src/lib/dashboard-totals.test.ts` e os mesmos valores esperados (paridade com o cálculo antigo por linhas):
     movimentos de meta (colunas e tags; `spend` conta como despesa), lados de transferência (tipo, coluna/tag só com
     id de transferência, linha de `transfers`, descrição), empréstimos, limites de datas inclusivos, subconjunto de
     contas, outra família, filtro de membros (`[members:]` ganha a `assigned_to`), totais por mês, 2500 linhas sem
     limite de 1000, `EXECUTE` só para `service_role`.
   - `52_monthly_close_fixes_test.sql` — SQL 30: reaplica o 30 (o 43 repôs o corpo do 23b), `goals.annual_since`
     (back-fill com `current_date` só nas anuais sem data; trigger ao mudar `is_annual`), `materialize_recurring_v1`
     continua `SECURITY DEFINER`/`search_path`/`EXECUTE` só para `service_role` e não materializa regras de contas
     arquivadas (nem avança a data); desarquivada, a regra recupera as ocorrências em atraso.
   - `53_paid_from_savings_test.sql` — SQL 31: `transactions.paid_from_savings` (boolean, NOT NULL, default false),
     tabela `paid_from_savings_backfill` deny-all; o back-fill marca só as despesas de 'Terreno 🏡' / 'Manutenção Carro'
     (nomes exatos, por família; não toca em movimentos de meta, receitas, outras categorias nem saldos) e uma nova
     execução não volta a marcar linhas desmarcadas nem marca despesas novas.
   - `54_paid_from_savings_ferias_test.sql` — SQL 32: marca só as despesas de 'Férias 🏖️✈️' (nome exato; não toca em
     movimentos de meta, receitas, quase-nomes nem já marcadas); uma segunda execução não altera nada e uma família
     sem a categoria só recebe o marcador.
   - `55_account_rule_versions_test.sql` — SQL 33: uma versão `1970-01-01` por conta com regra (o valor fixo atual),
     RLS sem políticas e sem privilégios para anon/authenticated, nova execução não repõe versões apagadas, o valor em
     vigor é o da versão com maior `effective_from` ≤ mês (650 até nov, 800 em dez, 700 a partir de jan), dia 1 e
     montante ≥ 0 obrigatórios, versões apagadas com a conta.
   Desde o 23b, os testes 10/43 esperam colunas legadas a NULL; o 43 reaplica o 23b depois de reaplicar o 22; o 44
   testa o caminho NOT NULL do rollback 23 numa transação desfeita (apaga temporariamente as linhas com NULL).
5. T306: `balance-concurrency.sh` — 20 sessões `psql` em paralelo chamam
   `apply_account_balance_delta_v1(+1)` no mesmo instante (depois 20 × ±1) e o saldo final tem de
   ser exato; corre também o antigo *read-modify-write* como controlo (perde atualizações; só
   informativo) e repõe o saldo. A versão para staging é `scripts/check-balance-concurrency.ts`.
   T404: `materialize-concurrency.sh` — 10 sessões chamam `materialize_recurring_v1` e 4 imitam o caminho TS
   (insert com id determinístico, delta só se inseriu) ao mesmo tempo, para uma regra diária com 60 ocorrências em
   atraso: 60 linhas, 60 inserções reportadas no total, saldo exato; uma 3.ª chamada cria 0; com a regra bloqueada
   por outra sessão, a chamada devolve 0 de imediato (`SKIP LOCKED`).
   T703: `monthly-close-concurrency.sh` — 2 sessões chamam `confirm_monthly_close_v1` para o mesmo mês ao mesmo
   tempo: exatamente 1 fecho, a outra recebe HF409 `close_already_exists`, saldos aplicados uma só vez.
6. Corre o rollback `33` duas vezes (tabela das versões removida, `monthly_close_account_rules` mantida), o rollback `32` duas vezes (marcas de Férias removidas) e o rollback `31` duas vezes (coluna e tabela de back-fill removidas), o rollback `30` duas vezes (`materialize_recurring_v1` volta a ser exatamente a do 23b; `annual_since` e o
   trigger removidos), o rollback `29` duas vezes, o rollback `28` duas vezes (funções e colunas `key`/`previous_deadline` removidas), o rollback `27` duas vezes, o rollback `26` duas vezes (função removida), o rollback `25` duas vezes (função e tabela removidas), o rollback `24` e o rollback `23b` duas vezes (as 5 definições voltam a ser exatamente as de 21b/21c/20/22), o rollback `23` duas vezes (FK de volta a `accounts`, `NOT NULL` reposto só onde não há NULLs) e o rollback `22` duas vezes (função e índice removidos, `anchor_day` fica) e o rollback `21c`/`21b` duas vezes e confirma que as 5 definições voltam a ser exatamente as de 14/17–20;
   depois os rollbacks `21` → `15` duas vezes e verifica-os (`90_rollback_check.sql`).
7. Volta a aplicar `15`–`33` depois dos rollbacks.

## Problemas conhecidos nos SQL legados (01–14)

Não foram alterados (são histórico; a BD real terá chegado ao estado atual por outro caminho — confirmar no CP0). Numa base
vazia, aplicados por ordem:

- `07_families_rls.sql`: as políticas `goals insert|update|delete` e `loans insert|update|delete` já
  existem (criadas por `02_rls.sql` nas tabelas legadas com o mesmo nome) → 6 erros
  `policy … already exists`. Num SQL Editor (uma transação) o ficheiro inteiro falharia.
- `11_transfer_internal_refactor.sql`: `max(uuid)` não existe no PostgreSQL → o passo 3 (criar
  `transfers` a partir das tags) falha sempre, mesmo sem dados.
- As tabelas `transactions`, `goals` e `loans` são as legadas de `01` com colunas novas: continuam
  com `account_id NOT NULL → accounts`, `goals.user_id NOT NULL`, `transactions.category NOT NULL`,
  `CHECK (amount >= 0)`. As funções 14/17/19/20 escrevem as colunas legadas por isso.
- `family_members.kind` não é criada por nenhum SQL anterior a `15` (é o `15` que a garante).

## SQL 34 — subsídios e cartão

O harness inclui a migração 34 (duas aplicações), `56_meal_allowance_cards_test.sql`,
`goal-card-concurrency.sh` e o rollback 34 antes dos restantes rollbacks. Verifica entrada direta
na conjunta, cartão sem saldo disponível, devoluções e anulações, acumulação entre meses,
idempotência, regras preservadas quando omitidas e proteção de histórico/conta.

## Despesas de poupanças — edição e eliminação

O harness aplica `supabase/migrations/20261230154612_goal_spend_mutations.sql` duas vezes,
corre `57_goal_spend_mutations_test.sql` e `goal-spend-concurrency.sh` e verifica o rollback.
Inclui restituição única, edições concorrentes, limite de dívida zero, mudança de empréstimo,
acesso entre famílias/contas, falhas tardias de auditoria e o fluxo janeiro/Santander completo.
Os testes correm apenas em PostgreSQL local descartável; não alteram a base de produção.
