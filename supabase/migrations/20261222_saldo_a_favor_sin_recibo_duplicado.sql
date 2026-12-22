-- El saldo a favor se imputa con el recibo que ya existe, sin crear otro.
--
-- Un cliente deja $ 200.000 y se le hace un recibo, que queda a cuenta. Al
-- facturarle, la app usaba ese saldo registrando un SEGUNDO recibo de
-- $ 200.000 con el valor "Saldo a favor". Las cuentas cerraban, pero se veían
-- dos cobros por una sola entrega de plata. Y como el primero seguía figurando
-- "sin imputar", se lo podía imputar otra vez (o anular) y ahí sí se perdía
-- plata: una factura cancelada por el doble de lo que el cliente entregó.
--
--   1. imputar_saldo_a_favor: aplica a la factura los recibos y notas de
--      crédito que el cliente ya tiene a cuenta. No crea recibos.
--   2. Un control: ni reimputar ni anular puede dejar el saldo a favor del
--      cliente por debajo de cero.
--   3. No se anula una factura que tiene notas de crédito imputadas.
--
-- No modifica ningún dato ya cargado. Se puede correr más de una vez.

-- ---------------------------------------------------------------------------
-- 1. Imputar lo que está a cuenta a una factura
-- ---------------------------------------------------------------------------
create or replace function public.imputar_saldo_a_favor(p_invoice_id uuid, p_monto numeric)
returns numeric
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_invoice invoices%rowtype;
  v_monto numeric(14,2) := round(p_monto, 2);
  v_falta numeric(14,2);
  v_disponible numeric(14,2);
  v_ya_usado numeric(14,2);
  v_libre numeric(14,2);
  v_toma numeric(14,2);
  v_credito record;
  v_detalle jsonb := '[]'::jsonb;
begin
  if not public.is_admin() then
    raise exception 'No autorizado: se requiere rol admin.';
  end if;
  if v_monto is null or v_monto <= 0 then
    raise exception 'El importe a imputar tiene que ser mayor a cero.';
  end if;

  select * into v_invoice from invoices where id = p_invoice_id;
  if not found then
    raise exception 'La factura no existe.';
  end if;

  -- Dos personas usando a la vez el saldo del mismo cliente: de a una.
  perform 1 from customers where id = v_invoice.customer_id for update;
  select * into v_invoice from invoices where id = p_invoice_id for update;

  if v_invoice.status <> 'EMITIDA' then
    raise exception 'La factura % no está emitida.', v_invoice.full_number;
  end if;
  if v_monto > v_invoice.total_amount - v_invoice.paid_amount - v_invoice.credited_amount then
    raise exception 'A la factura % le faltan pagar $ % y estás imputando $ %.', v_invoice.full_number,
      v_invoice.total_amount - v_invoice.paid_amount - v_invoice.credited_amount, v_monto;
  end if;

  v_disponible := public.customer_credit(v_invoice.customer_id);
  if v_monto > v_disponible then
    raise exception 'El cliente tiene $ % a favor y estás imputando $ %.', v_disponible, v_monto;
  end if;

  -- Lo que ya se usó con el valor "Saldo a favor" de otro recibo no está atado
  -- a ningún crédito en particular: se descuenta de los más viejos.
  select coalesce(sum(v.amount), 0) into v_ya_usado
    from receipt_values v
    join receipts r on r.id = v.receipt_id
   where r.customer_id = v_invoice.customer_id
     and r.status = 'REGISTRADO'
     and v.kind = 'SALDO_A_FAVOR';

  v_falta := v_monto;
  for v_credito in
    select * from (
      select 'RECIBO' as clase, r.id, r.full_number, r.receipt_date as fecha, r.created_at,
             r.total_amount - r.applied_amount - coalesce((
               select sum(c.amount) from receipt_changes c where c.receipt_id = r.id
             ), 0) as libre
        from receipts r
       where r.customer_id = v_invoice.customer_id and r.status = 'REGISTRADO'
      union all
      select 'NOTA', nc.id, nc.full_number, nc.issue_date, nc.created_at,
             nc.total_amount - nc.applied_amount
        from credit_notes nc
       where nc.customer_id = v_invoice.customer_id
         and nc.status = 'EMITIDA' and not nc.devuelve_fondos
    ) x
    where x.libre > 0
    order by x.fecha, x.created_at, x.id
  loop
    exit when v_falta <= 0;

    v_libre := v_credito.libre - least(v_credito.libre, v_ya_usado);
    v_ya_usado := v_ya_usado - least(v_credito.libre, v_ya_usado);
    continue when v_libre <= 0;

    v_toma := least(v_libre, v_falta);
    if v_credito.clase = 'RECIBO' then
      insert into receipt_allocations (receipt_id, invoice_id, amount)
      values (v_credito.id, p_invoice_id, v_toma)
      on conflict (receipt_id, invoice_id)
        do update set amount = receipt_allocations.amount + excluded.amount;
      update receipts set applied_amount = applied_amount + v_toma where id = v_credito.id;
      update invoices set paid_amount = paid_amount + v_toma where id = p_invoice_id;
    else
      -- applied_amount y credited_amount los pone al día el disparador.
      insert into credit_note_allocations (credit_note_id, invoice_id, amount)
      values (v_credito.id, p_invoice_id, v_toma)
      on conflict (credit_note_id, invoice_id)
        do update set amount = credit_note_allocations.amount + excluded.amount;
    end if;

    v_detalle := v_detalle || jsonb_build_object(
      'clase', v_credito.clase, 'comprobante', v_credito.full_number,
      'invoice', v_invoice.full_number, 'amount', v_toma);
    v_falta := v_falta - v_toma;
  end loop;

  if v_falta > 0 then
    raise exception 'No se encontraron comprobantes a cuenta para cubrir $ %.', v_falta;
  end if;

  insert into imputacion_log (circuito, parte_id, parte_nombre, antes, despues, motivo, created_by)
  values ('VENTAS', v_invoice.customer_id, v_invoice.customer_name, '{}'::jsonb,
          jsonb_build_object('agregado', v_detalle),
          'Saldo a favor imputado a la factura ' || v_invoice.full_number, auth.uid());

  return v_monto;
end;
$function$;

revoke all on function public.imputar_saldo_a_favor(uuid, numeric) from public, anon;
grant execute on function public.imputar_saldo_a_favor(uuid, numeric) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. El mismo saldo no se usa dos veces
-- ---------------------------------------------------------------------------
-- Se controla al final de la transacción (deferred) porque reimputar borra y
-- vuelve a escribir: en el medio los números no cierran, y está bien.
-- Solo salta cuando el cambio ACHICA lo que hay a cuenta, así una cuenta que
-- ya quedó mal se puede corregir.
create or replace function public._controlar_saldo_a_favor()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_credito numeric(14,2) := public.customer_credit(new.customer_id);
  v_usado_en text;
begin
  if v_credito >= 0 then
    return null;
  end if;

  select string_agg(distinct r.full_number, ', ') into v_usado_en
    from receipt_values v
    join receipts r on r.id = v.receipt_id
   where r.customer_id = new.customer_id
     and r.status = 'REGISTRADO'
     and v.kind = 'SALDO_A_FAVOR';

  raise exception 'No se puede: el saldo a favor de % ya está usado%, y quedaría usado dos veces ($ % de más).',
    new.customer_name,
    case when v_usado_en is null then '' else ' en ' || v_usado_en end,
    -v_credito;
end;
$function$;

revoke all on function public._controlar_saldo_a_favor() from public, anon, authenticated;

drop trigger if exists receipts_saldo_a_favor_no_negativo on receipts;
create constraint trigger receipts_saldo_a_favor_no_negativo
after update on receipts
deferrable initially deferred
for each row
when (
  old.status = 'REGISTRADO'
  and (
    new.total_amount - new.applied_amount < old.total_amount - old.applied_amount
    or (new.status <> 'REGISTRADO' and old.total_amount > old.applied_amount)
  )
)
execute function public._controlar_saldo_a_favor();

drop trigger if exists credit_notes_saldo_a_favor_no_negativo on credit_notes;
create constraint trigger credit_notes_saldo_a_favor_no_negativo
after update on credit_notes
deferrable initially deferred
for each row
when (new.applied_amount > old.applied_amount)
execute function public._controlar_saldo_a_favor();

-- ---------------------------------------------------------------------------
-- 3. Anular una factura no se lleva puesta una nota de crédito
-- ---------------------------------------------------------------------------
create or replace function public._factura_con_nc_no_se_anula()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
begin
  raise exception 'La factura % tiene notas de crédito imputadas por $ %. Sacá esa imputación desde Imputaciones antes de anularla.',
    new.full_number, new.credited_amount;
end;
$function$;

drop trigger if exists invoices_con_nc_no_se_anula on invoices;
create trigger invoices_con_nc_no_se_anula
before update of status on invoices
for each row
when (new.status = 'ANULADA' and old.status <> 'ANULADA' and new.credited_amount > 0)
execute function public._factura_con_nc_no_se_anula();

notify pgrst, 'reload schema';
