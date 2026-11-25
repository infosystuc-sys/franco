-- Vuelve a prender lo que apagó mensajes-automaticos-apagar.sql. Los avisos de
-- las OT que se crearon o cambiaron de estado mientras tanto no salen.

begin;

alter table public.work_orders enable trigger work_orders_enqueue_created;
alter table public.work_orders enable trigger work_orders_enqueue_status;

select cron.alter_job(jobid, active := true) from cron.job where jobname = 'recordatorios';

commit;

-- Control: los tres tienen que decir PRENDIDO.
select t.tgname::text as mensaje, case when t.tgenabled = 'D' then 'APAGADO' else 'PRENDIDO' end as estado
  from pg_trigger t
 where t.tgrelid = 'public.work_orders'::regclass
   and t.tgname in ('work_orders_enqueue_created', 'work_orders_enqueue_status')
union all
select jobname::text, case when active then 'PRENDIDO' else 'APAGADO' end from cron.job where jobname = 'recordatorios';
