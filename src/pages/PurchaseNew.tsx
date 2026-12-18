import React from 'react';
import { Plus, Save, XCircle, AlertTriangle, Package, Boxes, PackagePlus } from 'lucide-react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { cn, formatMoney, todayLocal } from '@/src/lib/utils';
import { useAuth } from '@/src/lib/auth';
import { Button, PageHeader, Panel, SectionHeader } from '@/src/components/ui';
import { labelClass, inputClass } from '@/src/components/FiscalFields';
import { PurchaseArticlePicker } from '@/src/components/PurchaseArticlePicker';
import { fetchPaymentMethods, type PaymentMethod } from '@/src/lib/paymentMethods';
import { describePaymentOrderError, fetchOpenPurchaseDocs, savePaymentOrder } from '@/src/lib/paymentOrders';
import { PurchaseItemRow } from '@/src/components/purchase/PurchaseItemRow';
import { ConceptoNuevoModal } from '@/src/components/purchase/ConceptoNuevoModal';
import { PurchaseTaxRow } from '@/src/components/purchase/PurchaseTaxRow';
import { PurchaseTotalsSummary } from '@/src/components/purchase/PurchaseTotalsSummary';
import { formatCuit, TAX_CONDITION_LABELS } from '@/src/lib/fiscal';
import { getErrorMessage } from '@/src/lib/workOrders';
import { fetchSuppliers, type Supplier } from '@/src/lib/suppliers';
import { fetchExpenseConcepts, type ExpenseConcept } from '@/src/lib/expenseConcepts';
import { fetchArticles, type Article } from '@/src/lib/articles';
import { fetchTaxRates, type TaxRate } from '@/src/lib/taxRates';
import {
  computePurchaseTotals,
  describePurchaseError,
  proposeDueDate,
  fetchRenglonesParaAcreditar,
  registrarNotaDeCreditoTotal,
  type FacturaAcreditable,
  PURCHASE_DOC_TYPE_LABELS,
  PURCHASE_DOC_TYPES,
  PURCHASE_LETTERS,
  savePurchaseInvoice,
  suggestedTaxAmount,
  type PurchaseDocType,
  type PurchaseFootTax,
  type PurchaseKind,
  type PurchaseLetter,
  type PurchaseLine,
} from '@/src/lib/purchases';
import { ClienteCombobox } from '@/src/components/ClienteCombobox';
import { LeerFacturaConIA } from '@/src/components/purchase/LeerFacturaConIA';
import { SelectorModoDeCarga } from '@/src/components/purchase/SelectorModoDeCarga';
import { recordarModoDeCarga } from '@/src/lib/modoDeCargaCompra';
import { SupplierModal } from '@/src/components/SupplierModal';
import { ArticleModal } from '@/src/components/ArticleModal';
import { fetchDefaultMarkup } from '@/src/lib/priceLists';
import { ReferenciaNotaDeCredito, type ModoNotaDeCredito } from '@/src/components/purchase/ReferenciaNotaDeCredito';

const EMPTY_LINE: PurchaseLine = {
  articleId: null,
  conceptId: null,
  code: '',
  description: '',
  quantity: 1,
  unitPrice: 0,
  discountPercent: 0,
  vatRateId: '',
};

/**
 * Carga de un comprobante de compra, en sus dos formas.
 *
 * El comprobante ya existe en papel: acá se transcribe. Por eso el número no
 * se genera y por eso los importes del pie quedan editables — tienen que
 * poder cerrar exacto con lo que el proveedor imprimió, aunque él haya
 * redondeado distinto.
 *
 * La diferencia entre las dos formas es el cuerpo y sus consecuencias: los
 * renglones de artículo mueven stock y actualizan el precio de compra; los de
 * concepto no tocan nada fuera del comprobante.
 */
export function PurchaseNew() {
  // Pasar de artículos a conceptos es otra carga: sin la key, el formulario
  // seguía con los renglones y el proveedor de la anterior.
  const { kind } = useParams();
  return <CargaDeCompra key={kind} />;
}

function CargaDeCompra() {
  const { role } = useAuth();
  const { kind: kindParam } = useParams();
  const navigate = useNavigate();

  const kind: PurchaseKind = kindParam === 'articulos' ? 'ARTICULOS' : 'CONCEPTOS';
  const isArticles = kind === 'ARTICULOS';

  const [suppliers, setSuppliers] = React.useState<Supplier[]>([]);
  const [concepts, setConcepts] = React.useState<ExpenseConcept[]>([]);
  const [altaConcepto, setAltaConcepto] = React.useState(false);
  const [articles, setArticles] = React.useState<Article[]>([]);
  const [rates, setRates] = React.useState<TaxRate[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [showPicker, setShowPicker] = React.useState(false);
  // Alta de un artículo que no está en el catálogo: se crea y entra como renglón.
  const [altaDeArticulo, setAltaDeArticulo] = React.useState(false);
  const [defaultMarkup, setDefaultMarkup] = React.useState<number | null>(null);

  // ── Encabezado
  const [supplierId, setSupplierId] = React.useState('');
  // Alta de un proveedor sin salir de la carga: habitual (queda en el
  // listado de Proveedores) u ocasional (una compra suelta).
  const [altaProveedor, setAltaProveedor] = React.useState<null | 'habitual' | 'ocasional'>(null);
  // Nota de crédito: la factura que acredita y si la acredita entera o en
  // parte. Desde la ficha de una factura se llega con ?acredita=<id>.
  const [searchParams] = useSearchParams();
  const esDesdeFactura = !!searchParams.get('acredita');
  // La próxima "Nueva" del listado abre esta misma forma de carga. Una nota
  // de crédito hecha desde una factura no cuenta: es un caso aparte.
  React.useEffect(() => {
    if (!esDesdeFactura && (kindParam === 'articulos' || kindParam === 'conceptos')) {
      recordarModoDeCarga({ via: 'manual', clase: kindParam });
    }
  }, [esDesdeFactura, kindParam]);
  const [creditsInvoiceId, setCreditsInvoiceId] = React.useState('');
  const [facturaAcreditada, setFacturaAcreditada] = React.useState<FacturaAcreditable | null>(null);
  const [modoNC, setModoNC] = React.useState<ModoNotaDeCredito>('TOTAL');
  const [docType, setDocType] = React.useState<PurchaseDocType>('FACTURA');
  const [letter, setLetter] = React.useState<PurchaseLetter>('A');
  const [salesPoint, setSalesPoint] = React.useState('');
  const [number, setNumber] = React.useState('');
  const [issueDate, setIssueDate] = React.useState(todayLocal());
  const [receivedDate, setReceivedDate] = React.useState(todayLocal());
  const [dueDate, setDueDate] = React.useState('');
  const [dueDateTouched, setDueDateTouched] = React.useState(false);
  // Condición de compra: la de la ficha del proveedor, que se puede cambiar
  // para esta compra. En contado, al guardar se registra la orden de pago con
  // el medio elegido (igual que en la carga con IA).
  const [condicion, setCondicion] = React.useState<'CONTADO' | 'CUENTA_CORRIENTE'>('CUENTA_CORRIENTE');
  const [medioDePagoId, setMedioDePagoId] = React.useState('');
  const [mediosDePago, setMediosDePago] = React.useState<PaymentMethod[]>([]);
  // Solo se pregunta en NC y ND: la factura de artículos siempre mueve stock.
  const [movesStock, setMovesStock] = React.useState(false);

  // ── Cuerpo y pie
  const [lines, setLines] = React.useState<PurchaseLine[]>([]);
  const [generalDiscount, setGeneralDiscount] = React.useState('0');
  const [footTaxes, setFootTaxes] = React.useState<PurchaseFootTax[]>([]);
  const [notes, setNotes] = React.useState('');
  const [declaredTotal, setDeclaredTotal] = React.useState('');

  React.useEffect(() => {
    if (role !== 'admin') return;
    let cancelled = false;

    Promise.all([
      fetchSuppliers(true),
      fetchTaxRates(true),
      isArticles ? fetchArticles(false) : Promise.resolve([] as Article[]),
      isArticles ? Promise.resolve([] as ExpenseConcept[]) : fetchExpenseConcepts(true),
    ])
      .then(([s, r, a, c]) => {
        if (cancelled) return;
        setSuppliers(s);
        setRates(r);
        setArticles(a);
        setConcepts(c);
        // El IVA más común arranca preseleccionado: en la mayoría de las
        // facturas todos los renglones van al 21%.
        const general = r.find((rate) => rate.kind === 'IVA' && rate.rate === 21);
        // En conceptos se arranca con un renglón en blanco listo para tipear.
        // En artículos no: el renglón nace de elegir uno del catálogo.
        if (!isArticles) setLines([{ ...EMPTY_LINE, vatRateId: general?.id ?? '' }]);
        const acredita = searchParams.get('acredita');
        const proveedor = searchParams.get('proveedor');
        if (acredita && proveedor) {
          setDocType('NOTA_CREDITO');
          setSupplierId(proveedor);
          setCreditsInvoiceId(acredita);
        }
      })
      .catch((err) => !cancelled && setError(describePurchaseError(getErrorMessage(err))))
      .finally(() => !cancelled && setLoading(false));

    return () => {
      cancelled = true;
    };
  }, [role, isArticles]);

  const supplier = suppliers.find((s) => s.id === supplierId) ?? null;
  const vatRates = React.useMemo(() => rates.filter((r) => r.kind === 'IVA'), [rates]);
  const footRates = React.useMemo(
    () => rates.filter((r) => r.kind === 'PERCEPCION' || r.kind === 'IMPUESTO_INTERNO'),
    [rates]
  );

  // La NC suele ser devolución, así que arranca marcada; la ND casi nunca
  // trae mercadería, así que arranca desmarcada. La factura no pregunta.
  React.useEffect(() => {
    if (!isArticles) return;
    setMovesStock(docType === 'NOTA_CREDITO');
  }, [docType, isArticles]);

  React.useEffect(() => {
    fetchPaymentMethods(true)
      .then((medios) => {
        // La cartera de cheques no paga sola: un cheque se endosa desde Pagos.
        const usables = medios.filter((m) => m.kind !== 'CARTERA_CHEQUES');
        setMediosDePago(usables);
        const efectivo = usables.find((m) => m.kind === 'EFECTIVO');
        setMedioDePagoId((actual) => actual || (efectivo?.id ?? ''));
      })
      .catch((err) => setError(getErrorMessage(err)));
  }, []);

  React.useEffect(() => {
    if (supplier) setCondicion(supplier.purchaseCondition);
  }, [supplier?.id]);

  // La nota de crédito no se paga: no tiene condición de compra.
  const esContado = condicion === 'CONTADO' && docType !== 'NOTA_CREDITO';

  React.useEffect(() => {
    // Contado: vence el mismo día del comprobante.
    if (esContado) {
      setDueDate(issueDate);
      return;
    }
    if (dueDateTouched || !supplier || !issueDate) return;
    setDueDate(proposeDueDate(issueDate, supplier.paymentTermsDays));
  }, [supplier, issueDate, dueDateTouched, esContado]);

  const totals = React.useMemo(
    () => computePurchaseTotals(lines, footTaxes, Number(generalDiscount) || 0, vatRates),
    [lines, footTaxes, generalDiscount, vatRates]
  );

  const esNC = docType === 'NOTA_CREDITO';
  // La NC total no lleva renglones propios: la base copia la factura entera.
  const esNCTotal = esNC && modoNC === 'TOTAL' && !!facturaAcreditada;

  if (role !== 'admin') return <Navigate to="/" replace />;
  if (kindParam !== 'articulos' && kindParam !== 'conceptos') {
    return <Navigate to="/compras" replace />;
  }

  if (loading) {
    return <div className="w-full p-8 text-center text-text-soft">Cargando padrones…</div>;
  }

  function patchLine(index: number, patch: Partial<PurchaseLine>) {
    setLines((current) => current.map((line, i) => (i === index ? { ...line, ...patch } : line)));
  }

  // Un comprobante X no lleva IVA: sus renglones van como no gravados.
  const noGravadoId =
    (vatRates.find((r) => r.vatTreatment === 'NO_GRAVADO') ?? vatRates.find((r) => r.rate === 0))?.id ?? '';

  function defaultVatRateId(): string {
    if (letter === 'X' && noGravadoId) return noGravadoId;
    return (vatRates.find((r) => r.rate === 21) ?? vatRates[0])?.id ?? '';
  }

  function cambiarLetra(nueva: PurchaseLetter) {
    setLetter(nueva);
    if (nueva === 'X' && noGravadoId) setLines((current) => current.map((l) => ({ ...l, vatRateId: noGravadoId })));
  }

  function addConceptLine() {
    setLines((current) => [...current, { ...EMPTY_LINE, vatRateId: defaultVatRateId() }]);
  }

  // El concepto recién creado va al primer renglón que todavía no tiene uno;
  // si están todos completos, abre un renglón nuevo con él.
  function conceptoCreado(concept: ExpenseConcept) {
    setConcepts((current) => [...current, concept].sort((a, b) => a.name.localeCompare(b.name, 'es')));
    setLines((current) => {
      const libre = current.findIndex((l) => !l.conceptId);
      if (libre >= 0) return current.map((l, i) => (i === libre ? { ...l, conceptId: concept.id } : l));
      return [...current, { ...EMPTY_LINE, vatRateId: defaultVatRateId(), conceptId: concept.id }];
    });
    setAltaConcepto(false);
  }

  function addArticle(article: Article) {
    setLines((current) => [
      ...current,
      {
        ...EMPTY_LINE,
        articleId: article.id,
        code: article.code,
        description: article.description,
        // Se propone lo que se venía pagando; el precio real sale del papel.
        unitPrice: article.purchasePrice ?? 0,
        vatRateId: defaultVatRateId(),
      },
    ]);
    setShowPicker(false);
  }

  async function abrirAltaDeArticulo() {
    // El margen general propone el precio de venta del artículo nuevo.
    if (defaultMarkup === null) {
      try {
        setDefaultMarkup(await fetchDefaultMarkup());
      } catch {
        setDefaultMarkup(0);
      }
    }
    setAltaDeArticulo(true);
  }

  function addFootTax(taxRateId: string) {
    if (!taxRateId || footTaxes.some((tax) => tax.taxRateId === taxRateId)) return;
    const rate = footRates.find((r) => r.id === taxRateId);
    if (!rate) return;
    setFootTaxes((current) => [...current, { taxRateId, amount: suggestedTaxAmount(rate, totals) }]);
  }

  const missingVat = lines.some((line) => !line.vatRateId);
  const missingDescription = lines.some((line) => line.description.trim() === '');

  // Alerta de precio: compara contra lo que ya tenía cargado el artículo, no
  // contra nada que se recalcule en este mismo guardado (ese precio se
  // actualiza recién al guardar, ver stockMoves más abajo). No bloquea nada,
  // solo avisa — puede ser un aumento real del proveedor, no un error de tipeo.
  const priceAlerts = isArticles
    ? lines
        .map((line) => {
          if (!line.articleId || line.unitPrice <= 0) return null;
          const article = articles.find((a) => a.id === line.articleId);
          if (!article) return null;
          const lastCost = article.purchasePrice;
          if (lastCost && lastCost > 0 && line.unitPrice > lastCost * 1.1) {
            const pct = Math.round(((line.unitPrice - lastCost) / lastCost) * 100);
            return `${line.code}: ${pct}% más caro que la última compra ($ ${formatMoney(lastCost)})`;
          }
          if (line.unitPrice > article.unitPrice) {
            return `${line.code}: a este costo, el precio de venta actual ($ ${formatMoney(article.unitPrice)}) queda por debajo — conviene actualizarlo`;
          }
          return null;
        })
        .filter((msg): msg is string => msg !== null)
    : [];
  const encabezadoCompleto =
    !!supplierId &&
    salesPoint.trim() !== '' &&
    Number(salesPoint) >= 0 &&
    Number(number) > 0 &&
    !!issueDate &&
    (esNCTotal || !!dueDate);
  const canSave =
    encabezadoCompleto &&
    (!esNC || !!creditsInvoiceId) &&
    (!esContado || !!medioDePagoId) &&
    (esNCTotal ||
      (lines.length > 0 && !missingVat && !missingDescription && totals.total > 0)) &&
    !saving;

  async function copiarRenglonesDeLaFactura() {
    if (!creditsInvoiceId) return;
    setError(null);
    try {
      const copia = await fetchRenglonesParaAcreditar(creditsInvoiceId);
      setLines(copia.lines);
      setFootTaxes(copia.footTaxes);
      setGeneralDiscount(String(copia.generalDiscountPercent));
    } catch (err) {
      setError(describePurchaseError(getErrorMessage(err)));
    }
  }

  const stockMoves = isArticles && (docType === 'FACTURA' || movesStock);

  async function handleSave() {
    if (!canSave || !supplier) return;
    setSaving(true);
    setError(null);
    try {
      if (esNCTotal) {
        await registrarNotaDeCreditoTotal(creditsInvoiceId, {
          letter,
          salesPoint: Number(salesPoint),
          number: Number(number),
          issueDate,
          receivedDate,
          movesStock,
          notes,
        });
        navigate('/compras');
        return;
      }
      const saved = await savePurchaseInvoice(
        {
          kind,
          docType,
          letter,
          salesPoint: Number(salesPoint),
          number: Number(number),
          supplierId,
          issueDate,
          receivedDate,
          dueDate,
          paymentTermsDays: supplier.paymentTermsDays,
          generalDiscountPercent: Number(generalDiscount) || 0,
          movesStock,
          notes,
          creditsInvoiceId: esNC ? creditsInvoiceId : null,
        },
        lines,
        footTaxes
      );
      // Contado: se paga en el mismo acto. La compra ya quedó guardada, así
      // que si el pago falla se avisa y se sigue: se puede pagar desde Pagos.
      if (esContado) {
        try {
          const pendiente = (await fetchOpenPurchaseDocs(supplierId)).find((d) => d.id === saved.id)?.pending ?? 0;
          if (pendiente > 0) {
            await savePaymentOrder(
              { supplierId, paymentDate: issueDate, notes: `Pago de contado de ${saved.fullNumber}` },
              [{ purchaseInvoiceId: saved.id, amount: pendiente }],
              [{ kind: 'MEDIO_PAGO', amount: pendiente, paymentMethodId: medioDePagoId }]
            );
          }
        } catch (err) {
          window.alert(
            `La compra ${saved.fullNumber} se guardó, pero no se pudo registrar el pago de contado: ` +
              `${describePaymentOrderError(getErrorMessage(err))}

Registralo desde Pagos.`
          );
        }
      }
      navigate('/compras');
    } catch (err) {
      setError(describePurchaseError(getErrorMessage(err)));
      setSaving(false);
    }
  }

  return (
    <div className="w-full">
      <PageHeader
        title={isArticles ? 'Compra de artículos' : 'Compra de conceptos'}
        meta={
          <span className="inline-flex items-center gap-1.5 rounded border border-line-strong bg-panel px-2 py-1 text-[13px] font-semibold uppercase tracking-[0.08em] text-text-soft">
            {isArticles ? <Boxes size={14} /> : <Package size={14} />}
            {isArticles ? 'Mueve stock' : 'Sin stock'}
          </span>
        }
        subtitle={
          isArticles
            ? 'Repuestos del catálogo. Repone stock y actualiza el precio de compra.'
            : 'Gastos sin artículos ni stock asociado: fletes, servicios, honorarios.'
        }
        actions={
          <>
            {/* La factura de conceptos se puede cargar sacándole una foto: la
                IA la lee y se sigue en la revisión del borrador. */}
            {!isArticles && <LeerFacturaConIA kind="CONCEPTOS" onError={setError} compacto />}
            <Link to="/compras">
              <Button variant="ghost" type="button"><XCircle size={16} /> Cancelar</Button>
            </Link>
            <Button onClick={handleSave} disabled={!canSave}>
              <Save size={16} /> {saving ? 'Guardando…' : 'Guardar comprobante'}
            </Button>
          </>
        }
      />

      {!esDesdeFactura && (
        <SelectorModoDeCarga actual={{ via: 'manual', clase: isArticles ? 'articulos' : 'conceptos' }} />
      )}

      {error && (
        <div className="mb-6 rounded-md border border-danger/40 bg-danger-soft px-4 py-3 text-sm text-danger">{error}</div>
      )}

      {/* ── ENCABEZADO ─────────────────────────────────────────────── */}
      <Panel className="mb-6 p-5">
        <SectionHeader title="Encabezado" />

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-6">
          <label className={cn(labelClass, 'sm:col-span-3')}>
            Proveedor *
            <ClienteCombobox
              entidad="proveedor"
              clientes={suppliers}
              value={supplierId}
              onChange={(id) => {
                setSupplierId(id);
                setCreditsInvoiceId('');
                setFacturaAcreditada(null);
              }}
              className={cn('mt-1', !supplierId && 'field-required')}
            />
            {supplier && (
              <span className="mt-1 block text-[12px] font-normal normal-case text-text-soft">
                {TAX_CONDITION_LABELS[supplier.taxCondition]} · plazo {supplier.paymentTermsDays} días
              </span>
            )}
            {suppliers.length === 0 && (
              <span className="mt-1 block text-[12px] font-normal normal-case text-danger">
                No hay proveedores activos. Cargá uno con "Proveedor nuevo".
              </span>
            )}
            {!supplierId && (
              <span className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
                <button
                  type="button"
                  onClick={() => setAltaProveedor('habitual')}
                  className="text-[12px] font-semibold normal-case text-accent-deep hover:underline"
                >
                  + Proveedor nuevo
                </button>
                {/* Una compra suelta (la estación de servicio de la ruta): se da de
                    alta como ocasional y no ensucia el listado de Proveedores. */}
                {!isArticles && (
                  <button
                    type="button"
                    onClick={() => setAltaProveedor('ocasional')}
                    className="text-[12px] font-semibold normal-case text-accent-deep hover:underline"
                  >
                    + Proveedor ocasional (compra suelta)
                  </button>
                )}
              </span>
            )}
          </label>

          <label className={cn(labelClass, 'sm:col-span-2')}>
            Comprobante
            <select
              value={docType}
              onChange={(e) => setDocType(e.target.value as PurchaseDocType)}
              className={cn(inputClass, 'bg-panel')}
            >
              {PURCHASE_DOC_TYPES.map((type) => (
                <option key={type} value={type}>{PURCHASE_DOC_TYPE_LABELS[type]}</option>
              ))}
            </select>
          </label>

          <label className={labelClass}>
            Letra
            <select
              value={letter}
              onChange={(e) => cambiarLetra(e.target.value as PurchaseLetter)}
              className={cn(inputClass, 'bg-panel font-mono')}
            >
              {PURCHASE_LETTERS.map((l) => (
                <option key={l} value={l}>{l === 'X' ? 'X (sin IVA)' : l}</option>
              ))}
            </select>
          </label>

          <label className={cn(labelClass, 'sm:col-span-2')}>
            Punto de venta *
            <input
              type="number" min="0" max="99999"
              value={salesPoint}
              onChange={(e) => setSalesPoint(e.target.value)}
              placeholder="3"
              className={cn(inputClass, 'font-mono', salesPoint.trim() === '' && 'field-required')}
            />
          </label>

          <label className={cn(labelClass, 'sm:col-span-2')}>
            Número *
            <input
              type="number" min="1"
              value={number}
              onChange={(e) => setNumber(e.target.value)}
              placeholder="12345"
              className={cn(inputClass, 'font-mono', Number(number) <= 0 && 'field-required')}
            />
          </label>

          <div className={cn(labelClass, 'sm:col-span-2 flex flex-col justify-end')}>
            <span className="text-text-faint">Quedará como</span>
            <span className="mt-1 border border-line bg-panel-alt px-3 py-2 font-mono text-sm normal-case text-text">
              {letter} {String(Number(salesPoint) || 0).padStart(4, '0')}-
              {String(Number(number) || 0).padStart(8, '0')}
            </span>
          </div>

          <label className={cn(labelClass, 'sm:col-span-2')}>
            Fecha del comprobante *
            <input
              type="date" value={issueDate}
              onChange={(e) => setIssueDate(e.target.value)}
              className={cn(inputClass, !issueDate && 'field-required')}
            />
          </label>

          <label className={cn(labelClass, 'sm:col-span-2')}>
            Fecha de recepción
            <input
              type="date" value={receivedDate}
              onChange={(e) => setReceivedDate(e.target.value)}
              className={inputClass}
            />
          </label>

          {!esNC && (
            <label className={cn(labelClass, 'sm:col-span-2')}>
              Condición de compra
              <select
                value={condicion}
                onChange={(e) => setCondicion(e.target.value as 'CONTADO' | 'CUENTA_CORRIENTE')}
                className={inputClass}
              >
                <option value="CONTADO">Contado</option>
                <option value="CUENTA_CORRIENTE">Cuenta corriente</option>
              </select>
              <span className="mt-1 block text-[12px] font-normal normal-case text-text-soft">
                {esContado
                  ? 'Al guardar se registra el pago con el medio elegido.'
                  : 'Queda en la cuenta del proveedor para pagar desde Pagos.'}
              </span>
            </label>
          )}
          {esContado && (
            <label className={cn(labelClass, 'sm:col-span-2')}>
              Pagado con
              <select
                value={medioDePagoId}
                onChange={(e) => setMedioDePagoId(e.target.value)}
                className={cn(inputClass, !medioDePagoId && 'field-required')}
              >
                <option value="">Elegí un medio…</option>
                {mediosDePago.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
              {mediosDePago.length === 0 && (
                <span className="mt-1 block text-[12px] font-normal normal-case text-danger">
                  No hay medios de pago activos. Cargá uno desde Medios de pago.
                </span>
              )}
            </label>
          )}

          <label className={cn(labelClass, 'sm:col-span-2')}>
            Vencimiento *
            <input
              type="date" value={dueDate}
              disabled={esContado}
              onChange={(e) => {
                setDueDate(e.target.value);
                setDueDateTouched(true);
              }}
              className={cn(inputClass, !dueDate && 'field-required')}
            />
            <span className="mt-1 block text-[12px] font-normal normal-case text-text-soft">
              {esContado
                ? 'Contado: vence el mismo día.'
                : dueDateTouched
                ? 'Cargado a mano.'
                : supplier
                  ? `Propuesto por el plazo del proveedor (${supplier.paymentTermsDays} días).`
                  : 'Se propone al elegir el proveedor.'}
            </span>
          </label>
        </div>

        {esNC && (
          <ReferenciaNotaDeCredito
            supplierId={supplierId}
            kind={kind}
            invoiceId={creditsInvoiceId}
            onInvoiceChange={(factura) => {
              setCreditsInvoiceId(factura?.id ?? '');
              setFacturaAcreditada(factura);
              // Con notas de crédito previas ya no puede ser total, ni si es
              // una factura de artículos acreditada desde conceptos.
              if (factura && (factura.acreditado > 0 || factura.kind !== kind)) setModoNC('PARCIAL');
            }}
            modo={modoNC}
            onModoChange={setModoNC}
            onCopiarRenglones={copiarRenglonesDeLaFactura}
            totalNota={totals.total}
          />
        )}

        {/* El tilde de stock solo aparece donde hay una decisión real que
            tomar: en la factura no la hay, la mercadería entró. */}
        {isArticles && docType !== 'FACTURA' && (
          <label className="mt-4 flex cursor-pointer items-start gap-2 border border-line bg-panel-alt p-3 text-sm">
            <input
              type="checkbox"
              checked={movesStock}
              onChange={(e) => setMovesStock(e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-accent-deep"
            />
            <span>
              <span className="font-semibold text-text">
                {docType === 'NOTA_CREDITO' ? 'Devuelve mercadería' : 'Ingresa mercadería'}
              </span>
              <span className="mt-0.5 block text-xs text-text-soft">
                {docType === 'NOTA_CREDITO'
                  ? 'Marcado, el stock se descuenta. Sin marcar, la nota de crédito es solo un ajuste de precio y no toca el inventario.'
                  : 'Marcado, el stock se suma. Una nota de débito suele ser un cargo posterior sin mercadería, por eso arranca sin marcar.'}
              </span>
            </span>
          </label>
        )}
      </Panel>

      {esNCTotal && facturaAcreditada && (
        <Panel className="mb-6 p-5">
          <SectionHeader title="Nota de crédito total" />
          <p className="text-sm text-text">
            Se registra una copia exacta de la factura {facturaAcreditada.letter} {facturaAcreditada.fullNumber}:
            los mismos renglones, IVA y percepciones, por{' '}
            <b>$ {formatMoney(facturaAcreditada.totalAmount)}</b>. La factura queda cancelada
            {facturaAcreditada.settledAmount > 0 &&
              '; lo que ya se le había pagado queda como saldo a favor para la próxima orden de pago'}
            .
          </p>
        </Panel>
      )}

      {!esNCTotal && (<>
      {/* ── CUERPO ─────────────────────────────────────────────────── */}
      <Panel className="mb-6 p-5">
        <SectionHeader
          title={isArticles ? 'Artículos' : 'Conceptos'}
          actions={
            isArticles ? (
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="ghost" onClick={abrirAltaDeArticulo} className="px-3">
                  <PackagePlus size={16} /> Nuevo artículo
                </Button>
                <Button type="button" onClick={() => setShowPicker(true)} className="px-3">
                  <Package size={16} /> Agregar artículo
                </Button>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="ghost" onClick={() => setAltaConcepto(true)} className="px-3">
                  <Plus size={16} /> Concepto nuevo
                </Button>
                <Button type="button" variant="ghost" onClick={addConceptLine} className="px-3">
                  <Plus size={16} /> Agregar renglón
                </Button>
              </div>
            )
          }
        />

        <div className="overflow-x-auto overflow-y-hidden rounded-md border border-line">
          <table className="table-stack w-full text-left text-[15px]">
            <thead className="h-9 bg-panel-head text-[13px] font-semibold uppercase tracking-[0.06em] text-text-soft">
              <tr>
                <th className="px-2 py-1 w-44">{isArticles ? 'Código' : 'Concepto'}</th>
                <th className="px-2 py-1">{isArticles ? 'Descripción' : 'Detalle'}</th>
                <th className="px-2 py-1 w-20 text-right">Cant.</th>
                <th className="px-2 py-1 w-28 text-right">P. unitario</th>
                <th className="px-2 py-1 w-20 text-right">Bonif. %</th>
                <th className="px-2 py-1 w-32">IVA</th>
                <th className="px-2 py-1 w-28 text-right">Neto</th>
                <th className="px-2 py-1 w-10"></th>
              </tr>
            </thead>
            <tbody>
              {lines.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-3 py-6 text-center text-text-soft">
                    {isArticles
                      ? 'Sin artículos. Agregalos desde el catálogo con el botón de arriba.'
                      : 'Sin renglones cargados.'}
                  </td>
                </tr>
              )}

              {lines.map((line, idx) => (
                <PurchaseItemRow
                  key={idx}
                  line={line}
                  idx={idx}
                  isArticles={isArticles}
                  concepts={concepts}
                  vatRates={vatRates}
                  onPatch={(patch) => patchLine(idx, patch)}
                  onRemove={() => setLines((current) => current.filter((_, i) => i !== idx))}
                />
              ))}
            </tbody>
          </table>
        </div>

        {(missingVat || missingDescription) && (
          <p className="mt-3 flex items-center gap-1.5 text-xs text-danger">
            <AlertTriangle size={14} />
            {missingDescription ? 'Hay renglones sin detalle.' : 'Hay renglones sin alícuota de IVA.'}
          </p>
        )}

        {priceAlerts.length > 0 && (
          <div className="mt-3 rounded-md border border-state-wait/40 bg-state-wait/10 px-3 py-2 text-xs text-text">
            <p className="flex items-center gap-1.5 font-semibold text-state-wait">
              <AlertTriangle size={14} /> Precio distinto al habitual
            </p>
            <ul className="mt-1 space-y-0.5 pl-5 text-text-soft" style={{ listStyleType: 'disc' }}>
              {priceAlerts.map((msg, i) => <li key={i}>{msg}</li>)}
            </ul>
          </div>
        )}

        {stockMoves && lines.length > 0 && (
          <p className="mt-3 flex items-start gap-1.5 text-xs text-text-soft">
            <Boxes size={14} className="mt-0.5 shrink-0 text-accent-deep" />
            Al guardar, el stock de estos artículos va a{' '}
            {docType === 'NOTA_CREDITO' ? 'descontarse' : 'reponerse'}
            {docType === 'FACTURA' &&
              ', y el precio de compra del proveedor se va a actualizar con el neto de cada renglón'}
            .
          </p>
        )}
      </Panel>

      {/* ── PIE ────────────────────────────────────────────────────── */}
      <div className="mb-6 grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Panel className="p-5">
          <SectionHeader title="Impuestos del pie" />

          {footRates.length === 0 ? (
            <p className="text-xs text-text-soft">
              No hay percepciones cargadas todavía.{' '}
              <Link to="/alicuotas" className="text-accent-deep underline">Cargalas en Alícuotas</Link>{' '}
              copiándolas de una factura que ya hayas recibido.
            </p>
          ) : (
            <>
              <select
                value=""
                onChange={(e) => addFootTax(e.target.value)}
                className={cn(inputClass, 'mt-0 bg-panel')}
              >
                <option value="">Agregar percepción o impuesto…</option>
                {footRates
                  .filter((rate) => !footTaxes.some((tax) => tax.taxRateId === rate.id))
                  .map((rate) => (
                    <option key={rate.id} value={rate.id}>
                      {rate.name} ({rate.rate}% s/ {rate.base === 'TOTAL' ? 'total' : 'neto'})
                    </option>
                  ))}
              </select>

              <ul className="mt-3 space-y-2">
                {footTaxes.length === 0 && (
                  <li className="text-xs text-text-soft">Sin impuestos agregados.</li>
                )}
                {footTaxes.map((tax, idx) => (
                  <PurchaseTaxRow
                    key={tax.taxRateId}
                    tax={tax}
                    rate={footRates.find((r) => r.id === tax.taxRateId)}
                    suggested={(() => {
                      const rate = footRates.find((r) => r.id === tax.taxRateId);
                      return rate ? suggestedTaxAmount(rate, totals) : 0;
                    })()}
                    onAmountChange={(amount) =>
                      setFootTaxes((current) => current.map((t, i) => (i === idx ? { ...t, amount } : t)))
                    }
                    onRemove={() => setFootTaxes((current) => current.filter((_, i) => i !== idx))}
                  />
                ))}
              </ul>

              <p className="mt-3 text-[12px] text-text-soft">
                El importe arranca calculado y se puede corregir para que cierre
                exacto con el papel. Las retenciones no van acá: se aplican al pagar.
              </p>
            </>
          )}
        </Panel>

        <Panel className="p-5">
          <SectionHeader title="Totales" />
          <PurchaseTotalsSummary
            totals={totals}
            generalDiscount={generalDiscount}
            onGeneralDiscountChange={setGeneralDiscount}
            declaredTotal={declaredTotal}
            onDeclaredTotalChange={setDeclaredTotal}
          />
        </Panel>
      </div>
      </>)}

      <Panel className="mb-10 p-5">
        <SectionHeader title="Observaciones" />
        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={2}
          placeholder="Notas internas sobre este comprobante. Opcional."
          className="w-full resize-y rounded-md border border-line bg-panel px-3 py-2 text-sm focus:border-accent-deep focus:outline-none"
        />

        <div className="mt-4 flex justify-end border-t border-line pt-4">
          <Button onClick={handleSave} disabled={!canSave}>
            <Save size={16} /> {saving ? 'Guardando…' : 'Guardar comprobante'}
          </Button>
        </div>
      </Panel>

      {altaDeArticulo && defaultMarkup !== null && (
        <ArticleModal
          article={null}
          suppliers={suppliers}
          catalogo={articles}
          defaultMarkup={defaultMarkup}
          onClose={() => setAltaDeArticulo(false)}
          onSaved={(creado) => {
            setArticles((current) => [...current, creado]);
            addArticle(creado);
            setAltaDeArticulo(false);
          }}
        />
      )}
      {showPicker && (
        <PurchaseArticlePicker
          articles={articles}
          onPick={addArticle}
          onClose={() => setShowPicker(false)}
        />
      )}
      {altaProveedor && (
        <SupplierModal
          supplier={null}
          inicial={
            altaProveedor === 'ocasional'
              ? { occasional: true, purchaseCondition: 'CONTADO', paymentTermsDays: 0 }
              : undefined
          }
          onClose={() => setAltaProveedor(null)}
          onSaved={(created) => {
            setSuppliers((current) => [...current, created]);
            setSupplierId(created.id);
            setAltaProveedor(null);
          }}
        />
      )}
      {altaConcepto && (
        <ConceptoNuevoModal onClose={() => setAltaConcepto(false)} onSaved={conceptoCreado} />
      )}
    </div>
  );
}
