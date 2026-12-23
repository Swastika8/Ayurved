-- Enforce the append-only audit log and immutable prescriptions, even against the table owner.
begin;
create function clinic_private.reject_change()
returns trigger language plpgsql
set search_path=pg_catalog,pg_temp
as $$
begin
  raise exception '% is not allowed on %',tg_op,tg_table_name using errcode='42501';
end;
$$;
revoke all on function clinic_private.reject_change() from public;
create trigger audit_log_append_only before update or delete or truncate on clinic_private.audit_log
  for each statement execute function clinic_private.reject_change();
-- Deletes stay possible for a future retention purge; saved text can never be altered.
create trigger prescriptions_immutable before update on clinic_private.prescriptions
  for each statement execute function clinic_private.reject_change();
commit;
