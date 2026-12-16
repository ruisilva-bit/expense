# Deploy do fecho mensal (SQL 27 a 33 + código)

Estado: SQL 27, 28 e 29 aplicados e verificados no staging (`expenses-staging`); os SQL 30 (correções da revisão final) e 31 (despesas pagas com poupanças) ainda têm de ser aplicados e verificados no staging antes da produção (secções 2, 3 e 4). Este guia é para a produção. Nunca se aplica SQL sem backup e nunca se faz o deploy do código antes do SQL.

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
5. `supabase/sql/30_monthly_close_fixes.sql` (`goals.annual_since` e recorrentes de contas arquivadas)
6. `supabase/sql/31_paid_from_savings.sql` (`transactions.paid_from_savings` e marcação das despesas anteriores de "Terreno 🏡" e "Manutenção Carro" como pagas com poupanças). Obrigatório **antes** do código: `/api/dashboard` e `/api/transactions` leem a coluna.
7. `supabase/sql/32_paid_from_savings_ferias.sql` (marca as despesas anteriores de "Férias 🏖️✈️" como pagas com poupanças; exige o 31; no staging: 20 despesas).
8. `supabase/sql/33_account_rule_versions.sql` (valores fixos das contas por mês: tabela `monthly_close_account_rule_versions`, com uma versão `1970-01-01` por conta com o valor fixo atual). Obrigatório **antes** do código: `/api/dashboard`, `/api/monthly-close` e `/api/monthly-close/rules` leem a tabela nova. Verificar: `select count(*) from monthly_close_account_rule_versions` = `select count(*) from monthly_close_account_rules` (no staging: 3, Conjunta 650, Rui 150, Jéssica 150).
9. Verificar (secção 3).
10. Smoke test da app contra o staging (secção 4), só depois deploy do código em produção.

Ordem completa: … 31 → 32 → 33 → código.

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
- [ ] (30) `annual_since` preenchido nas 5 poupanças anuais (com a data do dia em que o 30 foi aplicado) e nulo nas outras.
- [ ] (30) `materialize_recurring_v1` ignora contas arquivadas: `select pg_get_functiondef('public.materialize_recurring_v1(date, uuid)'::regprocedure) like '%archived_at is not null%';` devolve `true`.
- [ ] (30) Regras recorrentes em contas arquivadas (query abaixo). No staging: 1 no Santander e 1 no Moey. Deixam de gerar movimentos; decidir se se apagam ou se passam para outra conta (ao mudar de conta ou desarquivar, as ocorrências em atraso são criadas na execução seguinte: acertar primeiro a "próxima data" da regra).

- [ ] (31) Coluna `transactions.paid_from_savings` existe (boolean, default false). Despesas marcadas por categoria (query abaixo). No staging: "Terreno 🏡" 58 (as 2 que já eram `spend` de uma poupança ficam como estavam, sem marca) e "Manutenção Carro" 8. Nenhuma linha marcada tem `goal_move_type` nem `goal_id`; os saldos e `sum(amount)` não mudam. Correr o 31 de novo não altera nada (`paid_from_savings_backfill` regista o que foi marcado e uma linha `done` por família).

```sql
select c.name as categoria, count(*) as marcadas,
       count(*) filter (where t.goal_move_type is not null or t.goal_id is not null) as com_poupanca
  from transactions t join categories c on c.id = t.category_id
 where t.paid_from_savings
 group by c.name;
```

```sql
select b.name as conta, rt.id, rt.description, rt.amount, rt.next_execution_date
  from recurring_transactions rt
  join bank_accounts b on b.id = rt.bank_account_id
 where b.archived_at is not null
 order by b.name;
```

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

## 4. Smoke test no staging e deploy do código

Antes da produção, correr a app desta branch contra o staging (deploy de pré-visualização com as variáveis do staging, ou `npm run dev` local com elas) e confirmar que estes pedidos respondem **200** (com sessão iniciada no browser, ou com `Authorization: Bearer <token>` como em `docs/agent-api.md`):

- [ ] `GET /api/monthly-close?familyId=<familyId>&month=2026-12-01` — proposta do fecho (rendimentos, transferências, poupanças, resto no Fundo de Emergência). Um 503 "ainda não está instalado" quer dizer que falta SQL; um 500 tem `requestId` para procurar no log.
- [ ] `GET /api/monthly-close/rules?familyId=<familyId>` — contas com regra e as poupanças da Conjunta.
- [ ] `GET /api/dashboard?familyId=<familyId>` — painel do mês (Conjunta por omissão) e `&scope=all`.
- [ ] Nos ecrãs: Contas, Regras, Fecho do mês (sem confirmar) e Painel abrem sem erro.
- [ ] Painel: "Por categoria" só com o gasto dos fixos; cartão "Pago com poupanças" com o terreno e a manutenção do carro nos meses em que existem.
- [ ] Editar uma despesa, marcar/desmarcar "Pago com poupanças (não conta nos valores fixos)" e confirmar no Painel.

Depois: merge e deploy da branch `claude/optimistic-dirac-8nqxv8` em produção e repetir o smoke test lá.

## 5. Depois do deploy

1. **Saldos: nada a fazer.** A app e a API deixaram de mostrar e de gerir os saldos das contas (nenhuma resposta da API os devolve e `POST`/`PATCH /api/bank-accounts` com `balance` são recusados com `400`). A base de dados continua a mantê-los internamente; não é preciso acertá-los.
2. **Contas arquivadas.** Moey, Moey Jé e Santander ficam escondidas dos seletores, totais e API do agente.
3. **Eventos.** Em Regras, carregar a lista de eventos do ano (nome, mês, dia opcional, valor). A poupança "Presentes/Eventos do mês" já está definida como destino.
4. **Agente.** Atualizar o agente a partir de `docs/agent-api.md` (rotas do fecho mensal; `paid_from_savings` nas transações; `savingsByCategory` e a vista anual `period=year` no painel; sem saldos nem histórico de rendimentos).
5. Fazer o primeiro fecho (ex.: dezembro de 2026) e conferir o resumo antes de confirmar. Se algo estiver errado, anular e confirmar de novo.

## 6. Rollback

Ordem: **anular os fechos, depois código, depois SQL**. O código antigo não sabe anular fechos, e reverter o SQL com o código novo ativo causa erros 5xx.

1. Anular os fechos confirmados **na app, antes de reverter o código** (Fecho do mês → anular), do mais recente para o mais antigo. Se o código já tiver sido revertido, anular no SQL Editor, um por fecho:

   ```sql
   select id, month from monthly_closes where status = 'confirmed' order by month desc;
   -- para cada fecho (user_id de um membro da família):
   select public.void_monthly_close_v1('<user_id>', '<family_id>', '<close_id>');
   ```
2. Reverter o código (`git revert` dos commits T701 a T709, `fix(final)` e `feat(poupanças)`/`feat(contas)` do pago com poupanças, e deploy).
2b. `supabase/sql/rollback/33_account_rule_versions.sql` (remove `monthly_close_account_rule_versions`; o histórico dos valores fixos por mês perde-se). **Primeiro rollback SQL**, logo depois do código. O código antigo volta a ler `monthly_close_account_rules`, onde a app nova foi escrevendo o valor em vigor no mês corrente.
3. `supabase/sql/rollback/32_paid_from_savings_ferias.sql` (desmarca só as linhas de Férias registadas pelo 32). Antes do rollback 31.
3b. `supabase/sql/rollback/31_paid_from_savings.sql` (remove `transactions.paid_from_savings` e `paid_from_savings_backfill`; as marcas perdem-se, incluindo as feitas na app). Primeiro, depois do código.
4. `supabase/sql/rollback/30_monthly_close_fixes.sql` (repõe o `materialize_recurring_v1` do 23b e remove `annual_since`).
5. `supabase/sql/rollback/29_accounts_owner_migration.sql`. **Recusa** correr se as contas Rui/Jéssica já estiverem em uso (empréstimos, poupanças, movimentos). Nesse caso, resolver primeiro essa utilização. Repõe nome da Conjunta, contas arquivadas, salários e metas a partir das tabelas de backup.
6. `supabase/sql/rollback/28_monthly_close_rpc.sql`
7. `supabase/sql/rollback/27_monthly_close_schema.sql`

Se for preciso voltar ao estado anterior por completo, restaurar o backup do passo 0.
