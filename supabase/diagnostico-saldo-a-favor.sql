-- Solo lee, no modifica nada. Muestra los recibos de Corvalán y, de todos los
-- clientes, las cuentas donde el saldo a favor quedó usado de más.
-- La búsqueda es por "corval": si el cliente figura con otro nombre, cambiarla
-- en el renglón marcado.
with clientes as (
  select c.id, c.name, public.customer_credit(c.id) as a_favor
    from customers c
)
select
  case when c.a_favor < 0 then 'SALDO USADO DE MÁS' else 'ok' end as control,
  c.name as cliente,
  c.a_favor as a_favor_hoy,
  r.full_number as recibo,
  r.receipt_date as fecha,
  r.status as estado,
  r.voided_reason as motivo_anulacion,
  r.total_amount as total,
  r.applied_amount as imputado,
  (select string_agg(coalesce(m.name, v.kind::text) || ' $ ' || v.amount, ' + ')
     from receipt_values v left join payment_methods m on m.id = v.payment_method_id
    where v.receipt_id = r.id) as cobrado_con,
  (select string_agg(i.full_number || ' (' || i.status || ') $ ' || al.amount, ' + ')
     from receipt_allocations al join invoices i on i.id = al.invoice_id
    where al.receipt_id = r.id) as facturas,
  r.notes as notas
from clientes c
join receipts r on r.customer_id = c.id
where c.a_favor < 0
   or c.name ilike '%corval%'   -- <<< el cliente
order by c.name, r.receipt_date, r.number;
