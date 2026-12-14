# Testes SQL (harness local)

> **Só para PostgreSQL local e descartável. NUNCA para produção nem para o Supabase de staging.**
> O `run.sh` cria e apaga bases de dados, cria os papéis `anon`/`authenticated`/`service_role` e o
> schema `auth`. Recusa correr sem `PGURL`, com um URL do Supabase, com um servidor que não esteja em
> socket Unix/loopback, ou com um utilizador que não seja superuser.

Valida a sério os ficheiros `supabase/sql/15`–`21c` (T207, T301–T305, T401–T403): aplica-os, chama as funções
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
3. Aplica `15`–`21`, `21b` e `21c`, cada um numa transação (como o SQL Editor), **duas vezes** (idempotência).
   Antes do primeiro `21b` guarda o `md5` de `pg_get_functiondef` + ACL das 5 funções que o `21b` redefine.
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
5. T306: `balance-concurrency.sh` — 20 sessões `psql` em paralelo chamam
   `apply_account_balance_delta_v1(+1)` no mesmo instante (depois 20 × ±1) e o saldo final tem de
   ser exato; corre também o antigo *read-modify-write* como controlo (perde atualizações; só
   informativo) e repõe o saldo. A versão para staging é `scripts/check-balance-concurrency.ts`.
6. Corre o rollback `21b` duas vezes e confirma que as 5 definições voltam a ser exatamente as de 14/17–20;
   depois os rollbacks `21` → `15` duas vezes e verifica-os (`90_rollback_check.sql`).
7. Volta a aplicar `15`–`21b` depois dos rollbacks.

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
