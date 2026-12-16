# Deploy do fecho mensal (SQL 27 a 29 + código)

Estado: SQL 27, 28 e 29 aplicados e verificados no staging (`expenses-staging`). Este guia é para a produção. Nunca se aplica SQL sem backup e nunca se faz o deploy do código antes do SQL.

## 0. Antes de começar

- [ ] Backup completo da produção (`pg_dump` ou backup do painel Supabase). Guardar o ficheiro fora do Supabase.
- [ ] Anotar os números de referência (query abaixo) para comparar no fim.

```sql
select (select count(*) from transactions) as transacoes,
       (select sum(amount) from transactions) as soma_montantes,
       (select sum(balance) from bank_accounts) as soma_saldos,
       (select count(*) from transactions where type::text = 'income') as rendimentos;
```

No staging: 685 transações, soma 127053.04, saldos 1537.23, 91 rendimentos. Em produção os valores devem ser os mesmos, ou anotar os que forem.

## 1. Pré-requisito: SQL 15 a 26 já aplicados?

Confirmar em `supabase_migrations.schema_migrations` (ou `list_migrations`). Se a produção ainda não os tem, aplicar por esta ordem, um a um (SQL antes do código, sem saltar):

15, 16, 17, 18, 19, 20, 21, 21b, 22, 23a, 23, 21c, 23b, 24, 25, 26.

Notas, tal como foi feito no staging:

- `23a_legacy_orphans.sql` limpa órfãos legados que bloqueiam o 23 e o 23b. No staging o 23 foi corrido, depois o 23a, depois o 23 outra vez.
- `21b` e `23b` são ficheiros grandes: no staging foram aplicados em partes (21b em 2, 23b em 3), cortando só entre instruções e mantendo cada bloco `DO`/função inteiro.
- `22b_schedule_materialize_recurring.sql` não tem instruções executáveis: é a ação humana de agendar o `pg_cron` (ou manter o runner Edge).
- Cada ficheiro tem o rollback em `supabase/sql/rollback/`.

Se a produção já tem 26 aplicado, saltar para o passo 2.

## 2. Ordem do fecho mensal

1. Backup (passo 0).
2. `supabase/sql/27_monthly_close_schema.sql`
3. `supabase/sql/28_monthly_close_rpc.sql`
4. `supabase/sql/29_accounts_owner_migration.sql` (um único bloco `DO`; falha inteiro e sem alterações se algum nome não existir exatamente uma vez)
5. Verificar (secção 3).
6. Só depois, deploy do código.

Cada ficheiro corre numa transação (SQL Editor ou `apply_migration`). Se algum der erro, parar e não avançar; ver Rollback.

## 3. Verificação após o 29 (lista para a produção)

- [ ] Conta "Conjunta" existe, com o id da antiga "Novo Banco" (`accounts_owner_migration_backup`, `kind = 'conjunta'`, `previous->>'name' = 'Novo Banco'`) e `owner_member_id` nulo.
- [ ] "Moey", "Moey Jé 🐢" e "Santander" têm `archived_at` preenchido.
- [ ] Existem as contas "Rui" e "Jéssica" com `owner_member_id` preenchido, e `account_members` tem os dois utilizadores em ambas (4 linhas).
- [ ] 8 rendimentos "Salário" movidos para a Conjunta: `legacy_salary_move_backup` com 8 linhas, todas agora na Conjunta.
- [ ] Número de transações igual ao anotado; `sum(amount)` igual; `sum(bank_accounts.balance)` igual (o 29 não mexe em saldos).
- [ ] "Fundo de Emergência" com `target_amount` e `deadline` nulos.
- [ ] `is_annual = true` em Selo Audi, Seguro Audi, Seguro Moto, Selo Opel e Seguro Opel (5 no total).
- [ ] `monthly_close_settings`: remainder = Fundo de Emergência, events = Presentes/Eventos do mês.
- [ ] Regras de conta: Conjunta 650, Rui 150, Jéssica 150. Regras de poupança: Férias 120, Manutenção Carros 55.
- [ ] `reference_month` preenchido em todos os rendimentos (contagem de nulos = 0).
- [ ] RLS ativo em todas as tabelas novas (6 `monthly_close*` e as 2 de backup) e 0 políticas em `public`.
- [ ] `confirm_monthly_close_v1` e `void_monthly_close_v1` existem, `SECURITY DEFINER`, executáveis só por `service_role`.

```sql
select
 (select count(*) from transactions) tx,
 (select sum(amount) from transactions) soma,
 (select sum(balance) from bank_accounts) saldos,
 (select count(*) from legacy_salary_move_backup) salarios_backup,
 (select count(*) from bank_accounts where name in ('Moey','Moey Jé 🐢','Santander') and archived_at is not null) arquivadas,
 (select count(*) from transactions where type::text='income' and reference_month is null) ref_nulos,
 (select count(*) from pg_policies where schemaname='public') politicas;
```

## 4. Deploy do código

Depois da verificação: merge e deploy da branch `claude/optimistic-dirac-8nqxv8`. Smoke test: Contas, Regras, Fecho do mês (sem confirmar) e Painel.

## 5. Depois do deploy

1. **Saldos reais.** No ecrã Contas, usar "ajustar saldo" na Conjunta, na Rui e na Jéssica para os saldos reais do Revolut. O 29 criou Rui e Jéssica com saldo 0 e não alterou a Conjunta.
2. **Contas arquivadas.** Moey, Moey Jé e Santander ficam escondidas dos seletores, totais e API do agente. Se tiverem saldo residual, ajustar a zero ou ignorar.
3. **Eventos.** Em Regras, carregar a lista de eventos do ano (nome, mês, dia opcional, valor). A poupança "Presentes/Eventos do mês" já está definida como destino.
4. **Agente.** Atualizar o agente a partir de `docs/agent-api.md` (rotas do fecho mensal).
5. Fazer o primeiro fecho (ex.: dezembro de 2026) e conferir o resumo antes de confirmar. Se algo estiver errado, anular e confirmar de novo.

## 6. Rollback

Ordem: **código primeiro, SQL depois**. Reverter o SQL com o código novo ativo causa erros 5xx.

1. Reverter o código (`git revert` dos commits T701 a T708 e deploy).
2. Anular os fechos confirmados na app, se existirem, antes de fazer o rollback do SQL.
3. `supabase/sql/rollback/29_accounts_owner_migration.sql`. **Recusa** correr se as contas Rui/Jéssica já estiverem em uso (empréstimos, poupanças, movimentos). Nesse caso, resolver primeiro essa utilização. Repõe nome da Conjunta, contas arquivadas, salários e metas a partir das tabelas de backup.
4. `supabase/sql/rollback/28_monthly_close_rpc.sql`
5. `supabase/sql/rollback/27_monthly_close_schema.sql`

Se for preciso voltar ao estado anterior por completo, restaurar o backup do passo 0.
