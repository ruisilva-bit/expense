-- T207 / SQL 15: family_members.kind (coluna, backfill, valores), unicidade (family_id, user_id) e indices.
--
-- PROPOSITO
--   1. Garantir a coluna public.family_members.kind (o codigo usa-a, mas nenhum SQL anterior a cria).
--   2. Backfill de kind nulo: 'system' se auth.users.raw_app_meta_data->>'homefund_member_kind' = 'system'
--      (fonte de verdade, igual a resolveMemberKind em src/lib/member-kind-resolve.ts); restantes ficam 'human'.
--   3. CHECK (kind in ('human','system')), criado NOT VALID e validado a seguir (so se nao houver violacoes).
--   4. Indice unico (family_id, user_id) - APENAS se nao houver duplicados (nunca apaga dados).
--   5. Indice de desempenho transactions (bank_account_id, date).
--
-- NOTA: os valores de kind sao 'human' | 'system' (tipo FamilyMemberKind no codigo), e nao 'owner'/'member'
--   como dizia o texto de T207; o papel (owner/member) vive na coluna role.
-- NOTA: o indice transactions (family_id, date) ja existe como idx_transactions_family_date
--   (06_families_schema.sql / 09_create_families_table.sql); nao se cria um duplicado aqui.
--
-- PRE-CONDICOES
--   - CP0 feito (resultados de kind nulo e de duplicados conhecidos). Tabelas family_members, transactions
--     e auth.users existentes. Executar com um papel que leia auth.users (ex.: postgres no SQL Editor).
--   - Aplicar ANTES do deploy do codigo de T206.
--
-- COMO APLICAR (humano, manualmente; idempotente - pode correr-se duas vezes)
--   Colar no SQL Editor do Supabase (ou psql -f). Corre numa unica transacao implicita; por isso usa
--   CREATE INDEX normal (nao CONCURRENTLY), que bloqueia escritas na tabela durante a criacao. Se transactions
--   for grande, correr as duas instrucoes CREATE INDEX da secao 5 FORA de transacao e com CONCURRENTLY
--   (uma de cada vez, sem BEGIN), e depois correr o resto do ficheiro.
--
-- COMO VERIFICAR
--   select count(*) from public.family_members where kind is null;                         -- esperado 0
--   select kind, count(*) from public.family_members group by kind;
--   select conname, convalidated from pg_constraint where conname = 'family_members_kind_check';  -- convalidated = t
--   select indexname from pg_indexes where indexname in
--     ('family_members_family_user_uidx','transactions_bank_account_date_idx');             -- ver notas de duplicados
--   Duplicados (se o indice unico nao foi criado, resolver manualmente e voltar a correr):
--     select family_id, user_id, count(*), array_agg(id) from public.family_members
--      where user_id is not null group by family_id, user_id having count(*) > 1;
--   explain select * from public.transactions where bank_account_id = '<id>' and date between '2025-01-01' and '2025-12-31';
--
-- ROLLBACK: supabase/sql/rollback/15_family_members_kind_indexes.sql (o backfill nao se reverte; e aditivo).

-- 1) Coluna (text; o codigo faz fm.kind::text, logo e compativel com text ou enum).
alter table public.family_members add column if not exists kind text;

-- 2) Backfill (so linhas nulas).
-- 2a) system, a partir do app_metadata do utilizador Auth (nao confiar em user_metadata).
update public.family_members fm
   set kind = 'system'
  from auth.users u
 where fm.kind is null
   and fm.user_id = u.id
   and u.raw_app_meta_data ->> 'homefund_member_kind' = 'system';

-- 2b) restantes nulos (incluindo user_id nulo ou utilizador Auth inexistente): human.
update public.family_members
   set kind = 'human'
 where kind is null;

-- 3) Restricao de valores. Criar NOT VALID (rapido), depois validar.
do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'family_members_kind_check'
       and conrelid = 'public.family_members'::regclass
  ) then
    alter table public.family_members
      add constraint family_members_kind_check
      check (kind::text in ('human', 'system')) not valid;
  end if;
end
$$;

do $$
begin
  if exists (
    select 1 from public.family_members
     where kind is not null and kind::text not in ('human', 'system')
  ) then
    raise notice 'family_members.kind tem valores fora de (human, system); family_members_kind_check fica NOT VALID. Corrigir os dados e voltar a correr.';
  elsif exists (
    select 1 from pg_constraint
     where conname = 'family_members_kind_check'
       and conrelid = 'public.family_members'::regclass
       and not convalidated
  ) then
    alter table public.family_members validate constraint family_members_kind_check;
  end if;
end
$$;

-- 4) Unicidade (family_id, user_id), so se nao houver duplicados. Nunca apaga linhas.
--    user_id nulo e excluido (membros sem conta Auth).
do $$
begin
  if exists (
    select 1 from public.family_members
     where user_id is not null
     group by family_id, user_id
    having count(*) > 1
  ) then
    raise notice 'Existem duplicados (family_id, user_id) em family_members; indice unico NAO criado. Ver query de duplicados no cabecalho, resolver manualmente e voltar a correr.';
  else
    create unique index if not exists family_members_family_user_uidx
      on public.family_members (family_id, user_id)
      where user_id is not null;
  end if;
end
$$;

-- 5) Indice de desempenho (ver nota do cabecalho sobre CONCURRENTLY).
create index if not exists transactions_bank_account_date_idx
  on public.transactions (bank_account_id, date);
