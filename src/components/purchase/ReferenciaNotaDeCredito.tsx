// src/components/purchase/ReferenciaNotaDeCredito.tsx
import React from 'react';
import { AlertTriangle, Copy, FileText } from 'lucide-react';
import { cn, formatMoney } from '@/src/lib/utils';
import { inputClass, labelClass } from '@/src/components/FiscalFields';
import { Button } from '@/src/components/ui';
import { getErrorMessage } from '@/src/lib/workOrders';
import {
  fetchFacturasAcreditables,
  formatDate,
  pendienteDeAcreditar,
  type FacturaAcreditable,
  type PurchaseKind,
} from '@/src/lib/purchases';

export type ModoNotaDeCredito = 'TOTAL' | 'PARCIAL';

/**
 * La factura a la que acredita una nota de crédito de compra, y si la acredita
 * entera o en parte. Con factura, al guardarse se aplica sola contra lo que
 * esa factura debe; sin factura, queda entera a cuenta del proveedor.
 *
 * Sin `onModoChange` no se ofrece elegir: la NC es por lo que digan sus
 * renglones (la revisión de la IA, donde los renglones salen del papel).
 */
export function ReferenciaNotaDeCredito({
  supplierId,
  kind,
  invoiceId,
  onInvoiceChange,
  modo,
  onModoChange,
  onCopiarRenglones,
  totalNota,
}: {
  supplierId: string;
  kind: PurchaseKind;
  invoiceId: string;
  onInvoiceChange: (factura: FacturaAcreditable | null) => void;
  modo?: ModoNotaDeCredito;
  onModoChange?: (modo: ModoNotaDeCredito) => void;
  /** Arranca la NC parcial con los renglones de la factura. */
  onCopiarRenglones?: () => void;
  /** El total de la NC que se está cargando, para avisar si se pasa. */
  totalNota: number;
}) {
  const [facturas, setFacturas] = React.useState<FacturaAcreditable[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!supplierId) {
      setFacturas([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetchFacturasAcreditables(supplierId)
      .then((todas) => {
        if (cancelled) return;
        // Una NC de conceptos (descuento por pronto pago, bonificación, ajuste)
        // puede acreditar una factura de artículos: el descuento no son
        // artículos. Al revés no: no se devuelven artículos de un servicio.
        const delTipo = kind === 'CONCEPTOS' ? todas : todas.filter((f) => f.kind === kind);
        setFacturas(delTipo);
        // Llegó con la factura ya elegida (desde su ficha): se completan sus datos.
        if (invoiceId) onInvoiceChange(delTipo.find((f) => f.id === invoiceId) ?? null);
      })
      .catch((err) => !cancelled && setError(getErrorMessage(err)))
      .finally(() => !cancelled && setLoading(false));
    return () => { cancelled = true; };
  }, [supplierId, kind]);

  const factura = facturas.find((f) => f.id === invoiceId) ?? null;
  const pendiente = factura ? pendienteDeAcreditar(factura) : 0;
  // Una factura de artículos acreditada desde conceptos: sus renglones no
  // sirven acá, así que ni total (es una copia) ni copiar renglones.
  const mismoTipo = !!factura && factura.kind === kind;
  // Una total no se puede hacer si ya hay parciales: lo que queda va como parcial.
  const totalPosible = mismoTipo && factura.acreditado === 0;
  const seExcede = !!factura && modo !== 'TOTAL' && totalNota > pendiente + 0.01;

  return (
    <div className="mt-4 space-y-3 border border-line bg-panel-alt p-4">
      <p className="flex items-center gap-1.5 text-[13px] font-semibold uppercase tracking-[0.08em] text-accent-deep">
        <FileText size={14} /> Factura que acredita
      </p>

      {!supplierId ? (
        <p className="text-sm text-text-soft">Elegí el proveedor para ver sus facturas.</p>
      ) : loading ? (
        <p className="text-sm text-text-soft">Buscando las facturas del proveedor…</p>
      ) : error ? (
        <p className="text-sm text-danger">{error}</p>
      ) : facturas.length === 0 ? (
        <p className="text-sm text-text-soft">
          Este proveedor no tiene facturas para acreditar: la nota de crédito queda entera a cuenta.
        </p>
      ) : (
        <label className={labelClass}>
          Factura
          <select
            value={invoiceId}
            onChange={(e) => onInvoiceChange(facturas.find((f) => f.id === e.target.value) ?? null)}
            className={cn(inputClass, 'bg-panel font-mono')}
          >
            <option value="">Sin factura: queda a cuenta</option>
            {facturas.map((f) => {
              const queda = pendienteDeAcreditar(f);
              return (
                <option key={f.id} value={f.id} disabled={queda <= 0}>
                  {f.letter} {f.fullNumber} · {formatDate(f.issueDate)} · $ {formatMoney(f.totalAmount)}
                  {f.kind !== kind && ' · artículos'}
                  {queda <= 0 ? ' · ya acreditada entera' : f.acreditado > 0 ? ` · queda $ ${formatMoney(queda)}` : ''}
                </option>
              );
            })}
          </select>
        </label>
      )}

      {supplierId && !loading && !error && !factura && facturas.length > 0 && (
        <p className="text-[13px] text-text-soft">
          Sin factura, la nota de crédito queda entera a cuenta del proveedor: se descuenta después en Pagos, o se
          vincula con una NC provisoria.
        </p>
      )}

      {factura && (
        <>
          <p className="text-[13px] text-text-soft">
            Total $ {formatMoney(factura.totalAmount)}
            {factura.acreditado > 0 && ` · ya acreditado $ ${formatMoney(factura.acreditado)}`}
            {' · '}queda para acreditar <b className="text-text">$ {formatMoney(pendiente)}</b>
            {' · '}adeudado hoy $ {formatMoney(Math.max(0, factura.totalAmount - factura.settledAmount))}
          </p>

          {onModoChange && (
            <div className="flex flex-wrap gap-4 text-sm">
              <label className={cn('flex items-start gap-2', !totalPosible && 'opacity-50')}>
                <input
                  type="radio"
                  checked={modo === 'TOTAL'}
                  disabled={!totalPosible}
                  onChange={() => onModoChange('TOTAL')}
                  className="mt-0.5 h-4 w-4 accent-accent-deep"
                />
                <span>
                  <span className="font-semibold text-text">Total</span>
                  <span className="block text-[12px] text-text-soft">
                    {totalPosible
                      ? 'Cancela la factura completa: se copia tal cual, al centavo.'
                      : !mismoTipo
                        ? 'Es una factura de artículos: la nota de crédito total se carga desde Artículos.'
                        : 'Ya tiene notas de crédito parciales: lo que queda va como parcial.'}
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-2">
                <input
                  type="radio"
                  checked={modo === 'PARCIAL'}
                  onChange={() => onModoChange('PARCIAL')}
                  className="mt-0.5 h-4 w-4 accent-accent-deep"
                />
                <span>
                  <span className="font-semibold text-text">Parcial</span>
                  <span className="block text-[12px] text-text-soft">
                    Una devolución, una bonificación o un ajuste: cargás sus renglones.
                  </span>
                </span>
              </label>
            </div>
          )}

          {modo === 'PARCIAL' && onCopiarRenglones && mismoTipo && (
            <Button type="button" variant="ghost" onClick={onCopiarRenglones} className="px-3">
              <Copy size={15} /> Copiar los renglones de la factura
            </Button>
          )}

          {seExcede && (
            <p className="flex items-center gap-1.5 text-xs text-danger">
              <AlertTriangle size={14} />
              La nota de crédito ($ {formatMoney(totalNota)}) supera lo que queda para acreditar de la factura
              ($ {formatMoney(pendiente)}).
            </p>
          )}
        </>
      )}
    </div>
  );
}
