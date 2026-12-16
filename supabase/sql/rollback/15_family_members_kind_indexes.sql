-- Rollback de supabase/sql/15_family_members_kind_indexes.sql (T207). Idempotente.
-- NAO reverte o backfill de family_members.kind nem remove a coluna (aditivo; o codigo depende dela).
-- NAO toca em idx_transactions_family_date (pertence a 06/09, nao a este ficheiro).
-- Se os indices foram criados com CONCURRENTLY, tambem podem ser removidos com DROP INDEX CONCURRENTLY fora de transacao.

drop index if exists public.transactions_bank_account_date_idx;
drop index if exists public.family_members_family_user_uidx;
alter table public.family_members drop constraint if exists family_members_kind_check;
