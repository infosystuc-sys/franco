-- Un cheque anulado no puede bloquear que se vuelva a cargar.
--
-- Al anular un recibo, sus cheques pasan a ANULADO (void_receipt). Pero el
-- índice que impide cargar dos veces el mismo cheque (banco + número) los
-- seguía contando: al rehacer el recibo con los mismos cheques, la base
-- contestaba "ese cheque ya está cargado", y el cheque no se veía en el
-- listado porque los anulados quedan ocultos por defecto.
--
-- Ahora el índice vale solo para los cheques que no están anulados.

drop index if exists public.third_party_checks_sin_duplicados;

create unique index third_party_checks_sin_duplicados
  on public.third_party_checks (upper(bank_name), number)
  where status <> 'ANULADO';

notify pgrst, 'reload schema';
