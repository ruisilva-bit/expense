# Publicar os subsídios e o cartão de refeição

O Coolify publica a branch `main`. Aplicar a migração da base de dados **antes do merge** desta versão.
Os SQL deste projeto são manuais; o Dockerfile e o CI não executam migrações no Supabase.

## 1. Confirmar o destino e os pré-requisitos

No projeto Supabase usado pela app de produção, confirmar uma cópia de segurança recuperável.
Executar esta consulta de leitura no SQL Editor:

```sql
select
  to_regclass('public.monthly_close_account_rule_versions') is not null as tem_sql_33,
  to_regprocedure('public.confirm_monthly_close_v1(uuid,uuid,date,jsonb,jsonb)') is not null as tem_fecho,
  to_regprocedure('public.apply_goal_movement_v1(uuid,uuid,uuid,uuid,uuid,text,bigint,date,text,uuid,uuid,uuid)') is not null as tem_movimentos_atomicos;
```

As três colunas têm de ser `true`. Se alguma for `false`, verificar as migrações em falta antes de continuar.
Não repetir indiscriminadamente os SQL antigos.

## 2. Aplicar a migração 34

Copiar o conteúdo completo de `supabase/sql/34_meal_allowance_cards.sql` para uma nova consulta,
com `BEGIN;` antes e `COMMIT;` depois. Executar tudo de uma vez. Se houver erro, não fazer merge.
A migração acrescenta campos/tabelas e atualiza os RPCs; não recalcula fechos nem altera os seus montantes.
Não adicionar dados da demonstração.

Confirmar a instalação com esta consulta de leitura:

```sql
select
  to_regclass('public.goal_card_movements') is not null as tem_historico_cartao,
  exists (select 1 from information_schema.columns where table_schema='public' and table_name='goals' and column_name='card_pending_amount') as tem_valor_por_receber,
  exists (select 1 from information_schema.columns where table_schema='public' and table_name='monthly_close_settings' and column_name='meal_allowance_rules') as tem_regras_subsidio,
  to_regprocedure('public.apply_goal_card_repayment_v1(uuid,uuid,uuid,uuid,bigint,date,text,uuid)') is not null as tem_devolucoes,
  to_regprocedure('public.save_monthly_close_rules_v1(uuid,uuid,jsonb)') is not null as tem_gravacao_atomica_regras;
```

As cinco colunas têm de ser `true`.

## 3. Publicar

Com a migração confirmada e o CI verde, fazer merge da PR em `main`. Acompanhar o build no Coolify;
se a publicação automática não estiver ativa, usar **Redeploy**. Manter as variáveis reais do projeto:
`NEXT_PUBLIC_SUPABASE_URL` e `NEXT_PUBLIC_SUPABASE_ANON_KEY` no build, e a chave de serviço apenas
no servidor. Os valores falsos do CI e da demonstração não são a configuração de produção.

Depois do deploy, verificar login, Poupanças, Regras e a proposta do Fecho do mês.
Criar o goal da conjunta com disponível inicial zero e configurar os destinos dos subsídios nas Regras,
preservando as restantes regras. Não confirmar um fecho apenas para testar a publicação.

## 4. Janeiro já fechado

Guardar os rendimentos, linhas e ajustes originais. Antes de anular, verificar movimentos alterados,
valores gastos/libertados dos goals, meses posteriores fechados e devoluções já registadas.
O recálculo usa os saldos atuais dos goals, pelo que pode mudar outras afetações.

Quando estiver reconciliado, selecionar o janeiro do ano correto, anular, introduzir os rendimentos originais,
rever todos os destinos e confirmar novamente. Isto corrige a contabilidade da app; não repetir transferências
bancárias reais. Se a anulação devolver conflito, investigar os movimentos em vez de os apagar por SQL.

## Recuperação

Uma falha na transação da migração não deixa alterações parciais. O rollback 34 só pode ser aplicado
antes de existir histórico financeiro de cartão; depois disso, preservar os dados e fazer uma correção
incremental. Não reverter o schema depois de criar movimentos de cartão. O fecho de janeiro não é
alterado por este procedimento de publicação.
