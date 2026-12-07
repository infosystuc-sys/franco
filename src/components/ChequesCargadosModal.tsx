import React from 'react';
import { Button } from '@/src/components/ui';
import { formatMoney } from '@/src/lib/utils';
import type { ChequeCargado } from '@/src/lib/receipts';

/**
 * Los números internos que recibieron los cheques recién cargados con una
 * cobranza o al facturar. Se anotan en el cheque, y mostrarlos acá evita ir a
 * buscarlos después al listado.
 */
export function ChequesCargadosModal({
  titulo,
  cheques,
  onClose,
}: {
  titulo: string;
  cheques: ChequeCargado[];
  onClose: () => void;
}) {
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-4">
      <div className="flex max-h-[85vh] w-full max-w-lg flex-col border border-line-strong bg-panel">
        <div className="border-b border-line bg-panel-head px-5 py-3">
          <h2 className="font-display text-xl uppercase tracking-[0.04em] text-text-faint">{titulo}</h2>
        </div>
        <div className="space-y-3 overflow-y-auto p-5 text-sm">
          <p className="text-text">
            {cheques.length === 1 ? 'El cheque recibió este número interno' : 'Los cheques recibieron estos números internos'}.
            Anotalo en el cheque:
          </p>
          <ul className="space-y-2">
            {cheques.map((c, i) => (
              <li key={i} className="flex items-center gap-4 border border-line px-3 py-2">
                <span className="font-mono text-2xl font-bold text-accent-deep">
                  {c.numeroInterno !== null ? `#${c.numeroInterno}` : '—'}
                </span>
                <span className="flex-1 text-[13px] text-text-soft">
                  {c.number} · {c.bankName}
                </span>
                <span className="font-mono text-sm">$ {formatMoney(c.amount)}</span>
              </li>
            ))}
          </ul>
        </div>
        <div className="flex justify-end border-t border-line px-5 py-3">
          <Button type="button" autoFocus onClick={onClose}>
            Entendido
          </Button>
        </div>
      </div>
    </div>
  );
}
