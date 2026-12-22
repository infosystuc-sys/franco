import { CobroContado, ajustarUnicoMedio, cobroCompleto, valoresDelCobro, type PagoContado } from '@/src/components/CobroContado';
import React from 'react';
import { Receipt, AlertTriangle, ArrowRight } from 'lucide-react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { cn, formatMoney } from '@/src/lib/utils';
import { useAuth } from '@/src/lib/auth';
import { ItemsEditor } from '@/src/components/ItemsEditor';
import { AccionesDeCampo, Button, Panel, SectionHeader } from '@/src/components/ui';
import { fetchArticles, type Article } from '@/src/lib/articles';
import { fetchCustomers, formatCuit, type Customer } from '@/src/lib/customers';
import {
  fetchCompanySettings,
  isReadyToInvoice,
  type CompanySettings,
} from '@/src/lib/companySettings';
import {
  computeTotals,
  CONDICION_VENTA_LABELS,
  describeInvoiceError,
  formatDate,
  INVOICE_TYPE_LABELS,
  invoiceTypeFor,
  issueFreeInvoice,
  asignarSectorAFactura,
  type Descuento,
  fetchInvoiceById,
  fetchProximoNumero,
  LETRAS_EMISIBLES,
  PAYMENT_TERMS_DAYS,
  toDateString,
  type CondicionVenta,
  type InvoiceType,
} from '@/src/lib/invoices';
import { pedirCaeAlEmitir } from '@/src/lib/arcaFacturacion';
import { fetchPaymentMethods, type PaymentMethod } from '@/src/lib/paymentMethods';
import { describeReceiptError, fetchChequesDelRecibo, imputarSaldoAFavor, saveReceipt, type ChequeCargado } from '@/src/lib/receipts';
import {
  Blocked,
  FieldBox,
  InvoiceTopBar,
  InvoiceTotals,
  selectCabecera,
  SiNo,
} from '@/src/pages/InvoiceNew';
import { getErrorMessage, type WorkOrderItemInput } from '@/src/lib/workOrders';
import { fetchRemitoById, type Remito } from '@/src/lib/remitos';
import { fetchBanks, type Bank } from '@/src/lib/banks';
import { CheckDraftModal, type CheckDraft } from '@/src/components/CheckDraftModal';
import { ChequesCargadosModal } from '@/src/components/ChequesCargadosModal';
import { CustomerModal } from '@/src/components/CustomerModal';
import { ClienteCombobox } from '@/src/components/ClienteCombobox';
import { SelectorDeSector, sectorPorDefecto } from '@/src/components/SelectorDeSector';
import { ActualizarClienteArca } from '@/src/components/ActualizarClienteArca';
import {
  SaldoDelClienteAlFacturar,
  saldoAImputar,
  useSaldoDelCliente,
} from '@/src/components/SaldoDelClienteAlFacturar';

/**
 * Facturar sin OT ni cotización: para lo que no sale de una reparación
 * (venta de un repuesto suelto, un servicio puntual). Mismo comprobante,
 * misma cuenta corriente a 7 días — solo cambia de dónde sale el cliente
 * y los renglones: acá se cargan a mano en vez de heredarlos de una orden.
 */
export function InvoiceNewFree() {
  const { role } = useAuth();
  const navigate = useNavigate();
  const [chequesCargados, setChequesCargados] = React.useState<{ cheques: ChequeCargado[]; destino: string } | null>(null);
  const [searchParams] = useSearchParams();
  const remitoId = searchParams.get('remito');
  // "Copiar comprobante" del listado: arranca con el cliente y los renglones
  // de otra factura. Es una factura nueva: número, fecha y CAE propios.
  const copiarId = searchParams.get('copiar');

  const [customers, setCustomers] = React.useState<Customer[]>([]);
  const [arcaCliente, setArcaCliente] = React.useState<Customer | null>(null);
  const [company, setCompany] = React.useState<CompanySettings | null>(null);
  const [articles, setArticles] = React.useState<Article[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [remito, setRemito] = React.useState<Remito | null>(null);

  const [customerId, setCustomerId] = React.useState('');
  const [items, setItems] = React.useState<WorkOrderItemInput[]>([]);
  const [notes, setNotes] = React.useState('');
  const [emitRemito, setEmitRemito] = React.useState(false);
  const [paymentMethods, setPaymentMethods] = React.useState<PaymentMethod[]>([]);
  // Sin valor inicial: elegir el talonario es parte de emitir, y un X puesto
  // de entrada se confirma sin mirarlo.
  const [invoiceType, setInvoiceType] = React.useState<InvoiceType | ''>('');
  // Sin valor inicial: elegirla es parte de emitir, y un default se confirma
  // sin mirarlo. La base también la exige.
  const [condicion, setCondicion] = React.useState<CondicionVenta | ''>('');
  // Sector del cliente al que va la factura. Con un solo sector, ese.
  const [sectorId, setSectorId] = React.useState('');
  const [descuento, setDescuento] = React.useState<Descuento | null>(null);
  const [proximo, setProximo] = React.useState<string | null>(null);
  // La ficha del cliente abierta en el modal: null = cerrado, { customer: null }
  // = alta, { customer } = modificación del que ya está elegido.
  const [fichaCliente, setFichaCliente] = React.useState<{ customer: Customer | null } | null>(null);
  const [vencimiento, setVencimiento] = React.useState('');
  // El cobro de contado: uno o varios medios, más los cheques de checkDrafts.
  const [pagos, setPagos] = React.useState<PagoContado[]>([{ paymentMethodId: '', amount: 0 }]);
  const [banks, setBanks] = React.useState<Bank[]>([]);
  const [checkDrafts, setCheckDrafts] = React.useState<CheckDraft[] | null>(null);
  const [checkModalOpen, setCheckModalOpen] = React.useState(false);
  const [chequeElectronico, setChequeElectronico] = React.useState(false);
  const [issuing, setIssuing] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  // La cuenta del cliente a la vista, y cuánto de su saldo a favor se imputa
  // en esta factura (de entrada, todo lo que se pueda).
  const saldoCliente = useSaldoDelCliente(customerId);
  const [imputarSaldo, setImputarSaldo] = React.useState(true);
  const [montoSaldo, setMontoSaldo] = React.useState<number | null>(null);
  React.useEffect(() => { setMontoSaldo(null); setImputarSaldo(true); }, [customerId]);

  React.useEffect(() => {
    if (role !== 'admin') return;
    let cancelled = false;
    // El catálogo no frena la pantalla: con ~20.000 artículos es lo más pesado
    // de traer, y solo hace falta para agregar renglones. Se pide en paralelo y
    // la pantalla se muestra en cuanto están el taller y los clientes. Copiar
    // una factura o facturar un remito sí lo esperan, porque arman los
    // renglones a partir de él.
    const catalogo = fetchArticles(false);
    catalogo
      .then((rows) => !cancelled && setArticles(rows))
      .catch(() => {/* sin catálogo se puede facturar igual, con renglones a mano */});
    Promise.all([fetchCustomers(true), fetchCompanySettings()])
      .then(async ([customerRows, settings]) => {
        if (cancelled) return;
        setCustomers(customerRows);
        setCompany(settings);
        const articleRows = copiarId || remitoId ? await catalogo.catch(() => [] as Article[]) : [];
        if (cancelled) return;
        if (copiarId) {
          return fetchInvoiceById(copiarId).then((original) => {
            if (cancelled || !original) return;
            setCustomerId(original.customerId);
            if (LETRAS_EMISIBLES.includes(original.invoiceType)) setInvoiceType(original.invoiceType);
            setNotes(original.notes ?? '');
            setItems(
              original.items.map((item) => {
                // La factura guarda el código, no el artículo: se lo vuelve a
                // buscar por código para que el renglón mueva stock como uno
                // cargado a mano. El precio es el de la factura copiada.
                const articulo = item.code ? articleRows.find((a) => a.code === item.code) : undefined;
                return {
                  articleId: articulo?.id ?? null,
                  code: item.code ?? '',
                  description: item.description,
                  quantity: item.quantity,
                  unitPrice: item.unitPrice,
                };
              })
            );
          });
        }
        if (!remitoId) return;
        return fetchRemitoById(remitoId).then((r) => {
          if (cancelled || !r) return;
          setRemito(r);
          setCustomerId(r.customerId);
          setItems(
            r.items.map((item) => ({
              articleId: item.articleId,
              code: item.code ?? '',
              description: item.description,
              quantity: item.quantity,
              unitPrice: item.articleId ? articleRows.find((a) => a.id === item.articleId)?.unitPrice ?? 0 : 0,
            }))
          );
        });
      })
      .catch((err) => !cancelled && setError(getErrorMessage(err)))
      .finally(() => !cancelled && setLoading(false));
    fetchPaymentMethods(true)
      .then((data) => !cancelled && setPaymentMethods(data))
      .catch(() => {/* si falla, el check de contado queda sin opciones y no se puede tildar */});
    fetchBanks(true)
      .then((data) => !cancelled && setBanks(data))
      .catch(() => {/* si falla, el combobox de banco del cheque arranca vacío pero se puede cargar uno nuevo igual */});
    return () => { cancelled = true; };
  }, [role, remitoId, copiarId]);

  /**
   * La condición de venta habitual del cliente, propuesta una sola vez por
   * cliente. Después manda lo que haya elegido quien factura: si la cambió a
   * mano, volver a pisarla sería discutirle.
   */
  const propuestaPara = React.useRef<string | null>(null);
  React.useEffect(() => {
    const cliente = customers.find((c) => c.id === customerId);
    if (!cliente || propuestaPara.current === cliente.id) return;
    propuestaPara.current = cliente.id;
    if (cliente.condicionVenta) setCondicion(cliente.condicionVenta);
  }, [customers, customerId]);

  /**
   * El talonario no tiene valor por defecto, pero para un cliente Responsable
   * Inscripto la A no es una elección real: es la única que corresponde. Se
   * sugiere una sola vez por cliente; para cualquier otra condición, factura
   * quien emite.
   */
  const sectoresDelCliente = customers.find((c) => c.id === customerId)?.sectors ?? [];
  React.useEffect(() => {
    setSectorId(sectorPorDefecto(customers.find((c) => c.id === customerId)?.sectors));
  }, [customerId, customers]);

  const propuestaTipoPara = React.useRef<string | null>(null);
  React.useEffect(() => {
    const cliente = customers.find((c) => c.id === customerId);
    if (!cliente || propuestaTipoPara.current === cliente.id) return;
    propuestaTipoPara.current = cliente.id;
    if (cliente.taxCondition === 'RESPONSABLE_INSCRIPTO') setInvoiceType('A');
  }, [customers, customerId]);

  // La Factura A es solo para Responsables Inscriptos: si se cambia a un
  // cliente que no lo es, la A que había elegida deja de valer.
  React.useEffect(() => {
    const cliente = customers.find((c) => c.id === customerId);
    if (cliente && cliente.taxCondition !== 'RESPONSABLE_INSCRIPTO') {
      setInvoiceType((actual) => (actual === 'A' ? '' : actual));
    }
  }, [customers, customerId]);

  // Cada letra tiene su numeración: se vuelve a pedir al cambiarla.
  React.useEffect(() => {
    if (!invoiceType) { setProximo(null); return; }
    let cancelado = false;
    fetchProximoNumero(invoiceType)
      .then((p) => !cancelado && setProximo(p?.fullNumber ?? null))
      .catch(() => !cancelado && setProximo(null));
    return () => { cancelado = true; };
  }, [invoiceType]);

  if (role !== 'admin') return <Navigate to="/" replace />;

  if (loading) {
    return <div className="w-full p-8 text-center text-text-soft">Cargando…</div>;
  }

  // Si no se pudo leer la configuración, decir eso: antes caía en "faltan los
  // datos fiscales" y mandaba a cargar algo que ya estaba cargado.
  if (!company && error) {
    return (
      <Blocked title="No se pudo abrir la pantalla de facturar.">
        <p className="mb-4 text-sm text-text-soft">{error}</p>
        <Button onClick={() => window.location.reload()}>Reintentar</Button>
      </Blocked>
    );
  }

  if (!isReadyToInvoice(company)) {
    return (
      <Blocked title="Faltan los datos fiscales del taller.">
        <p className="mb-4 text-sm text-text-soft">
          La razón social, el CUIT y el punto de venta encabezan cada factura y
          definen la letra del comprobante. Sin ellos no se puede emitir.
        </p>
        <Link to="/configuracion">
          <Button>
            Cargar datos fiscales <ArrowRight size={16} />
          </Button>
        </Link>
      </Blocked>
    );
  }

  const settings = company!;
  const customer = customers.find((c) => c.id === customerId) ?? null;
  const customerCondition = customer?.taxCondition ?? 'CONSUMIDOR_FINAL';
  // La letra la elige quien emite; para el IVA manda la que le correspondería
  // al cliente, también en la X, para que el total dé lo mismo.
  const letraFiscal = invoiceTypeFor(settings.taxCondition, customerCondition);
  // Sin talonario elegido todavía, la previsualización usa la letra fiscal:
  // el total no puede quedar en blanco solo porque falta esa elección.
  const totals = computeTotals(items, invoiceType === '' ? letraFiscal : invoiceType, descuento);
  const imputado = saldoAImputar(saldoCliente, totals.total, imputarSaldo, montoSaldo);
  // Lo que falta cobrar con medios de pago, después del saldo a favor.
  const aCobrar = Math.round((totals.total - imputado) * 100) / 100;
  // Con un solo medio, ese medio cubre lo que falte (el total menos los
  // cheques): el caso de siempre no pide escribir el importe.
  const pagosEfectivos = ajustarUnicoMedio(pagos, checkDrafts, aCobrar);
  // Lo ya asignado, para proponer el importe del próximo cheque. El medio
  // único no cuenta: es el que absorbe lo que el cheque no cubra.
  const totalCobradoSinUnico =
    (checkDrafts ?? []).reduce((s, c) => s + c.amount, 0) +
    (pagos.length > 1 ? pagos.reduce((s, p) => s + (p.amount > 0 ? p.amount : 0), 0) : 0);

  const isCash = condicion === 'CONTADO';

  const emptyLines = items.filter((item) => item.description.trim() === '').length;
  // Factura A: solo si el cliente es Responsable Inscripto.
  const puedeFacturaA = customer?.taxCondition === 'RESPONSABLE_INSCRIPTO';
  const canIssue =
    !!customerId && items.length > 0 && totals.total > 0 && emptyLines === 0 &&
    condicion !== '' && invoiceType !== '' && (invoiceType !== 'A' || puedeFacturaA) &&
    (!isCash || (aCobrar <= 0 ? !checkDrafts?.length : cobroCompleto(pagosEfectivos, checkDrafts, aCobrar))) && !issuing;

  const issueDate = new Date();
  const dueDate = new Date();
  // El plazo de la cuenta corriente es el del cliente; si no tiene, el general.
  if (!isCash) dueDate.setDate(dueDate.getDate() + (customer?.paymentTermsDays ?? PAYMENT_TERMS_DAYS));

  async function handleIssue() {
    if (!customer || !canIssue) return;
    const confirmed = window.confirm(
      `Emitir ${INVOICE_TYPE_LABELS[invoiceType]} por $ ${formatMoney(totals.total)} a ${customer.name}` +
        `${isCash ? ' y cobrarla de contado' : ''}?\n\n` +
        (imputado > 0 ? `Se imputan $ ${formatMoney(imputado)} del saldo a favor del cliente.\n\n` : '') +
        (invoiceType === 'X'
          ? 'Es un comprobante interno, sin validez fiscal.\n\nUna vez emitido no se puede editar: solo anular.'
          : 'Se le va a pedir el CAE a ARCA en este mismo paso. Si lo autoriza, el ' +
            'comprobante queda emitido y solo se puede revertir con una nota de crédito.')
    );
    if (!confirmed) return;

    setIssuing(true);
    setError(null);
    try {
      const issued = await issueFreeInvoice(
        customer.id, items, notes, emitRemito, invoiceType, condicion as CondicionVenta,
        isCash ? null : (vencimiento || toDateString(dueDate)), remitoId, descuento
      );
      if (sectorId) await asignarSectorAFactura(issued.id, sectorId);

      // El CAE va en el mismo acto, no en un paso posterior. La X no pasa por
      // acá: no es fiscal y nace emitida.
      // Sin CAE también se vuelve al listado: la factura queda ahí marcada como
      // pendiente o rechazada, con "Pedir el CAE a ARCA" en Más acciones.
      if (invoiceType !== 'X' && !(await pedirCaeAlEmitir(issued.id, issued.fullNumber))) {
        navigate('/facturas');
        return;
      }

      // El saldo a favor se aplica con el recibo que ya existe: no se registra
      // otro, porque la plata entró una sola vez.
      if (imputado > 0) {
        try {
          await imputarSaldoAFavor(issued.id, imputado);
        } catch (saldoErr) {
          window.alert(
            `La factura ${issued.fullNumber} se emitió, pero no se pudo imputar el saldo a favor: ` +
              `${describeReceiptError(getErrorMessage(saldoErr))}\n\nImputalo a mano desde Imputaciones.`
          );
        }
      }

      // En contado, el recibo es por lo que se cobra ahora.
      if (isCash && aCobrar > 0) {
        try {
          const guardado = await saveReceipt(
            { customerId: customer.id, receiptDate: toDateString(new Date()), notes: 'Factura de contado' },
            [{ invoiceId: issued.id, amount: aCobrar }],
            valoresDelCobro(pagosEfectivos, checkDrafts)
          );
          // El número interno de los cheques se ve acá, no en el listado.
          const cheques = await fetchChequesDelRecibo(guardado.id);
          if (cheques.length > 0) {
            setChequesCargados({ cheques, destino: '/facturas' });
            return;
          }
        } catch (receiptErr) {
          window.alert(
            `La factura ${issued.fullNumber} se emitió, pero el cobro automático falló: ` +
              `${describeReceiptError(getErrorMessage(receiptErr))}\n\nRegistralo a mano desde Cobranzas.`
          );
        }
      }
      navigate('/facturas');
    } catch (err) {
      setError(describeInvoiceError(getErrorMessage(err)));
      setIssuing(false);
    }
  }

  return (
    <div className="w-full">
      <InvoiceTopBar
        title="Factura de venta"
        numero={proximo}
        cancelHref="/facturas"
        onIssue={handleIssue}
        issuing={issuing}
        canIssue={canIssue}
      />

      {error && (
        <div className="mb-6 rounded-md border border-danger/40 bg-danger-soft px-4 py-3 text-sm text-danger">{error}</div>
      )}

      {/* Tres filas sobre cuatro columnas: el cliente y la letra se llevan
          media pantalla cada uno porque son los campos largos, y a su derecha
          van los cortos. Cobrado con queda al lado de la condición de venta,
          que es lo que lo hace aparecer. */}
      <div className="mb-6 grid grid-cols-2 gap-x-6 gap-y-4 border-b-2 border-accent px-4 py-4 sm:grid-cols-4 sm:px-5">
        <FieldBox label="Cliente" className="col-span-2">
          {/* El alta y la modificación van pegadas al campo: facturar no puede
              obligar a salir a Clientes, arreglar la ficha y volver a empezar.
              Modificar se permite aun con remito —cambia la ficha, no a quién
              se le factura—; dar de alta otro, no. */}
          <div className="flex">
            <ClienteCombobox
              clientes={customers}
              value={customerId}
              onChange={(id) => setCustomerId(id)}
              disabled={!!remito}
              className={cn('rounded-r-none', !customerId && 'field-required')}
            />
            <AccionesDeCampo
              nuevo={{
                titulo: 'Dar de alta un cliente nuevo',
                onClick: () => setFichaCliente({ customer: null }),
                // Con un remito de origen el cliente ya está decidido: dar de
                // alta otro acá no cambiaría a quién se le factura.
                disabled: !!remito,
              }}
              modificar={{
                titulo: 'Modificar la ficha del cliente',
                onClick: () => customer && setFichaCliente({ customer }),
                disabled: !customer,
              }}
              arca={{
                titulo: 'Actualizar los datos del cliente desde ARCA',
                onClick: () => customer && setArcaCliente(customer),
                disabled: !customer,
              }}
            />
          </div>
          {remito && (
            <span className="mt-1 block text-[11px] normal-case text-text-soft">
              Lo fija el remito — no se cambia acá.
            </span>
          )}
          {sectoresDelCliente.length > 0 && (
            <div className="mt-2">
              <span className="mb-1 block text-[11px] font-semibold uppercase tracking-[0.06em] text-text-soft">
                Sector — a quién se le manda la factura
              </span>
              <SelectorDeSector sectores={sectoresDelCliente} value={sectorId} onChange={setSectorId} className="normal-case" />
            </div>
          )}
        </FieldBox>

        <FieldBox label="Emisión">
          <span className="block">{formatDate(toDateString(issueDate))}</span>
          <span className="block text-[11px] normal-case text-text-soft">Hoy</span>
        </FieldBox>

        <FieldBox label="Vencimiento">
          {condicion === 'CUENTA_CORRIENTE' ? (
            <>
              <input
                type="date"
                value={vencimiento || toDateString(dueDate)}
                min={toDateString(issueDate)}
                onChange={(e) => setVencimiento(e.target.value)}
                className="w-full border-0 bg-transparent p-0 font-mono text-[13px] font-semibold text-text focus:outline-none"
              />
              <span className="mt-1 block text-[11px] normal-case text-text-soft">
                Se puede corregir después desde la factura.
              </span>
            </>
          ) : (
            <>
              <span className="block">
                {condicion === '' ? '—' : formatDate(toDateString(issueDate))}
              </span>
              <span className="mt-1 block text-[11px] normal-case text-text-soft">
                {condicion === '' ? 'Según la condición de venta' : 'Contado: vence el mismo día'}
              </span>
            </>
          )}
        </FieldBox>

        <FieldBox label="Tipo de factura" className="col-span-2">
          {/* La letra y el número, uno al lado del otro y del mismo tamaño:
              juntos son la identidad del comprobante. */}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <select
              value={invoiceType}
              onChange={(e) => setInvoiceType(e.target.value as InvoiceType)}
              className={cn(selectCabecera, 'w-auto shrink-0', invoiceType === '' && 'border-danger text-danger')}
            >
              <option value="">Elegí un talonario…</option>
              {LETRAS_EMISIBLES.map((l) => (
                <option key={l} value={l} disabled={l === 'A' && !puedeFacturaA}>
                  {INVOICE_TYPE_LABELS[l]}{l === 'A' && !puedeFacturaA ? ' (solo Resp. Inscripto)' : ''}
                </option>
              ))}
            </select>
            {invoiceType !== '' && (
              <span className="whitespace-nowrap font-mono text-sm normal-case text-text">
                {proximo ?? (invoiceType === 'X' ? 'Sin validez fiscal' : 'Numeración fiscal')}
              </span>
            )}
          </div>
        </FieldBox>

        {/* Con remito de origen no hay nada que elegir: ya existe y se vincula,
            así que el campo muestra cuál en vez de preguntar. Ocupa dos
            columnas para cerrar la fila de la letra: así la condición de venta
            arranca una fila nueva y no se cuela en el hueco. */}
        <FieldBox label="Remito" className="col-span-2">
          {remito ? (
            <>
              <span className="block font-mono text-[13px] font-semibold text-text">
                {remito.fullNumber}
              </span>
              <span className="mt-1 block text-[11px] normal-case text-text-soft">
                Es el remito que se factura
              </span>
            </>
          ) : (
            <>
              <SiNo value={emitRemito} onChange={setEmitRemito} />
              <span className="mt-1 block text-[11px] normal-case text-text-soft">
                Emitir junto con la factura
              </span>
            </>
          )}
        </FieldBox>

        <FieldBox label="Condición de venta">
          <select
            value={condicion}
            onChange={(e) => setCondicion(e.target.value as CondicionVenta)}
            className={cn(selectCabecera, 'w-full', condicion === '' && 'border-danger text-danger')}
          >
            <option value="">Elegí una…</option>
            <option value="CUENTA_CORRIENTE">{CONDICION_VENTA_LABELS.CUENTA_CORRIENTE}</option>
            <option value="CONTADO">{CONDICION_VENTA_LABELS.CONTADO}</option>
          </select>
          <span className="mt-1 block text-[11px] normal-case text-text-soft">
            {condicion === ''
              ? 'Obligatoria para emitir'
              : isCash
                ? 'Se cobra al emitir'
                : 'Queda impaga: se cobra desde Cobranzas'}
          </span>
        </FieldBox>

        <FieldBox label="Cuenta del cliente" className="col-span-2">
          <SaldoDelClienteAlFacturar
            saldo={saldoCliente}
            total={totals.total}
            contado={isCash}
            imputar={imputarSaldo}
            onImputarChange={setImputarSaldo}
            monto={montoSaldo}
            onMontoChange={setMontoSaldo}
            imputado={imputado}
          />
        </FieldBox>

        {isCash && aCobrar <= 0 && (
          <FieldBox label="Cobrado con" className="col-span-2">
            <span className="block normal-case text-text-soft">Saldo a favor del cliente</span>
          </FieldBox>
        )}

        {isCash && aCobrar > 0 && (
          <FieldBox label="Cobrado con" className="col-span-2">
            {/* Uno o varios medios (y cheques): la suma tiene que dar lo que
                falta después del saldo a favor. */}
            <CobroContado
              total={aCobrar}
              paymentMethods={paymentMethods}
              pagos={pagosEfectivos}
              onPagosChange={setPagos}
              cheques={checkDrafts}
              onAgregarCheque={(electronico) => {
                setChequeElectronico(electronico);
                setCheckModalOpen(true);
              }}
              onQuitarCheque={(i) =>
                setCheckDrafts((actuales) => {
                  const quedan = (actuales ?? []).filter((_, j) => j !== i);
                  return quedan.length ? quedan : null;
                })
              }
            />
          </FieldBox>
        )}
      </div>

      <Panel className="mb-4 rounded-lg p-4">
        <ItemsEditor
          descripcionEditable
          items={items}
          onChange={setItems}
          articles={articles}
          editable
          descuento={descuento}
          onDescuentoChange={setDescuento}
          totals={<InvoiceTotals type={invoiceType === '' ? letraFiscal : invoiceType} totals={totals} descuento={descuento} />}
        />

        {emptyLines > 0 && (
          <p className="mt-4 flex items-center gap-1.5 text-xs text-danger">
            <AlertTriangle size={14} />
            {emptyLines === 1
              ? 'Hay un renglón sin descripción.'
              : `Hay ${emptyLines} renglones sin descripción.`}
          </p>
        )}
      </Panel>

      {/* Con qué se cobra subió al encabezado, así que abajo queda solo lo
          único que no es una decisión: el texto que sale impreso. */}
      <Panel className="mb-10 rounded-lg p-4">
        <SectionHeader title="Observaciones" className="mb-3" />
        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={3}
          placeholder="Texto que sale impreso en el comprobante. Opcional."
          className="w-full resize-y border border-line bg-panel px-3 py-2 text-sm focus:border-accent-deep focus:outline-none"
        />
      </Panel>

      {fichaCliente && (
        <CustomerModal
          customer={fichaCliente.customer}
          onClose={() => setFichaCliente(null)}
          onSaved={(guardado) => {
            const eraAlta = fichaCliente.customer === null;
            setFichaCliente(null);
            setCustomers((actuales) =>
              (eraAlta
                ? [...actuales, guardado]
                : actuales.map((c) => (c.id === guardado.id ? guardado : c))
              ).sort((a, b) => a.name.localeCompare(b.name))
            );
            // Queda elegido: es para eso que se lo dio de alta desde acá.
            if (eraAlta) setCustomerId(guardado.id);
          }}
        />
      )}

      {arcaCliente && (
        <ActualizarClienteArca
          cliente={arcaCliente}
          onClose={() => setArcaCliente(null)}
          onActualizado={(c) => {
            setArcaCliente(null);
            setCustomers((actuales) => actuales.map((x) => (x.id === c.id ? c : x)));
          }}
        />
      )}

      {chequesCargados && (
        <ChequesCargadosModal
          titulo="Cobro registrado"
          cheques={chequesCargados.cheques}
          onClose={() => navigate(chequesCargados.destino)}
        />
      )}

      {checkModalOpen && (
        <CheckDraftModal
          electronico={chequeElectronico}
          remainingBase={Math.max(0, Math.round((aCobrar - totalCobradoSinUnico) * 100) / 100)}
          banks={banks}
          onBankCreated={(bank) => setBanks((current) => [...current, bank])}
          onConfirm={(checks) => {
            setCheckDrafts((actuales) => [...(actuales ?? []), ...checks]);
            setCheckModalOpen(false);
          }}
          onClose={() => setCheckModalOpen(false)}
        />
      )}
    </div>
  );
}
