-- La nota de crédito de compra ya no exige una factura.
--
-- Hasta ahora toda NC se cargaba contra una factura y se aplicaba sola a lo
-- que esa factura debía. Pero hay NC que el taller quiere dejar a cuenta, sin
-- imputarlas a nada: por ejemplo la que formaliza un descuento por pronto
-- pago ya usado con una NC provisoria.
--
-- Con factura, todo sigue igual. Sin factura, la NC queda pendiente entera
-- (settled_amount = 0): aparece en Pagos para descontarla de una orden y en
-- NC provisorias para vincularla.
--
-- Solo se toca el bloque de la NC dentro de save_purchase_invoice. La
-- búsqueda tolera espacios y sangrías distintos. Si ya estaba cambiado, no
-- hace nada; si no encuentra el bloque, corta sin tocar nada.

do $$
declare
  v_def text;
  v_resultado text;
begin
  select pg_get_functiondef('public.save_purchase_invoice'::regproc) into v_def;

  if position('Sin factura, la NC queda entera a cuenta' in v_def) > 0 then
    return;
  end if;

  v_resultado := regexp_replace(
    v_def,
    'if nullif\(p_header->>''credits_invoice_id'', ''''\) is null then\s+'
      || 'raise exception ''La nota de crédito tiene que indicar la factura a la que acredita\.'';\s+'
      || 'end if;\s+'
      || 'perform public\.aplicar_nota_de_credito_a_factura\(v_new_id, \(p_header->>''credits_invoice_id''\)::uuid\);',
    'if nullif(p_header->>''credits_invoice_id'', '''') is not null then '
      || 'perform public.aplicar_nota_de_credito_a_factura(v_new_id, (p_header->>''credits_invoice_id'')::uuid); '
      || 'end if; -- Sin factura, la NC queda entera a cuenta del proveedor.'
  );

  if v_resultado = v_def then
    raise exception 'No se encontró en save_purchase_invoice el bloque que exige la factura en la nota de crédito';
  end if;
  execute v_resultado;
end $$;

notify pgrst, 'reload schema';
