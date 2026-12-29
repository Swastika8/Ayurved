-- Run as the database owner after the clinic migrations in a new trial database.
-- Create this role once and assign a strong generated password separately.
create role clinic_app login noinherit nocreatedb nocreaterole noreplication nobypassrls;
-- The Worker's HTTP driver cannot set these, so they live on the role.
alter role clinic_app set statement_timeout='15s';
alter role clinic_app set lock_timeout='10s';
-- Backups leave out extensions and permissions, so set both again after a restore.
create extension if not exists pgcrypto with schema public;
revoke all on all functions in schema clinic_private from public;
grant usage on schema clinic_private to clinic_app;
grant execute on function clinic_private.dispatch(uuid,uuid,text,jsonb) to clinic_app;
