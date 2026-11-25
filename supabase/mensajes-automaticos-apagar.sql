-- Apaga TEMPORALMENTE los WhatsApp que salen solos. Se vuelve a prender con
-- mensajes-automaticos-prender.sql. No es una migración: se corre a pedido.
--
-- Apaga: el link de seguimiento al crear una OT, el aviso de cambio de estado
-- y los recordatorios diarios.
-- NO toca lo que se manda con un botón: presupuestos, reenvío del link,
-- autorización de cambio de precio, reclamo de retenciones, facturas.
--
-- Se apaga acá y no con "Apagar el envío" de Mensajes: aquello frena también
-- los manuales y deja todo en cola, que sale de golpe al volver a prenderlo.

begin;

alter table public.work_orders disable trigger work_orders_enqueue_created;
alter table public.work_orders disable trigger work_orders_enqueue_status;

select cron.alter_job(jobid, active := false) from cron.job where jobname = 'recordatorios';

-- Lo automático que ya esperaba en la cola no sale.
update public.notifications
   set status = 'DESCARTADO',
       last_error = 'Mensajes automáticos desactivados temporalmente.'
 where status = 'PENDIENTE'
   and kind::text in ('LINK_SEGUIMIENTO', 'CAMBIO_ESTADO', 'RECORDATORIO');

commit;

-- Control: los tres tienen que decir APAGADO.
select t.tgname::text as mensaje, case when t.tgenabled = 'D' then 'APAGADO' else 'PRENDIDO' end as estado
  from pg_trigger t
 where t.tgrelid = 'public.work_orders'::regclass
   and t.tgname in ('work_orders_enqueue_created', 'work_orders_enqueue_status')
union all
select jobname::text, case when active then 'PRENDIDO' else 'APAGADO' end from cron.job where jobname = 'recordatorios';
