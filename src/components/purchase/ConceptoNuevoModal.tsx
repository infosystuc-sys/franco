import React from 'react';
import { X } from 'lucide-react';
import { Button } from '@/src/components/ui';
import {
  createExpenseConcept,
  describeExpenseConceptError,
  type ExpenseConcept,
} from '@/src/lib/expenseConcepts';

/**
 * Alta de un concepto de gasto sin salir de la carga de la compra. El padrón
 * completo (modificar, desactivar, eliminar) sigue en Conceptos de gasto.
 */
export function ConceptoNuevoModal({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: (concept: ExpenseConcept) => void;
}) {
  const [name, setName] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const nombre = name.trim();
    if (!nombre) return;
    setSaving(true);
    setError(null);
    try {
      onSaved(await createExpenseConcept({ name: nombre, active: true }));
    } catch (err) {
      const message = err instanceof Error ? err.message : String((err as { message?: string })?.message ?? err);
      setError(describeExpenseConceptError(message, nombre));
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4">
      <form onSubmit={handleSubmit} className="flex w-full max-w-md flex-col border border-line-strong bg-panel">
        <div className="flex items-center justify-between border-b border-line bg-panel-head px-5 py-3">
          <h2 className="font-display text-xl uppercase tracking-[0.04em] text-text-faint">Concepto nuevo</h2>
          <button type="button" onClick={onClose} aria-label="Cerrar" className="text-text-soft hover:text-text">
            <X size={18} />
          </button>
        </div>

        <div className="space-y-3 p-5 text-sm">
          {error && (
            <div className="border border-danger/40 bg-danger-soft px-3 py-2 text-xs text-danger">{error}</div>
          )}
          <label className="block">
            <span className="mb-1 block text-[13px] font-semibold uppercase tracking-[0.06em] text-text-soft">
              Nombre
            </span>
            <input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Por ejemplo: Fletes, Energía eléctrica, Honorarios…"
              className="w-full rounded-md border border-line bg-panel px-3 py-2 text-sm focus:border-accent-deep focus:outline-none"
            />
          </label>
          <p className="text-[13px] text-text-soft">
            Queda guardado para las próximas compras, Tesorería y los informes. Se modifica o desactiva desde
            Conceptos de gasto.
          </p>
        </div>

        <div className="flex justify-end gap-2 border-t border-line px-5 py-3">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" disabled={saving || name.trim() === ''}>
            {saving ? 'Guardando…' : 'Guardar concepto'}
          </Button>
        </div>
      </form>
    </div>
  );
}
