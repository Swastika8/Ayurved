-- The clinic's doctor has full administrative rights (quotation: Doctor = Admin).
-- Enroll future doctors as 'admin'. The 'doctor' role remains for staff without website, export or restore access.
begin;
insert into clinic_private.audit_log(actor_id,action,entity_id,details)
  select user_id,'staff-role-changed',user_id,'{"from":"doctor","to":"admin"}' from clinic_private.staff where role='doctor';
update clinic_private.staff set role='admin' where role='doctor';
update clinic_private.staff_enrollments set role='admin' where role='doctor';
commit;
