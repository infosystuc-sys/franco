import React from 'react';
import { ordenarFilas, type Orden } from '@/src/lib/ordenar';
import { ThOrdenable } from '@/src/components/ThOrdenable';
import { Plus, Search, Landmark, ArrowRightLeft, Check, Ban, Pencil, Trash2, ChevronDown } from 'lucide-react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { cn, formatDate, formatMoney, todayLocal, coincideBusqueda } from '@/src/lib/utils';
import { useAuth } from '@/src/lib/auth';
import { Button, PageHeader, Panel, SectionHeader, StateStrip } from '@/src/components/ui';
import { inputClass, labelClass } from '@/src/components/FiscalFields';
import { leerNumero as leerImporte } from '@/src/lib/numeros';
import { getErrorMessage } from '@/src/lib/workOrders';
import { fetchPaymentMethods, type PaymentMethod } from '@/src/lib/paymentMethods';
import {
  canCredit,
  canDeposit,
  canEndorse,
  canReject,
  chequeGemelo,
  CHECK_STATUS_BADGE,
  CHECK_STATUS_LABELS,
  CHECK_STATUS_STRIP,
  CHECK_STATUSES,
  creditCheck,
  depositCheck,
  describeCheckError,
  eliminarCheque,
  fetchChecks,
  modificarCheque,
  isInWallet,
  quienEntrego,
  rejectCheck,
  type CheckStatus,
  type ThirdPartyCheck,
  tipoDeCheque,
} from '@/src/lib/checks';

/**
 * Cartera de cheques de terceros.
 *
 * Cada fila ofrece solo las acciones que su estado permite, con las mismas
 * reglas que valida la base: mostrar un botón que después va a fallar es peor
 * que no mostrarlo.
 */
export function Checks() {
  const { role } = useAuth();
  const navigate = useNavigate();
  const [checks, setChecks] = React.useState<ThirdPartyCheck[]>([]);
  const [banks, setBanks] = React.useState<PaymentMethod[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [search, setSearch] = React.useState('');
  const [statusFilter, setStatusFilter] = React.useState<CheckStatus | ''>('');
  const [tipoFilter, setTipoFilter] = React.useState<'' | 'fisico' | 'electronico'>('');
  const [editando, setEditando] = React.useState<ThirdPartyCheck | null>(null);
  const [importeDesde, setImporteDesde] = React.useState('');
  const [importeHasta, setImporteHasta] = React.useState('');
  const location = useLocation();
  const [aviso, setAviso] = React.useState<string | null>(
    (location.state as { aviso?: string } | null)?.aviso ?? null
  );
  // Cheques tildados para depositar o acreditar de una vez.
  const [seleccion, setSeleccion] = React.useState<Set<string>>(() => new Set());
  const [lote, setLote] = React.useState<{ accion: AccionEnLote; cheques: ThirdPartyCheck[] } | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [c, m] = await Promise.all([
        fetchChecks(),
        fetchPaymentMethods(true),
      ]);
      setChecks(c);
      setBanks(m.filter((method) => method.kind === 'BANCO'));
      // Un cheque que cambió de estado (o desapareció) deja de estar tildado
      // si ya no admite ninguna acción en lote.
      setSeleccion((previa) => {
        const vigentes = new Set(c.filter((ch) => seLeAplicaLote(ch.status)).map((ch) => ch.id));
        return new Set([...previa].filter((id) => vigentes.has(id)));
      });
    } catch (err) {
      setError(describeCheckError(getErrorMessage(err)));
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    load();
  }, [load]);

  const filtered = React.useMemo(() => {
    const term = search.trim().toLowerCase();
    const desde = leerImporte(importeDesde);
    const hasta = leerImporte(importeHasta);
    return checks.filter((check) => {
      // Los anulados (eliminados que figuraban en un comprobante anulado) solo
      // se ven pidiéndolos.
      if (statusFilter ? check.status !== statusFilter : check.status === 'ANULADO') return false;
      if (tipoFilter && check.electronico !== (tipoFilter === 'electronico')) return false;
      if (desde !== null && check.amount < desde - 0.005) return false;
      if (hasta !== null && check.amount > hasta + 0.005) return false;
      if (!term) return true;
      // "#12" o "12" encuentran el número interno; el importe se busca con o
      // sin puntos de miles.
      const interno = check.numeroInterno !== null ? `#${check.numeroInterno}` : '';
      if (interno && term.startsWith('#')) return interno === term;
      return (
        coincideBusqueda(term, [
          check.number,
          check.bankName,
          check.drawer,
          quienEntrego(check),
          interno,
          check.numeroInterno !== null ? String(check.numeroInterno) : null,
        ]) ||
        String(check.amount).includes(term.replace(/\./g, '').replace(',', '.')) ||
        formatMoney(check.amount).includes(term)
      );
    });
  }, [checks, search, statusFilter, tipoFilter, importeDesde, importeHasta]);

  // Orden por columna: click en el título ordena, otro invierte, otro vuelve
  // al orden original.
  const [orden, setOrden] = React.useState<Orden | null>(null);
  const ordenados = React.useMemo(
    () =>
      ordenarFilas(filtered, orden, (c, columna) => {
        switch (columna) {
      case 'N° int.': return c.numeroInterno ?? 0;
      case 'Número': return c.number;
      case 'Entregó': return quienEntrego(c) ?? '';
      case 'Tipo': return c.electronico ? 'eCheq' : 'Cheque';
      case 'Banco / Librador': return c.bankName;
      case 'Cobro': return c.dueDate;
      case 'Importe': return c.amount;
      case 'Estado': return c.status;
          default: return null;
        }
      }),
    [filtered, orden]
  );

  const totals = React.useMemo(() => {
    const wallet = checks.filter((c) => isInWallet(c.status));
    const today = todayLocal();
    return {
      enCartera: wallet.reduce((sum, c) => sum + c.amount, 0),
      cantidad: wallet.length,
      // Un cheque cuya fecha de cobro ya pasó y sigue en cartera es plata que
      // se está dejando sobre la mesa: se puede depositar y no se hizo.
      depositables: checks.filter((c) => c.status === 'EN_CARTERA' && c.dueDate <= today).length,
      rechazados: checks.filter((c) => c.status === 'RECHAZADO').reduce((s, c) => s + c.amount, 0),
    };
  }, [checks]);

  const elegidos = React.useMemo(() => checks.filter((c) => seleccion.has(c.id)), [checks, seleccion]);
  const paraDepositar = elegidos.filter((c) => canDeposit(c.status));
  const paraAcreditar = elegidos.filter((c) => canCredit(c.status));
  // El tilde del encabezado alcanza a los que se ven con el filtro actual.
  const tildables = ordenados.filter((c) => seLeAplicaLote(c.status));
  const todosTildados = tildables.length > 0 && tildables.every((c) => seleccion.has(c.id));

  function alternarCheque(id: string) {
    setSeleccion((previa) => {
      const nueva = new Set(previa);
      if (nueva.has(id)) nueva.delete(id);
      else nueva.add(id);
      return nueva;
    });
  }

  function alternarTodos() {
    setSeleccion((previa) => {
      const nueva = new Set(previa);
      if (todosTildados) tildables.forEach((c) => nueva.delete(c.id));
      else tildables.forEach((c) => nueva.add(c.id));
      return nueva;
    });
  }

  if (role !== 'admin') return <Navigate to="/" replace />;

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    setAviso(null);
    try {
      await action();
      await load();
    } catch (err) {
      setError(describeCheckError(getErrorMessage(err)));
    } finally {
      setBusy(false);
    }
  }

  /** Abre la confirmación para depositar o acreditar uno o varios cheques. */
  function abrirLote(accion: AccionEnLote, cheques: ThirdPartyCheck[]) {
    if (cheques.length === 0) return;
    if (accion === 'DEPOSITAR' && banks.length === 0) {
      setError('No hay ninguna cuenta bancaria cargada. Creala en Medios de pago con el tipo Banco.');
      return;
    }
    setError(null);
    setAviso(null);
    setLote({ accion, cheques });
  }

  /**
   * Los cheques se procesan de a uno con las mismas funciones de la base que
   * la acción individual: si uno falla (otro usuario lo movió, por ejemplo)
   * los demás quedan hechos y se avisa cuál no.
   */
  async function confirmarLote(accion: AccionEnLote, cheques: ThirdPartyCheck[], fecha: string, bancoId: string) {
    const fallidos: string[] = [];
    let hechos = 0;
    let total = 0;
    for (const check of cheques) {
      try {
        if (accion === 'DEPOSITAR') await depositCheck(check.id, bancoId, fecha);
        else await creditCheck(check.id, fecha);
        hechos += 1;
        total += check.amount;
      } catch (err) {
        fallidos.push(`${check.number}: ${describeCheckError(getErrorMessage(err))}`);
      }
    }
    setLote(null);
    const verbo = accion === 'DEPOSITAR' ? 'depositado' : 'acreditado';
    const destino =
      accion === 'DEPOSITAR' ? ` en ${banks.find((b) => b.id === bancoId)?.name ?? 'el banco'}` : '';
    setAviso(
      hechos > 0
        ? `${hechos === 1 ? '1 cheque ' + verbo : `${hechos} cheques ${verbo}s`}${destino} por $ ${formatMoney(total)}.`
        : null
    );
    setError(fallidos.length > 0 ? `No se pudo con ${fallidos.length === 1 ? 'este cheque' : 'estos cheques'}: ${fallidos.join(' · ')}` : null);
    setSeleccion((previa) => {
      const nueva = new Set(previa);
      cheques.forEach((c) => nueva.delete(c.id));
      return nueva;
    });
    await load();
  }

  function handleReject(check: ThirdPartyCheck) {
    const reason = window.prompt(
      `Rechazar el cheque ${check.number} por $ ${formatMoney(check.amount)}.\n\n` +
        (check.status === 'ACREDITADO'
          ? 'Se revierte la acreditación: el banco baja y el valor vuelve a la cartera.\n\n'
          : 'Todavía no se había acreditado, así que no hay plata que devolver.\n\n') +
        'Indicá el motivo:'
    );
    if (reason === null) return;
    if (reason.trim() === '') {
      setError('Indicá el motivo del rechazo.');
      return;
    }
    run(() => rejectCheck(check.id, reason, todayLocal()));
  }

  function handleEliminar(check: ThirdPartyCheck) {
    const gemelo = chequeGemelo(check, checks);
    let texto = `¿Eliminar el cheque ${check.number} de ${check.bankName} por $ ${formatMoney(check.amount)}?\n\n`;
    if (check.cobranza && gemelo && !gemelo.cobranza) {
      texto +=
        `Entró con la cobranza ${check.cobranza.fullNumber}, y hay otro cheque igual cargado aparte ` +
        `(${gemelo.bankName}, ${CHECK_STATUS_LABELS[gemelo.status].toLowerCase()}). Es el mismo cheque cargado dos veces: ` +
        'queda uno solo. La cobranza pasa a ese otro cheque y se anula el ingreso de más en la cartera.';
    } else if (check.cobranza) {
      texto +=
        `Entró con la cobranza ${check.cobranza.fullNumber}: para sacarlo hay que anular esa cobranza. ` +
        'Se va a intentar igual por si es un cheque cargado dos veces.';
    } else {
      texto += 'Se anula el ingreso a la cartera que generó y el cheque desaparece del listado.';
    }
    if (!window.confirm(texto)) return;
    run(async () => {
      const resultado = await eliminarCheque(check.id);
      setAviso(
        resultado === 'UNIFICADO'
          ? `Listo: el cheque ${check.number} estaba cargado dos veces y quedó uno solo.`
          : resultado === 'ANULADO'
            ? `El cheque ${check.number} figuraba en un comprobante anulado: quedó anulado en vez de borrarse.`
            : `Cheque ${check.number} eliminado.`
      );
    });
  }

  function accionesDe(check: ThirdPartyCheck): AccionDeCheque[] {
    const acciones: AccionDeCheque[] = [];
    if (canDeposit(check.status)) acciones.push({ label: 'Depositar', icon: Landmark, onClick: () => abrirLote('DEPOSITAR', [check]) });
    if (canEndorse(check.status)) {
      acciones.push({ label: 'Endosar', icon: ArrowRightLeft, onClick: () => navigate(`/tesoreria/endosar-cheque?check=${check.id}`) });
    }
    if (canCredit(check.status)) acciones.push({ label: 'Acreditar', icon: Check, onClick: () => abrirLote('ACREDITAR', [check]) });
    if (canReject(check.status)) acciones.push({ label: 'Rechazar', icon: Ban, onClick: () => handleReject(check), danger: true });
    if (check.status !== 'ANULADO') acciones.push({ label: 'Modificar', icon: Pencil, onClick: () => setEditando(check) });
    if (check.status === 'EN_CARTERA') {
      acciones.push({ label: 'Eliminar', icon: Trash2, onClick: () => handleEliminar(check), danger: true });
    }
    return acciones;
  }

  return (
    <div className="w-full space-y-6">
      <PageHeader
        title="Cheques de terceros"
        subtitle="Los valores recibidos, desde que entran a la cartera hasta que se acreditan o se endosan."
        actions={
          <Link to="/cheques/nuevo">
            <Button>
              <Plus size={16} /> Recibir cheque
            </Button>
          </Link>
        }
      />

      {error && (
        <div className="rounded-md border border-danger/40 bg-danger-soft px-4 py-3 text-sm text-danger">{error}</div>
      )}
      {aviso && (
        <div className="rounded-md border border-state-done/40 bg-panel px-4 py-3 text-sm text-state-done">{aviso}</div>
      )}

      <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
        <Kpi label="En cartera" value={`$ ${formatMoney(totals.enCartera)}`} />
        <Kpi label="Cantidad" value={String(totals.cantidad)} />
        <Kpi
          label="Al cobro"
          value={String(totals.depositables)}
          hint="Ya llegó su fecha y siguen sin depositar"
          danger={totals.depositables > 0}
        />
        <Kpi label="Rechazados" value={`$ ${formatMoney(totals.rechazados)}`} danger={totals.rechazados > 0} />
      </div>

      <SectionHeader title="Cartera" />

      <div className="flex flex-wrap items-center gap-2">
        <button
          onClick={() => setStatusFilter('')}
          className={cn(
            'rounded border px-3 py-1.5 text-[13px] font-semibold uppercase tracking-[0.06em] transition-colors',
            statusFilter === ''
              ? 'border-accent bg-accent text-accent-ink'
              : 'border-line-strong bg-panel text-text-soft hover:bg-panel-alt'
          )}
        >
          Todos
        </button>
        {CHECK_STATUSES.map((status) => (
          <button
            key={status}
            onClick={() => setStatusFilter(status)}
            className={cn(
              'rounded border px-3 py-1.5 text-[13px] font-semibold uppercase tracking-[0.06em] transition-colors',
              statusFilter === status
                ? 'border-accent bg-accent text-accent-ink'
                : 'border-line-strong bg-panel text-text-soft hover:bg-panel-alt'
            )}
          >
            {CHECK_STATUS_LABELS[status]}
          </button>
        ))}

        <select
          value={tipoFilter}
          onChange={(e) => setTipoFilter(e.target.value as '' | 'fisico' | 'electronico')}
          aria-label="Tipo de cheque"
          className="h-9 rounded-md border border-line bg-panel px-2 text-sm focus:border-accent-deep focus:outline-none"
        >
          <option value="">Físicos y electrónicos</option>
          <option value="fisico">Solo físicos</option>
          <option value="electronico">Solo electrónicos (eCheq)</option>
        </select>
        <div className="flex items-center gap-1 text-sm text-text-soft">
          <span className="text-[12px] font-semibold uppercase tracking-[0.06em]">Importe</span>
          <input
            value={importeDesde}
            onChange={(e) => setImporteDesde(e.target.value)}
            inputMode="decimal"
            placeholder="desde"
            aria-label="Importe desde"
            className="h-9 w-28 rounded-md border border-line bg-panel px-2 text-right text-sm focus:border-accent-deep focus:outline-none"
          />
          <input
            value={importeHasta}
            onChange={(e) => setImporteHasta(e.target.value)}
            inputMode="decimal"
            placeholder="hasta"
            aria-label="Importe hasta"
            className="h-9 w-28 rounded-md border border-line bg-panel px-2 text-right text-sm focus:border-accent-deep focus:outline-none"
          />
        </div>
        <div className="relative ml-auto w-full sm:w-72">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-soft" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="N° interno (#12), número, banco, quién lo entregó, importe…"
            className="h-9 w-full rounded-md border border-line bg-panel pl-9 pr-3 text-sm focus:border-accent-deep focus:outline-none"
          />
        </div>
      </div>

      {elegidos.length > 0 ? (
        <div className="sticky top-0 z-20 flex flex-wrap items-center gap-3 border border-accent/40 bg-panel px-4 py-2.5 shadow-sm">
          <span className="text-sm text-text">
            <strong>{elegidos.length}</strong> {elegidos.length === 1 ? 'cheque tildado' : 'cheques tildados'} ·{' '}
            <strong className="font-mono">$ {formatMoney(elegidos.reduce((s, c) => s + c.amount, 0))}</strong>
          </span>
          <div className="ml-auto flex flex-wrap gap-2">
            {paraDepositar.length > 0 && (
              <Button onClick={() => abrirLote('DEPOSITAR', paraDepositar)} disabled={busy}>
                <Landmark size={16} /> Depositar {paraDepositar.length}
              </Button>
            )}
            {paraAcreditar.length > 0 && (
              <Button variant="secondary" onClick={() => abrirLote('ACREDITAR', paraAcreditar)} disabled={busy}>
                <Check size={16} /> Acreditar {paraAcreditar.length}
              </Button>
            )}
            <Button variant="ghost" onClick={() => setSeleccion(new Set())} disabled={busy}>
              Destildar
            </Button>
          </div>
        </div>
      ) : (
        <p className="text-xs text-text-soft">
          Para depositar o acreditar varios cheques de una vez, tildalos en la primera columna.
        </p>
      )}

      <Panel className="overflow-x-auto overflow-y-hidden">
        <table className="table-stack w-full text-left text-[15px]">
          <thead className="h-9 bg-panel-head text-[13px] font-semibold uppercase tracking-[0.06em] text-text-soft">
            <tr>
              <th className="w-10 pl-4 pr-1 py-1">
                <input
                  type="checkbox"
                  checked={todosTildados}
                  onChange={alternarTodos}
                  disabled={tildables.length === 0 || busy}
                  aria-label="Tildar todos los que se pueden depositar o acreditar"
                  title="Tildar todos los que se ven (solo en cartera o depositados)"
                  className="h-4 w-4 accent-accent-deep"
                />
              </th>
              <ThOrdenable columna="N° int." orden={orden} onOrden={setOrden} className="px-4 py-1 w-20">N° int.</ThOrdenable>
              <ThOrdenable columna="Número" orden={orden} onOrden={setOrden} className="px-3 py-1 w-32">Número</ThOrdenable>
              <ThOrdenable columna="Tipo" orden={orden} onOrden={setOrden} className="px-3 py-1 w-28">Tipo</ThOrdenable>
              <ThOrdenable columna="Banco / Librador" orden={orden} onOrden={setOrden} className="px-3 py-1">Banco / Librador</ThOrdenable>
              <ThOrdenable columna="Entregó" orden={orden} onOrden={setOrden} className="px-3 py-1">Entregó</ThOrdenable>
              <ThOrdenable columna="Cobro" orden={orden} onOrden={setOrden} className="px-3 py-1 w-28">Cobro</ThOrdenable>
              <ThOrdenable columna="Importe" orden={orden} onOrden={setOrden} className="px-3 py-1 w-32 text-right">Importe</ThOrdenable>
              <ThOrdenable columna="Estado" orden={orden} onOrden={setOrden} className="px-3 py-1 w-32">Estado</ThOrdenable>
              <th className="px-3 py-1 w-32"></th>
            </tr>
          </thead>
          <tbody>
            {loading && (
              <tr><td colSpan={10} className="px-4 py-6 text-center text-text-soft">Cargando cheques…</td></tr>
            )}

            {!loading && filtered.length === 0 && (
              <tr>
                <td colSpan={10} className="px-4 py-10 text-center text-text-soft">
                  {checks.length === 0
                    ? 'Todavía no hay cheques cargados.'
                    : 'Ningún cheque coincide con el filtro.'}
                </td>
              </tr>
            )}

            {!loading &&
              ordenados.map((check) => {
                const overdue = check.status === 'EN_CARTERA' && check.dueDate <= todayLocal();
                return (
                  <tr
                    key={check.id}
                    className={cn(
                      'relative h-11 border-b border-line last:border-b-0 hover:bg-panel-alt',
                      seleccion.has(check.id) && 'bg-accent/5'
                    )}
                  >
                    <td data-label={seLeAplicaLote(check.status) ? 'Tildar' : undefined} className="relative w-10 pl-4 pr-1 py-1">
                      <StateStrip color={CHECK_STATUS_STRIP[check.status]} />
                      {seLeAplicaLote(check.status) && (
                        <input
                          type="checkbox"
                          checked={seleccion.has(check.id)}
                          onChange={() => alternarCheque(check.id)}
                          disabled={busy}
                          aria-label={`Tildar el cheque ${check.number}`}
                          className="h-4 w-4 accent-accent-deep"
                        />
                      )}
                    </td>
                    <td data-label="N° int." className="px-4 py-1">
                      <span className="font-mono font-semibold text-accent-deep">
                        {check.numeroInterno !== null ? `#${check.numeroInterno}` : '—'}
                      </span>
                    </td>
                    <td data-primary className="px-3 py-1">
                      <span className="font-mono font-semibold text-text">{check.number}</span>
                    </td>

                    <td data-label="Tipo" className="px-3 py-1">
                      <span
                        className={cn(
                          'rounded-sm px-1.5 py-0.5 text-[12px] font-semibold uppercase tracking-[0.04em]',
                          check.electronico ? 'bg-[#2b6cb0]/15 text-[#2b6cb0]' : 'bg-panel-head text-text-soft'
                        )}
                      >
                        {tipoDeCheque(check.electronico)}
                      </span>
                    </td>

                    <td data-label="Banco" className="px-3 py-1">
                      <span className="block">{check.bankName}</span>
                      {check.drawer && (
                        <span className="block text-[13px] text-text-faint">{check.drawer}</span>
                      )}
                    </td>

                    <td data-label="Entregó" className="px-3 py-1">
                      {quienEntrego(check) ? (
                        <>
                          <span className="block">{quienEntrego(check)}</span>
                          {check.cobranza && !check.entregadoPor && (
                            <span className="block text-[12px] text-text-faint">Cobranza {check.cobranza.fullNumber}</span>
                          )}
                        </>
                      ) : (
                        <span className="text-text-faint">—</span>
                      )}
                    </td>

                    <td data-label="Cobro" className="px-3 py-1">
                      <span className={cn(overdue ? 'font-semibold text-accent-deep' : 'text-text-soft')}>
                        {formatDate(check.dueDate)}
                      </span>
                    </td>

                    <td data-label="Importe" className="px-3 py-1 text-right font-semibold">
                      $ {formatMoney(check.amount)}
                    </td>

                    <td data-label="Estado" className="px-3 py-1">
                      <span
                        className={cn(
                          'rounded px-1.5 py-0.5 text-[12px] font-semibold uppercase tracking-[0.06em]',
                          CHECK_STATUS_BADGE[check.status]
                        )}
                      >
                        {CHECK_STATUS_LABELS[check.status]}
                      </span>
                      {check.status === 'DEPOSITADO' && check.depositedToName && (
                        <span className="block text-[12px] text-text-faint">en {check.depositedToName}</span>
                      )}
                      {check.status === 'ENDOSADO' && (check.endorsedToSupplierName || check.endorsedToCustomerName) && (
                        <span className="block text-[12px] text-text-faint">
                          a {check.endorsedToSupplierName ?? check.endorsedToCustomerName}
                          {check.endorsedToCustomerName && ' (vuelto)'}
                        </span>
                      )}
                      {check.status === 'RECHAZADO' && check.rejectedReason && (
                        <span className="block text-[12px] text-danger">{check.rejectedReason}</span>
                      )}
                    </td>

                    <td className="px-3 py-1 text-right">
                      <MenuDeAcciones acciones={accionesDe(check)} disabled={busy} />
                    </td>
                  </tr>
                );
              })}
          </tbody>
        </table>
      </Panel>

      <p className="text-xs text-text-soft">
        El depósito no mueve plata: el valor sigue contando en la cartera hasta
        que el banco acredita, que es cuando el riesgo desaparece de verdad.
      </p>

      {lote && (
        <ConfirmarLoteModal
          accion={lote.accion}
          cheques={lote.cheques}
          bancos={banks}
          onClose={() => setLote(null)}
          onConfirm={(fecha, bancoId) => confirmarLote(lote.accion, lote.cheques, fecha, bancoId)}
        />
      )}

      {editando && (
        <ModificarChequeModal
          check={editando}
          onClose={() => setEditando(null)}
          onSaved={() => {
            setEditando(null);
            load();
          }}
        />
      )}
    </div>
  );
}

type AccionEnLote = 'DEPOSITAR' | 'ACREDITAR';

/** Solo depositar y acreditar se hacen de a varios: lo demás pide datos de cada cheque. */
function seLeAplicaLote(status: CheckStatus): boolean {
  return canDeposit(status) || canCredit(status);
}

/**
 * Confirmación de un depósito o una acreditación, de uno o de varios cheques.
 * Muestra qué cheques entran y el total, como la boleta de depósito.
 */
function ConfirmarLoteModal({
  accion,
  cheques,
  bancos,
  onClose,
  onConfirm,
}: {
  accion: AccionEnLote;
  cheques: ThirdPartyCheck[];
  bancos: PaymentMethod[];
  onClose: () => void;
  onConfirm: (fecha: string, bancoId: string) => Promise<void>;
}) {
  const depositar = accion === 'DEPOSITAR';
  const [fecha, setFecha] = React.useState(todayLocal());
  const [bancoId, setBancoId] = React.useState(bancos.length === 1 ? bancos[0].id : '');
  const [procesando, setProcesando] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const total = cheques.reduce((s, c) => s + c.amount, 0);

  // Al acreditar, la plata entra en la cuenta donde se depositó cada uno.
  const porCuenta = React.useMemo(() => {
    const mapa = new Map<string, number>();
    cheques.forEach((c) => {
      const cuenta = c.depositedToName ?? 'el banco';
      mapa.set(cuenta, (mapa.get(cuenta) ?? 0) + c.amount);
    });
    return [...mapa.entries()];
  }, [cheques]);

  async function confirmar(e: React.FormEvent) {
    e.preventDefault();
    if (depositar && !bancoId) {
      setError('Elegí la cuenta donde se depositan.');
      return;
    }
    if (!fecha) {
      setError('Indicá la fecha.');
      return;
    }
    setProcesando(true);
    setError(null);
    await onConfirm(fecha, bancoId);
  }

  const titulo = depositar
    ? cheques.length === 1 ? `Depositar el cheque ${cheques[0].number}` : `Depositar ${cheques.length} cheques`
    : cheques.length === 1 ? `Acreditar el cheque ${cheques[0].number}` : `Acreditar ${cheques.length} cheques`;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <Panel className="max-h-[90vh] w-full max-w-xl overflow-y-auto p-5">
        <form onSubmit={confirmar} className="space-y-4">
          <h3 className="text-sm font-bold uppercase tracking-wider text-text">{titulo}</h3>
          {error && <div className="border border-danger/40 bg-danger-soft px-3 py-2 text-xs text-danger">{error}</div>}

          <div className="max-h-64 overflow-y-auto border border-line">
            <table className="w-full text-left text-[14px]">
              <tbody>
                {cheques.map((c) => (
                  <tr key={c.id} className="border-b border-line last:border-b-0">
                    <td className="px-3 py-1.5 font-mono text-accent-deep">
                      {c.numeroInterno !== null ? `#${c.numeroInterno}` : '—'}
                    </td>
                    <td className="px-3 py-1.5 font-mono">{c.number}</td>
                    <td className="px-3 py-1.5 text-text-soft">{c.bankName}</td>
                    <td className="px-3 py-1.5 text-text-soft">{formatDate(c.dueDate)}</td>
                    <td className="px-3 py-1.5 text-right font-semibold">$ {formatMoney(c.amount)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-line-strong bg-panel-head">
                  <td colSpan={4} className="px-3 py-1.5 text-[12px] font-semibold uppercase tracking-[0.06em] text-text-soft">
                    Total
                  </td>
                  <td className="px-3 py-1.5 text-right font-mono font-semibold">$ {formatMoney(total)}</td>
                </tr>
              </tfoot>
            </table>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {depositar && (
              <label className={labelClass}>
                Cuenta
                <select value={bancoId} onChange={(e) => setBancoId(e.target.value)} className={inputClass}>
                  {bancos.length !== 1 && <option value="">Elegí la cuenta…</option>}
                  {bancos.map((b) => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </label>
            )}
            <label className={labelClass}>
              {depositar ? 'Fecha del depósito' : 'Fecha de acreditación'}
              <input type="date" value={fecha} onChange={(e) => setFecha(e.target.value)} className={inputClass} />
            </label>
          </div>

          <p className="text-[12px] text-text-soft">
            {depositar ? (
              'El depósito no mueve plata todavía: los cheques siguen en la cartera hasta que el banco los acredite. ' +
              'Cuando el banco los acredite, tildalos de nuevo y elegí Acreditar.'
            ) : (
              <>
                Acá sí entra la plata: sale de la cartera y entra en{' '}
                {porCuenta.map(([cuenta, importe], i) => (
                  <React.Fragment key={cuenta}>
                    {i > 0 && (i === porCuenta.length - 1 ? ' y ' : ', ')}
                    <strong>{cuenta}</strong>
                    {porCuenta.length > 1 && ` ($ ${formatMoney(importe)})`}
                  </React.Fragment>
                ))}
                .
              </>
            )}
          </p>

          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose} disabled={procesando}>
              Cancelar
            </Button>
            <Button type="submit" disabled={procesando}>
              {procesando ? 'Procesando…' : depositar ? 'Depositar' : 'Acreditar'}
            </Button>
          </div>
        </form>
      </Panel>
    </div>
  );
}

/**
 * Corregir un cheque mal cargado. Los datos del papel se corrigen siempre; el
 * importe, mientras siga en cartera (la base rehace su ingreso de caja). Si
 * entró con una cobranza, el importe se corrige anulando la cobranza.
 */
function ModificarChequeModal({
  check,
  onClose,
  onSaved,
}: {
  check: ThirdPartyCheck;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = React.useState({
    electronico: check.electronico,
    number: check.number,
    bankName: check.bankName,
    drawer: check.drawer ?? '',
    issueDate: check.issueDate ?? '',
    dueDate: check.dueDate,
    amount: String(check.amount),
    notes: check.notes ?? '',
    entregadoPor: check.entregadoPor ?? '',
  });
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const importeEditable = check.status === 'EN_CARTERA';
  const patch = (cambios: Partial<typeof form>) => setForm((f) => ({ ...f, ...cambios }));

  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    const amount = leerImporte(form.amount) ?? NaN;
    if (!form.number.trim() || !form.bankName.trim() || !form.dueDate) {
      setError('Número, banco y fecha de cobro son obligatorios.');
      return;
    }
    if (!(amount > 0)) {
      setError('El importe tiene que ser mayor a cero.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await modificarCheque(check.id, { ...form, amount });
      onSaved();
    } catch (err) {
      setError(describeCheckError(getErrorMessage(err)));
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <Panel className="max-h-[90vh] w-full max-w-xl overflow-y-auto p-5">
        <form onSubmit={guardar} className="space-y-4">
          <h3 className="text-sm font-bold uppercase tracking-wider text-text">Modificar cheque {check.number}</h3>
          {error && <div className="border border-danger/40 bg-danger-soft px-3 py-2 text-xs text-danger">{error}</div>}

          <div className="flex gap-4 text-sm text-text">
            <label className="flex items-center gap-2">
              <input type="radio" checked={!form.electronico} onChange={() => patch({ electronico: false })} className="accent-accent-deep" />
              Físico
            </label>
            <label className="flex items-center gap-2">
              <input type="radio" checked={form.electronico} onChange={() => patch({ electronico: true })} className="accent-accent-deep" />
              Electrónico (eCheq)
            </label>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className={labelClass}>
              Número
              <input value={form.number} onChange={(e) => patch({ number: e.target.value })} className={inputClass} />
            </label>
            <label className={labelClass}>
              Banco
              <input value={form.bankName} onChange={(e) => patch({ bankName: e.target.value })} className={inputClass} />
            </label>
            <label className={labelClass}>
              Librador
              <input value={form.drawer} onChange={(e) => patch({ drawer: e.target.value })} className={inputClass} />
            </label>
            <label className={labelClass}>
              Entregado por
              <input
                value={form.entregadoPor}
                onChange={(e) => patch({ entregadoPor: e.target.value })}
                placeholder={check.cobranza ? check.cobranza.customerName : 'Quién lo trajo'}
                className={inputClass}
              />
            </label>
            <label className={labelClass}>
              Fecha de emisión
              <input type="date" value={form.issueDate} onChange={(e) => patch({ issueDate: e.target.value })} className={inputClass} />
            </label>
            <label className={labelClass}>
              Fecha de cobro
              <input type="date" value={form.dueDate} onChange={(e) => patch({ dueDate: e.target.value })} className={inputClass} />
            </label>
            <label className={labelClass}>
              Importe
              <input
                inputMode="decimal"
                value={form.amount}
                onChange={(e) => patch({ amount: e.target.value })}
                disabled={!importeEditable}
                className={cn(inputClass, 'text-right disabled:opacity-60')}
              />
            </label>
            <label className={cn(labelClass, 'sm:col-span-2')}>
              Observaciones
              <input value={form.notes} onChange={(e) => patch({ notes: e.target.value })} className={inputClass} />
            </label>
          </div>

          <p className="text-[12px] text-text-soft">
            {importeEditable
              ? 'Si cambiás el importe se anula el ingreso a la cartera y se registra otro con el importe correcto. ' +
                'Si el cheque entró con una cobranza, el importe se corrige anulando esa cobranza.'
              : 'El cheque ya no está en cartera: se pueden corregir sus datos, pero no el importe.'}
          </p>

          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
              Cancelar
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? 'Guardando…' : 'Guardar'}
            </Button>
          </div>
        </form>
      </Panel>
    </div>
  );
}

interface AccionDeCheque {
  label: string;
  icon: React.ComponentType<{ size?: number }>;
  onClick: () => void;
  danger?: boolean;
}

/**
 * Las acciones de un cheque en un desplegable, para que el renglón no se
 * haga alto con cuatro o cinco botones apilados. El menú se dibuja con
 * posición fija: la tabla recorta lo que se sale de ella.
 */
function MenuDeAcciones({ acciones, disabled }: { acciones: AccionDeCheque[]; disabled: boolean }) {
  const [abierto, setAbierto] = React.useState<{ top: number; right: number } | null>(null);
  const boton = React.useRef<HTMLButtonElement>(null);
  const menu = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!abierto) return;
    const cerrar = (e: Event) => {
      if (e.type === 'mousedown' && (menu.current?.contains(e.target as Node) || boton.current?.contains(e.target as Node))) return;
      setAbierto(null);
    };
    const conEscape = (e: KeyboardEvent) => e.key === 'Escape' && setAbierto(null);
    document.addEventListener('mousedown', cerrar);
    window.addEventListener('scroll', cerrar, true);
    window.addEventListener('resize', cerrar);
    document.addEventListener('keydown', conEscape);
    return () => {
      document.removeEventListener('mousedown', cerrar);
      window.removeEventListener('scroll', cerrar, true);
      window.removeEventListener('resize', cerrar);
      document.removeEventListener('keydown', conEscape);
    };
  }, [abierto]);

  if (acciones.length === 0) return null;

  function alternar() {
    if (abierto) {
      setAbierto(null);
      return;
    }
    const r = boton.current!.getBoundingClientRect();
    // Si no entra abajo, se abre para arriba.
    const alto = acciones.length * 34 + 8;
    const top = r.bottom + alto > window.innerHeight ? Math.max(8, r.top - alto - 4) : r.bottom + 4;
    setAbierto({ top, right: window.innerWidth - r.right });
  }

  return (
    <>
      <button
        ref={boton}
        type="button"
        onClick={alternar}
        disabled={disabled}
        className="inline-flex items-center gap-1 border border-line-strong px-2 py-1 text-[12px] font-semibold uppercase tracking-[0.06em] text-text-soft transition-colors hover:bg-panel-alt hover:text-text disabled:opacity-40"
      >
        Acciones <ChevronDown size={12} />
      </button>
      {abierto && (
        <div
          ref={menu}
          style={{ top: abierto.top, right: abierto.right }}
          className="fixed z-50 min-w-[10rem] border border-line bg-panel py-1 text-left shadow-lg"
        >
          {acciones.map((a) => (
            <button
              key={a.label}
              type="button"
              onClick={() => {
                setAbierto(null);
                a.onClick();
              }}
              className={cn(
                'flex w-full items-center gap-2 px-3 py-1.5 text-[13px] font-semibold uppercase tracking-[0.04em] transition-colors',
                a.danger ? 'text-danger hover:bg-danger-soft' : 'text-text-soft hover:bg-panel-alt hover:text-text'
              )}
            >
              <a.icon size={13} />
              {a.label}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

function Kpi({
  label,
  value,
  hint,
  danger,
}: {
  label: string;
  value: string;
  hint?: string;
  danger?: boolean;
}) {
  return (
    <Panel className="p-4">
      <span className="mb-1.5 block text-[13px] font-semibold uppercase tracking-[0.06em] text-text-faint">
        {label}
      </span>
      <span className={cn('block font-display text-2xl font-medium', danger ? 'text-danger' : 'text-text')}>
        {value}
      </span>
      {hint && <span className="mt-0.5 block text-[12px] text-text-faint">{hint}</span>}
    </Panel>
  );
}
