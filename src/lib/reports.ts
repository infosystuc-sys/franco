import * as XLSX from 'xlsx';
import { supabase } from '@/src/lib/supabase';
import { formatDate, formatMoney, todayLocal } from '@/src/lib/utils';

/**
 * Catálogo de informes.
 *
 * Cada informe es una DEFINICIÓN, no una pantalla: una sola ruta las renderiza
 * a todas. Agregar un informe nuevo es agregar una definición.
 *
 * Las columnas declaran su formato una sola vez, y de ahí salen tres cosas a
 * la vez: la alineación en pantalla, el formato numérico del Excel y si la
 * columna entra en la fila de totales. Mantener ese criterio en dos lugares
 * es la forma más segura de que se despeguen.
 */

export type ColumnFormat = 'text' | 'date' | 'number' | 'money' | 'integer';

export interface ReportColumn {
  key: string;
  label: string;
  format?: ColumnFormat;
  /** Si suma en la fila de totales. Solo tiene sentido en números. */
  total?: boolean;
  /** Ancho en caracteres para el Excel. */
  width?: number;
}

export type ReportArea = 'COMERCIAL' | 'CUENTAS_CORRIENTES' | 'IMPOSITIVO' | 'STOCK_TESORERIA' | 'OPERACIONES';

export const AREA_LABELS: Record<ReportArea, string> = {
  COMERCIAL: 'Comerciales',
  CUENTAS_CORRIENTES: 'Cuentas corrientes',
  IMPOSITIVO: 'Impositivos',
  STOCK_TESORERIA: 'Stock y tesorería',
  OPERACIONES: 'Operaciones de taller',
};

export const AREAS = Object.keys(AREA_LABELS) as ReportArea[];

export interface ReportParams {
  from: string;
  to: string;
}

export interface ReportDefinition {
  id: string;
  area: ReportArea;
  name: string;
  description: string;
  /** Si el informe se acota por período. Los de saldos son a hoy. */
  usesPeriod: boolean;
  columns: ReportColumn[];
  /**
   * Columna por la que se agrupa. Cada grupo muestra una fila de subtotal
   * (con las columnas que suman) y su detalle se despliega a pedido: así en
   * la primera pantalla se ve un renglón por grupo —por cliente, en la
   * composición de saldos— en vez de todos los comprobantes.
   */
  agruparPor?: string;
  /**
   * Con un solo cliente en pantalla, el informe se le puede mandar por mail o
   * WhatsApp. `idKey` es la columna (no visible) con el id del cliente y
   * `totalKey` la del importe que se le informa en el mensaje.
   */
  enviarPorCliente?: { idKey: string; totalKey: string };
  /**
   * El informe lleva una columna "tipo" ("FACTURA A", "NOTA DE CREDITO B") y
   * se puede acotar a ciertas letras y a facturas o notas de crédito.
   */
  filtraPorTipo?: boolean;
  /**
   * Filtros sobre lo consultado: por la fecha de cada comprobante (la columna
   * `fecha`) y por cliente o proveedor (la columna `parte`, con su nombre).
   */
  filtraPorFechaYParte?: { fecha: string; parte: string; etiquetaParte: string };
  /**
   * Se acota a uno o varios valores de ciertas columnas (el medio de pago y el
   * concepto, en el libro de caja).
   */
  filtraPorColumnas?: { columna: string; etiqueta: string }[];
  /**
   * Resume las filas ya filtradas (por mes, por proveedor...). Así el filtro
   * por tipo de comprobante se aplica comprobante por comprobante y el
   * resumen sale de lo que quedó.
   */
  resumir?: (filas: Record<string, unknown>[]) => Record<string, unknown>[];
  /** Cómo se llaman las fechas del período, si no son "Desde" y "Hasta" (y en el membrete, "Período"). */
  etiquetasPeriodo?: { desde: string; hasta: string; periodo: string };
  /** El período con el que arranca la pantalla, si no es el mes en curso hasta hoy. */
  periodoInicial?: () => ReportParams;
  /** Los grupos arrancan desplegados: el informe se lee comprobante por comprobante. */
  detalleAbierto?: boolean;
  run: (params: ReportParams) => Promise<Record<string, unknown>[]>;
}

// ===========================================================================
// Acceso a las funciones de la base
// ===========================================================================

async function callReport(
  fn: string,
  args: Record<string, unknown> = {}
): Promise<Record<string, unknown>[]> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw error;
  return (data ?? []) as Record<string, unknown>[];
}

const periodArgs = (p: ReportParams) => ({ p_from: p.from, p_to: p.to });

const TIPO_CORTO: Record<string, string> = { FACTURA: 'FC', NOTA_DEBITO: 'ND', NOTA_CREDITO: 'NC' };

/**
 * Pagos a realizar: los comprobantes de compra con saldo que vencen en el
 * período, ordenados por proveedor y vencimiento. Se arma acá y no en una
 * función de la base: es una consulta directa a purchase_invoices, que el
 * RLS ya limita al admin.
 */
async function fetchPagosARealizar(p: ReportParams): Promise<Record<string, unknown>[]> {
  // Lo que vence en el período, y los créditos sin imputar (notas de crédito
  // y pagos a cuenta), que se descuentan vengan cuando vengan: son plata que
  // ya no hay que poner.
  const [deudas, notas, ordenes, usado] = await Promise.all([
    supabase
      .from('purchase_invoices')
      .select('supplier_name, doc_type, letter, full_number, issue_date, due_date, total_amount, settled_amount')
      .eq('status', 'REGISTRADA')
      .neq('doc_type', 'NOTA_CREDITO')
      .gte('due_date', p.from)
      .lte('due_date', p.to),
    supabase
      .from('purchase_invoices')
      .select('supplier_name, doc_type, letter, full_number, issue_date, due_date, total_amount, settled_amount')
      .eq('status', 'REGISTRADA')
      .eq('doc_type', 'NOTA_CREDITO'),
    supabase
      .from('payment_orders')
      .select('supplier_name, on_account_amount')
      .eq('status', 'REGISTRADA')
      .gt('on_account_amount', 0),
    supabase
      .from('payment_order_values')
      .select('amount, orden:payment_orders!inner(supplier_name, status)')
      .eq('kind', 'SALDO_A_FAVOR')
      .eq('orden.status', 'REGISTRADA'),
  ]);
  if (deudas.error) throw deudas.error;
  if (notas.error) throw notas.error;
  if (ordenes.error) throw ordenes.error;
  if (usado.error) throw usado.error;

  const hoy = todayLocal();
  const dias = (desde: string, hasta: string) =>
    Math.round((Date.parse(hasta) - Date.parse(desde)) / 86_400_000);
  const redondear = (n: number) => Math.round(n * 100) / 100;

  const filas: Record<string, unknown>[] = [...((deudas.data ?? []) as any[]), ...((notas.data ?? []) as any[])]
    .map((r) => {
      const total = Number(r.total_amount);
      const pagado = Number(r.settled_amount);
      const signo = r.doc_type === 'NOTA_CREDITO' ? -1 : 1;
      return {
        supplier_name: r.supplier_name,
        comprobante: `${TIPO_CORTO[r.doc_type] ?? r.doc_type} ${r.letter} ${r.full_number}`,
        total_amount: signo * total,
        issue_date: r.issue_date,
        due_date: r.due_date,
        dias_vencido: signo > 0 ? Math.max(0, dias(r.due_date, hoy)) : 0,
        settled_amount: signo * pagado,
        a_pagar: redondear(signo * (total - pagado)),
      };
    })
    .filter((r) => Math.abs(r.a_pagar) > 0.004);

  // Pago a cuenta: lo que quedó a cuenta en las órdenes menos lo ya usado
  // como saldo a favor (igual que supplier_credit en la base).
  const aCuenta = new Map<string, number>();
  for (const o of (ordenes.data ?? []) as any[]) {
    aCuenta.set(o.supplier_name, (aCuenta.get(o.supplier_name) ?? 0) + Number(o.on_account_amount));
  }
  for (const v of (usado.data ?? []) as any[]) {
    const proveedor = v.orden?.supplier_name;
    aCuenta.set(proveedor, (aCuenta.get(proveedor) ?? 0) - Number(v.amount));
  }
  for (const [proveedor, importe] of aCuenta) {
    const credito = redondear(importe);
    if (credito <= 0.004) continue;
    filas.push({
      supplier_name: proveedor,
      comprobante: 'Pago a cuenta',
      total_amount: -credito,
      issue_date: null,
      due_date: null,
      dias_vencido: 0,
      settled_amount: 0,
      a_pagar: -credito,
    });
  }

  return filas.sort(
    (a, b) =>
      String(a.supplier_name).localeCompare(String(b.supplier_name)) ||
      String(a.due_date ?? '').localeCompare(String(b.due_date ?? '')) ||
      String(a.issue_date ?? '').localeCompare(String(b.issue_date ?? ''))
  );
}

// ===========================================================================
// Resúmenes armados acá, sobre el detalle comprobante por comprobante
// ===========================================================================

/** "A 0001-00000012" → "FACTURA A"; "NC B 0001-..." → "NOTA DE CREDITO B". */
function tipoDeVenta(comprobante: unknown): string {
  const c = String(comprobante ?? '').trim();
  if (c.startsWith('NC ')) return `NOTA DE CREDITO ${c.charAt(3)}`;
  return `FACTURA ${c.charAt(0)}`;
}

async function ventasConTipo(p: ReportParams): Promise<Record<string, unknown>[]> {
  const filas = await callReport('report_sales_by_period', periodArgs(p));
  return filas.map((f) => ({ ...f, tipo: tipoDeVenta(f.comprobante) }));
}

/**
 * Los libros IVA llevan solo comprobantes A y B: los X (y cualquier otra
 * letra) no van a los libros. La letra es la última palabra de "tipo"
 * ("FACTURA A", "NOTA DE CREDITO B").
 */
function soloLetrasFiscales(filas: any[]): any[] {
  return filas.filter((f) => /\s[AB]$/.test(String(f.tipo ?? '').trim()));
}

/** Compras del período, comprobante por comprobante (del Libro IVA Compras). */
async function comprasDelPeriodo(p: ReportParams): Promise<Record<string, unknown>[]> {
  const filas = await callReport('report_vat_purchases', periodArgs(p));
  return filas.map((f) => ({
    ...f,
    neto: Number(f.neto_gravado ?? 0) + Number(f.neto_exento ?? 0) + Number(f.neto_no_gravado ?? 0),
  }));
}

/**
 * Suma columnas agrupando por una clave. `orden` decide cómo salen: por la
 * clave (meses) o por un importe, de mayor a menor (rankings).
 */
function resumirPor(
  filas: Record<string, unknown>[],
  clave: (f: Record<string, unknown>) => string,
  base: (f: Record<string, unknown>) => Record<string, unknown>,
  sumas: string[],
  orden: { porClave: true } | { porImporte: string }
): Record<string, unknown>[] {
  const grupos = new Map<string, Record<string, unknown>>();
  for (const f of filas) {
    const k = clave(f);
    let g = grupos.get(k);
    if (!g) {
      g = { ...base(f), comprobantes: 0, _clave: k };
      for (const s of sumas) g[s] = 0;
      grupos.set(k, g);
    }
    g.comprobantes = Number(g.comprobantes) + 1;
    for (const s of sumas) g[s] = Number(g[s]) + Number(f[s] ?? 0);
  }
  const lista = [...grupos.values()];
  if ('porClave' in orden) lista.sort((a, b) => String(a._clave).localeCompare(String(b._clave)));
  else lista.sort((a, b) => Number(b[orden.porImporte]) - Number(a[orden.porImporte]));
  return lista;
}

/** "2026-08-14" → clave "2026-08" (ordena bien entre años) y período "08/2026". */
function porMes(fecha: string, sumas: string[]) {
  return (filas: Record<string, unknown>[]) =>
    resumirPor(
      filas,
      (f) => String(f[fecha] ?? '').slice(0, 7),
      (f) => {
        const [anio, mes] = String(f[fecha] ?? '').slice(0, 7).split('-');
        return { periodo: `${mes}/${anio}` };
      },
      sumas,
      { porClave: true }
    );
}

/**
 * Los renglones de las compras del período, con el signo de la nota de
 * crédito ya aplicado. De a mil: es el tope de cada consulta.
 */
async function renglonesDeCompra(p: ReportParams, kind: 'ARTICULOS' | 'CONCEPTOS'): Promise<Record<string, unknown>[]> {
  const filas: Record<string, unknown>[] = [];
  for (let desde = 0; ; desde += 1000) {
    const { data, error } = await supabase
      .from('purchase_invoice_items')
      .select(
        `code, description, quantity, net_amount, purchase_invoice_id,
         concept:expense_concepts(name),
         compra:purchase_invoices!inner(doc_type, letter, status, issue_date, kind, supplier_name)`
      )
      .eq('compra.status', 'REGISTRADA')
      .eq('compra.kind', kind)
      .gte('compra.issue_date', p.from)
      .lte('compra.issue_date', p.to)
      .order('id')
      .range(desde, desde + 999);
    if (error) throw error;
    for (const r of (data ?? []) as any[]) {
      const signo = r.compra.doc_type === 'NOTA_CREDITO' ? -1 : 1;
      filas.push({
        code: r.code || '—',
        description: r.description,
        concepto: r.concept?.name ?? 'Sin concepto',
        supplier_name: r.compra.supplier_name,
        issue_date: r.compra.issue_date,
        tipo: `${r.compra.doc_type === 'FACTURA' ? 'FACTURA' : r.compra.doc_type === 'NOTA_CREDITO' ? 'NOTA DE CREDITO' : 'NOTA DE DEBITO'} ${r.compra.letter}`,
        quantity: Number(r.quantity) * signo,
        net_amount: Number(r.net_amount) * signo,
        comprobante_id: r.purchase_invoice_id,
      });
    }
    if (!data || data.length < 1000) break;
  }
  return filas;
}

/** Agrupa renglones contando comprobantes distintos, no renglones. */
function resumirRenglones(clave: (f: Record<string, unknown>) => string, base: (f: Record<string, unknown>) => Record<string, unknown>) {
  return (filas: Record<string, unknown>[]) => {
    const grupos = new Map<string, Record<string, unknown> & { _ids: Set<unknown> }>();
    for (const f of filas) {
      const k = clave(f);
      let g = grupos.get(k);
      if (!g) {
        g = { ...base(f), quantity: 0, net_amount: 0, comprobantes: 0, _ids: new Set() };
        grupos.set(k, g);
      }
      g.quantity = Number(g.quantity) + Number(f.quantity ?? 0);
      g.net_amount = Number(g.net_amount) + Number(f.net_amount ?? 0);
      g._ids.add(f.comprobante_id);
      g.comprobantes = g._ids.size;
    }
    return [...grupos.values()]
      .map(({ _ids, ...resto }) => resto)
      .sort((a, b) => Number(b.net_amount) - Number(a.net_amount));
  };
}

/** Lo que salió de caja en el período (del libro de caja), por concepto. */
async function egresosDelPeriodo(p: ReportParams): Promise<Record<string, unknown>[]> {
  const filas = await callReport('report_cash_book', periodArgs(p));
  return filas
    .filter((f) => Number(f.egreso ?? 0) !== 0)
    .map((f) => ({ ...f, concepto: f.concepto || 'Sin concepto' }));
}

// ===========================================================================
// El catálogo
// ===========================================================================

export const REPORTS: ReportDefinition[] = [
  {
    id: 'ventas-periodo',
    area: 'COMERCIAL',
    name: 'Ventas por período',
    description: 'Todas las facturas emitidas en el período, comprobante por comprobante. Se puede acotar por letra y tipo de comprobante.',
    usesPeriod: true,
    filtraPorTipo: true,
    columns: [
      { key: 'issue_date', label: 'Fecha', format: 'date', width: 12 },
      { key: 'comprobante', label: 'Comprobante', width: 22 },
      { key: 'customer_name', label: 'Cliente', width: 30 },
      { key: 'customer_tax_id', label: 'CUIT', width: 14 },
      { key: 'net_amount', label: 'Neto', format: 'money', total: true, width: 14 },
      { key: 'vat_amount', label: 'IVA', format: 'money', total: true, width: 14 },
      { key: 'total_amount', label: 'Total', format: 'money', total: true, width: 14 },
      { key: 'paid_amount', label: 'Cobrado', format: 'money', total: true, width: 14 },
      { key: 'balance', label: 'Saldo', format: 'money', total: true, width: 14 },
    ],
    run: ventasConTipo,
  },
  {
    id: 'ranking-clientes',
    area: 'COMERCIAL',
    name: 'Ranking de clientes',
    description: 'Cuánto facturó cada cliente en el período, de mayor a menor.',
    usesPeriod: true,
    columns: [
      { key: 'customer_name', label: 'Cliente', width: 34 },
      { key: 'customer_tax_id', label: 'CUIT', width: 14 },
      { key: 'comprobantes', label: 'Comprob.', format: 'integer', total: true, width: 10 },
      { key: 'net_amount', label: 'Neto', format: 'money', total: true, width: 16 },
      { key: 'total_amount', label: 'Total', format: 'money', total: true, width: 16 },
      { key: 'balance', label: 'Saldo impago', format: 'money', total: true, width: 16 },
    ],
    run: (p) => callReport('report_customer_ranking', periodArgs(p)),
  },
  {
    id: 'articulos-vendidos',
    area: 'COMERCIAL',
    name: 'Artículos y servicios más vendidos',
    description:
      'Sale de los renglones facturados, no de las órdenes: lo que importa es lo que se facturó.',
    usesPeriod: true,
    columns: [
      { key: 'code', label: 'Código', width: 14 },
      { key: 'description', label: 'Descripción', width: 40 },
      { key: 'quantity', label: 'Cantidad', format: 'number', total: true, width: 12 },
      { key: 'net_amount', label: 'Neto vendido', format: 'money', total: true, width: 16 },
      { key: 'comprobantes', label: 'Comprob.', format: 'integer', total: true, width: 10 },
    ],
    run: (p) => callReport('report_top_articles', periodArgs(p)),
  },
  {
    id: 'ventas-mensual',
    area: 'COMERCIAL',
    name: 'Comparativo mensual',
    description: 'Facturación mes a mes dentro del período elegido. Se puede acotar por letra y tipo de comprobante.',
    usesPeriod: true,
    filtraPorTipo: true,
    resumir: porMes('issue_date', ['net_amount', 'vat_amount', 'total_amount']),
    columns: [
      { key: 'periodo', label: 'Período', width: 12 },
      { key: 'comprobantes', label: 'Comprob.', format: 'integer', total: true, width: 10 },
      { key: 'net_amount', label: 'Neto', format: 'money', total: true, width: 16 },
      { key: 'vat_amount', label: 'IVA', format: 'money', total: true, width: 16 },
      { key: 'total_amount', label: 'Total', format: 'money', total: true, width: 16 },
    ],
    run: ventasConTipo,
  },

  // ── Compras: los mismos que ventas, del lado de los proveedores ──
  {
    id: 'compras-periodo',
    area: 'COMERCIAL',
    name: 'Compras por período',
    description: 'Todos los comprobantes de compra del período, uno por uno. Las notas de crédito restan. Se puede acotar por letra y tipo de comprobante.',
    usesPeriod: true,
    filtraPorTipo: true,
    columns: [
      { key: 'issue_date', label: 'Fecha', format: 'date', width: 12 },
      { key: 'tipo', label: 'Tipo', width: 18 },
      { key: 'comprobante', label: 'Comprobante', width: 18 },
      { key: 'razon_social', label: 'Proveedor', width: 30 },
      { key: 'cuit', label: 'CUIT', width: 14 },
      { key: 'neto', label: 'Neto', format: 'money', total: true, width: 14 },
      { key: 'iva', label: 'IVA', format: 'money', total: true, width: 14 },
      { key: 'percepciones', label: 'Percepciones', format: 'money', total: true, width: 14 },
      { key: 'total', label: 'Total', format: 'money', total: true, width: 14 },
    ],
    run: comprasDelPeriodo,
  },
  {
    id: 'ranking-proveedores',
    area: 'COMERCIAL',
    name: 'Ranking de proveedores',
    description: 'Cuánto se le compró a cada proveedor en el período, de mayor a menor.',
    usesPeriod: true,
    filtraPorTipo: true,
    resumir: (filas) =>
      resumirPor(
        filas,
        (f) => String(f.razon_social ?? '—'),
        (f) => ({ razon_social: f.razon_social, cuit: f.cuit }),
        ['neto', 'iva', 'total'],
        { porImporte: 'total' }
      ),
    columns: [
      { key: 'razon_social', label: 'Proveedor', width: 34 },
      { key: 'cuit', label: 'CUIT', width: 14 },
      { key: 'comprobantes', label: 'Comprob.', format: 'integer', total: true, width: 10 },
      { key: 'neto', label: 'Neto', format: 'money', total: true, width: 16 },
      { key: 'iva', label: 'IVA', format: 'money', total: true, width: 16 },
      { key: 'total', label: 'Total', format: 'money', total: true, width: 16 },
    ],
    run: comprasDelPeriodo,
  },
  {
    id: 'articulos-comprados',
    area: 'COMERCIAL',
    name: 'Artículos más comprados',
    description: 'Sale de los renglones de las compras de artículos del período. Las notas de crédito restan.',
    usesPeriod: true,
    filtraPorTipo: true,
    resumir: resumirRenglones(
      (f) => `${f.code}|${f.description}`,
      (f) => ({ code: f.code, description: f.description })
    ),
    columns: [
      { key: 'code', label: 'Código', width: 14 },
      { key: 'description', label: 'Descripción', width: 40 },
      { key: 'quantity', label: 'Cantidad', format: 'number', total: true, width: 12 },
      { key: 'net_amount', label: 'Neto comprado', format: 'money', total: true, width: 16 },
      { key: 'comprobantes', label: 'Comprob.', format: 'integer', total: true, width: 10 },
    ],
    run: (p) => renglonesDeCompra(p, 'ARTICULOS'),
  },
  {
    id: 'compras-por-concepto',
    area: 'COMERCIAL',
    name: 'Gastos por concepto (compras)',
    description: 'Las facturas de conceptos del período (luz, fletes, honorarios...), sumadas por concepto.',
    usesPeriod: true,
    filtraPorTipo: true,
    resumir: resumirRenglones(
      (f) => String(f.concepto),
      (f) => ({ concepto: f.concepto })
    ),
    columns: [
      { key: 'concepto', label: 'Concepto', width: 34 },
      { key: 'comprobantes', label: 'Comprob.', format: 'integer', total: true, width: 10 },
      { key: 'net_amount', label: 'Neto', format: 'money', total: true, width: 16 },
    ],
    run: (p) => renglonesDeCompra(p, 'CONCEPTOS'),
  },
  {
    id: 'compras-mensual',
    area: 'COMERCIAL',
    name: 'Comparativo mensual de compras',
    description: 'Compras mes a mes dentro del período elegido. Se puede acotar por letra y tipo de comprobante.',
    usesPeriod: true,
    filtraPorTipo: true,
    resumir: porMes('issue_date', ['neto', 'iva', 'total']),
    columns: [
      { key: 'periodo', label: 'Período', width: 12 },
      { key: 'comprobantes', label: 'Comprob.', format: 'integer', total: true, width: 10 },
      { key: 'neto', label: 'Neto', format: 'money', total: true, width: 16 },
      { key: 'iva', label: 'IVA', format: 'money', total: true, width: 16 },
      { key: 'total', label: 'Total', format: 'money', total: true, width: 16 },
    ],
    run: comprasDelPeriodo,
  },

  {
    id: 'saldos-clientes',
    area: 'CUENTAS_CORRIENTES',
    name: 'Composición de saldos — clientes',
    description:
      'El saldo de cada cliente y qué lo forma: facturas impagas, y en negativo lo que tiene a cuenta. Tocá un cliente para ver el detalle.',
    usesPeriod: false,
    // Solo suma el saldo: el total y lo cobrado mezclan facturas con recibos y
    // notas de crédito a cuenta, y esa suma no significa nada.
    columns: [
      { key: 'customer_name', label: 'Cliente', width: 30 },
      { key: 'comprobante', label: 'Comprobante', width: 28 },
      { key: 'issue_date', label: 'Emisión', format: 'date', width: 12 },
      { key: 'due_date', label: 'Vencimiento', format: 'date', width: 12 },
      { key: 'dias_vencido', label: 'Días', format: 'integer', width: 8 },
      { key: 'total_amount', label: 'Total', format: 'money', width: 14 },
      { key: 'paid_amount', label: 'Cobrado', format: 'money', width: 14 },
      { key: 'balance', label: 'Saldo', format: 'money', total: true, width: 14 },
    ],
    agruparPor: 'customer_name',
    enviarPorCliente: { idKey: 'customer_id', totalKey: 'balance' },
    filtraPorFechaYParte: { fecha: 'issue_date', parte: 'customer_name', etiquetaParte: 'Cliente' },
    run: () => callReport('report_customer_balances'),
  },
  {
    id: 'antiguedad-clientes',
    area: 'CUENTAS_CORRIENTES',
    name: 'Antigüedad de saldos — clientes',
    description: 'La deuda de cada cliente repartida por tramos de mora. A quién hay que reclamar.',
    usesPeriod: false,
    columns: [
      { key: 'customer_name', label: 'Cliente', width: 34 },
      { key: 'a_vencer', label: 'A vencer', format: 'money', total: true, width: 15 },
      { key: 'd1_30', label: '1 a 30', format: 'money', total: true, width: 15 },
      { key: 'd31_60', label: '31 a 60', format: 'money', total: true, width: 15 },
      { key: 'd61_90', label: '61 a 90', format: 'money', total: true, width: 15 },
      { key: 'd90_mas', label: 'Más de 90', format: 'money', total: true, width: 15 },
      { key: 'total', label: 'Total', format: 'money', total: true, width: 16 },
    ],
    run: () => callReport('report_customer_aging'),
  },
  {
    id: 'saldos-proveedores',
    area: 'CUENTAS_CORRIENTES',
    name: 'Composición de saldos — proveedores',
    description:
      'Qué comprobantes forman el saldo con cada proveedor. Las notas de crédito figuran en negativo.',
    usesPeriod: false,
    columns: [
      { key: 'supplier_name', label: 'Proveedor', width: 30 },
      { key: 'comprobante', label: 'Comprobante', width: 24 },
      { key: 'issue_date', label: 'Emisión', format: 'date', width: 12 },
      { key: 'due_date', label: 'Vencimiento', format: 'date', width: 12 },
      { key: 'dias_vencido', label: 'Días', format: 'integer', width: 8 },
      { key: 'total_amount', label: 'Total', format: 'money', width: 14 },
      { key: 'settled_amount', label: 'Pagado', format: 'money', width: 14 },
      { key: 'balance', label: 'Saldo', format: 'money', total: true, width: 14 },
    ],
    filtraPorFechaYParte: { fecha: 'issue_date', parte: 'supplier_name', etiquetaParte: 'Proveedor' },
    run: () => callReport('report_supplier_balances'),
  },
  {
    id: 'pagos-a-realizar',
    area: 'CUENTAS_CORRIENTES',
    name: 'Pagos a realizar',
    description:
      'Lo que hay que pagarle a cada proveedor, por fecha de vencimiento: facturas y notas de débito con saldo pendiente, menos las notas de crédito y los pagos a cuenta sin imputar.',
    usesPeriod: true,
    etiquetasPeriodo: { desde: 'Vencimiento desde', hasta: 'Vencimiento hasta', periodo: 'Vencimientos' },
    // Desde tres meses atrás (lo vencido sin pagar) hasta fin del mes que viene.
    periodoInicial: () => {
      const hoy = new Date();
      const desde = new Date(hoy.getFullYear(), hoy.getMonth() - 3, 1);
      const hasta = new Date(hoy.getFullYear(), hoy.getMonth() + 2, 0);
      const iso = (d: Date) =>
        `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      return { from: iso(desde), to: iso(hasta) };
    },
    agruparPor: 'supplier_name',
    detalleAbierto: true,
    columns: [
      { key: 'supplier_name', label: 'Proveedor', width: 30 },
      { key: 'comprobante', label: 'Comprobante', width: 24 },
      { key: 'total_amount', label: 'Importe total', format: 'money', width: 15 },
      { key: 'issue_date', label: 'Fecha', format: 'date', width: 12 },
      { key: 'due_date', label: 'Vencimiento', format: 'date', width: 12 },
      { key: 'dias_vencido', label: 'Días vencido', format: 'integer', width: 10 },
      { key: 'settled_amount', label: 'Pagado', format: 'money', width: 15 },
      { key: 'a_pagar', label: 'A pagar', format: 'money', total: true, width: 15 },
    ],
    filtraPorFechaYParte: { fecha: 'issue_date', parte: 'supplier_name', etiquetaParte: 'Proveedor' },
    run: fetchPagosARealizar,
  },
  {
    id: 'antiguedad-proveedores',
    area: 'CUENTAS_CORRIENTES',
    name: 'Antigüedad de saldos — proveedores',
    description:
      'Lo que se le debe a cada proveedor por tramos. Las notas de crédito van enteras a "a vencer", en negativo.',
    usesPeriod: false,
    columns: [
      { key: 'supplier_name', label: 'Proveedor', width: 34 },
      { key: 'a_vencer', label: 'A vencer', format: 'money', total: true, width: 15 },
      { key: 'd1_30', label: '1 a 30', format: 'money', total: true, width: 15 },
      { key: 'd31_60', label: '31 a 60', format: 'money', total: true, width: 15 },
      { key: 'd61_90', label: '61 a 90', format: 'money', total: true, width: 15 },
      { key: 'd90_mas', label: 'Más de 90', format: 'money', total: true, width: 15 },
      { key: 'total', label: 'Total', format: 'money', total: true, width: 16 },
    ],
    run: () => callReport('report_supplier_aging'),
  },

  // ── Impositivos ──────────────────────────────────────────────────
  {
    id: 'libro-iva-ventas',
    area: 'IMPOSITIVO',
    name: 'Libro IVA Ventas',
    description: 'Comprobantes A y B emitidos en el período, con neto e IVA discriminados por comprobante.',
    usesPeriod: true,
    columns: [
      { key: 'issue_date', label: 'Fecha', format: 'date', width: 12 },
      { key: 'tipo', label: 'Tipo', width: 14 },
      { key: 'comprobante', label: 'Comprobante', width: 20 },
      { key: 'razon_social', label: 'Razón social', width: 30 },
      { key: 'cuit', label: 'CUIT', width: 14 },
      { key: 'condicion_iva', label: 'Cond. IVA', width: 20 },
      { key: 'neto', label: 'Neto', format: 'money', total: true, width: 14 },
      { key: 'iva', label: 'IVA', format: 'money', total: true, width: 14 },
      { key: 'total', label: 'Total', format: 'money', total: true, width: 14 },
    ],
    run: async (p) => soloLetrasFiscales(await callReport('report_vat_sales', periodArgs(p))),
  },
  {
    id: 'libro-iva-compras',
    area: 'IMPOSITIVO',
    name: 'Libro IVA Compras',
    description:
      'Comprobantes A y B recibidos en el período. Las notas de crédito figuran con todos sus importes en negativo.',
    usesPeriod: true,
    columns: [
      { key: 'issue_date', label: 'Fecha', format: 'date', width: 12 },
      { key: 'tipo', label: 'Tipo', width: 18 },
      { key: 'comprobante', label: 'Comprobante', width: 20 },
      { key: 'razon_social', label: 'Razón social', width: 30 },
      { key: 'cuit', label: 'CUIT', width: 14 },
      { key: 'condicion_iva', label: 'Cond. IVA', width: 20 },
      { key: 'neto_gravado', label: 'Neto gravado', format: 'money', total: true, width: 14 },
      { key: 'iva', label: 'IVA', format: 'money', total: true, width: 14 },
      { key: 'neto_exento', label: 'Neto exento', format: 'money', total: true, width: 14 },
      { key: 'neto_no_gravado', label: 'No gravado', format: 'money', total: true, width: 14 },
      { key: 'percepciones', label: 'Percepciones', format: 'money', total: true, width: 14 },
      { key: 'total', label: 'Total', format: 'money', total: true, width: 14 },
    ],
    run: async (p) => soloLetrasFiscales(await callReport('report_vat_purchases', periodArgs(p))),
  },
  {
    id: 'retenciones-sufridas',
    area: 'IMPOSITIVO',
    name: 'Retenciones sufridas',
    description: 'Lo que los clientes retuvieron al pagarnos. Crédito fiscal a favor del taller.',
    usesPeriod: true,
    columns: [
      { key: 'receipt_date', label: 'Fecha', format: 'date', width: 12 },
      { key: 'recibo', label: 'Recibo', width: 16 },
      { key: 'cliente', label: 'Cliente', width: 28 },
      { key: 'impuesto', label: 'Impuesto', width: 22 },
      { key: 'jurisdiccion', label: 'Jurisdicción', width: 16 },
      { key: 'certificado', label: 'Certificado', width: 16 },
      { key: 'importe', label: 'Importe', format: 'money', total: true, width: 14 },
    ],
    run: (p) => callReport('report_retentions_suffered', periodArgs(p)),
  },
  {
    id: 'retenciones-practicadas',
    area: 'IMPOSITIVO',
    name: 'Retenciones practicadas',
    description: 'Lo que el taller retuvo a proveedores al pagarles. Deuda con ARCA a depositar.',
    usesPeriod: true,
    columns: [
      { key: 'payment_date', label: 'Fecha', format: 'date', width: 12 },
      { key: 'orden', label: 'Orden de pago', width: 16 },
      { key: 'proveedor', label: 'Proveedor', width: 28 },
      { key: 'cuit', label: 'CUIT', width: 14 },
      { key: 'impuesto', label: 'Impuesto', width: 22 },
      { key: 'jurisdiccion', label: 'Jurisdicción', width: 16 },
      { key: 'certificado', label: 'Certificado', width: 16 },
      { key: 'importe', label: 'Importe', format: 'money', total: true, width: 14 },
    ],
    run: (p) => callReport('report_retentions_applied', periodArgs(p)),
  },

  // ── Stock y tesorería ────────────────────────────────────────────
  {
    id: 'stock-valorizado',
    area: 'STOCK_TESORERIA',
    name: 'Stock valorizado',
    description: 'El inventario a precio de compra: es lo que costó, no lo que se vendería.',
    usesPeriod: false,
    columns: [
      { key: 'code', label: 'Código', width: 14 },
      { key: 'description', label: 'Descripción', width: 36 },
      { key: 'stock', label: 'Stock', format: 'number', total: true, width: 10 },
      { key: 'precio_compra', label: 'P. compra', format: 'money', width: 14 },
      { key: 'valorizado', label: 'Valorizado', format: 'money', total: true, width: 16 },
      { key: 'precio_venta', label: 'P. venta', format: 'money', width: 14 },
      { key: 'proveedor', label: 'Prov. preferido', width: 22 },
    ],
    run: () => callReport('report_stock_valued'),
  },
  {
    id: 'stock-sin-movimiento',
    area: 'STOCK_TESORERIA',
    name: 'Artículos sin movimiento',
    description: 'Tienen stock pero no se facturaron en el período: capital inmovilizado.',
    usesPeriod: true,
    columns: [
      { key: 'code', label: 'Código', width: 14 },
      { key: 'description', label: 'Descripción', width: 34 },
      { key: 'stock', label: 'Stock', format: 'number', total: true, width: 10 },
      { key: 'precio_compra', label: 'P. compra', format: 'money', width: 14 },
      { key: 'valorizado', label: 'Valorizado', format: 'money', total: true, width: 16 },
      { key: 'ultima_venta', label: 'Última venta', format: 'date', width: 14 },
    ],
    run: (p) => callReport('report_idle_stock', periodArgs(p)),
  },
  {
    id: 'precios-desactualizados',
    area: 'STOCK_TESORERIA',
    name: 'Precios desactualizados',
    description: 'Artículos ordenados por cuánto hace que no cambia su precio, de más viejo a más nuevo.',
    usesPeriod: false,
    columns: [
      { key: 'code', label: 'Código', width: 14 },
      { key: 'description', label: 'Descripción', width: 34 },
      { key: 'proveedor', label: 'Prov. preferido', width: 22 },
      { key: 'precio_compra', label: 'P. compra', format: 'money', width: 14 },
      { key: 'precio_venta', label: 'P. venta', format: 'money', width: 14 },
      { key: 'actualizado', label: 'Últ. cambio', format: 'date', width: 14 },
      { key: 'dias_sin_cambiar', label: 'Días', format: 'integer', width: 8 },
    ],
    run: () => callReport('report_stale_prices'),
  },
  {
    id: 'libro-caja',
    area: 'STOCK_TESORERIA',
    name: 'Libro de caja',
    description: 'Movimientos de tesorería del período, una fila por partida. Se puede acotar por medio de pago y por concepto.',
    usesPeriod: true,
    filtraPorColumnas: [
      { columna: 'medio', etiqueta: 'Medio de pago' },
      { columna: 'concepto', etiqueta: 'Concepto' },
    ],
    columns: [
      { key: 'movement_date', label: 'Fecha', format: 'date', width: 12 },
      { key: 'comprobante', label: 'Comprobante', width: 14 },
      { key: 'tipo', label: 'Tipo', width: 14 },
      { key: 'detalle', label: 'Detalle', width: 30 },
      { key: 'concepto', label: 'Concepto', width: 18 },
      { key: 'beneficiario', label: 'Beneficiario', width: 20 },
      { key: 'medio', label: 'Medio', width: 18 },
      { key: 'ingreso', label: 'Ingreso', format: 'money', total: true, width: 14 },
      { key: 'egreso', label: 'Egreso', format: 'money', total: true, width: 14 },
    ],
    run: (p) => callReport('report_cash_book', periodArgs(p)),
  },
  {
    id: 'egresos-por-concepto',
    area: 'STOCK_TESORERIA',
    name: 'Egresos por concepto',
    description:
      'Lo que salió de caja en el período, agrupado por concepto: retiros de los socios, gastos sin factura, etc. Se puede acotar por concepto y por medio de pago.',
    usesPeriod: true,
    agruparPor: 'concepto',
    filtraPorColumnas: [
      { columna: 'concepto', etiqueta: 'Concepto' },
      { columna: 'medio', etiqueta: 'Medio de pago' },
    ],
    columns: [
      { key: 'concepto', label: 'Concepto', width: 22 },
      { key: 'movement_date', label: 'Fecha', format: 'date', width: 12 },
      { key: 'comprobante', label: 'Comprobante', width: 14 },
      { key: 'detalle', label: 'Detalle', width: 30 },
      { key: 'beneficiario', label: 'Beneficiario', width: 20 },
      { key: 'medio', label: 'Medio', width: 18 },
      { key: 'egreso', label: 'Egreso', format: 'money', total: true, width: 14 },
    ],
    run: egresosDelPeriodo,
  },
  {
    id: 'arqueo',
    area: 'STOCK_TESORERIA',
    name: 'Arqueo por medio de pago',
    description: 'Saldo actual de cada caja, cuenta y de la cartera de cheques.',
    usesPeriod: false,
    columns: [
      { key: 'medio', label: 'Medio de pago', width: 26 },
      { key: 'tipo', label: 'Tipo', width: 16 },
      { key: 'saldo_inicial', label: 'Saldo inicial', format: 'money', total: true, width: 16 },
      { key: 'movimientos', label: 'Movimientos', format: 'money', total: true, width: 16 },
      { key: 'saldo', label: 'Saldo', format: 'money', total: true, width: 16 },
    ],
    run: () => callReport('report_cash_count'),
  },
  {
    id: 'cheques-cartera',
    area: 'STOCK_TESORERIA',
    name: 'Cheques en cartera',
    description: 'Valores en mano por fecha de cobro. Los depositados siguen contando: el riesgo sigue siendo del taller hasta que el banco acredita.',
    usesPeriod: false,
    columns: [
      { key: 'due_date', label: 'Vence', format: 'date', width: 12 },
      { key: 'dias', label: 'Días', format: 'integer', width: 8 },
      { key: 'numero', label: 'Número', width: 14 },
      { key: 'banco', label: 'Banco', width: 22 },
      { key: 'librador', label: 'Librador', width: 24 },
      { key: 'estado', label: 'Estado', width: 14 },
      { key: 'depositado_en', label: 'Depositado en', width: 20 },
      { key: 'importe', label: 'Importe', format: 'money', total: true, width: 14 },
    ],
    run: () => callReport('report_checks_portfolio'),
  },

  // ── Operaciones de taller ────────────────────────────────────────
  {
    id: 'tiempos-por-etapa',
    area: 'OPERACIONES',
    name: 'Tiempos por etapa',
    description:
      'Cuánto duró cada tramo de OT por estado, sector y empleado, para detectar cuellos de botella y horas muertas.',
    usesPeriod: true,
    columns: [
      { key: 'status_label', label: 'Estado', width: 18 },
      { key: 'sector', label: 'Sector', width: 18 },
      { key: 'employee_name', label: 'Empleado', width: 22 },
      { key: 'assignments', label: 'Tramos', format: 'integer', total: true, width: 10 },
      { key: 'avg_hours', label: 'Horas prom.', format: 'number', width: 12 },
      { key: 'total_hours', label: 'Horas totales', format: 'number', total: true, width: 14 },
    ],
    run: (p) => callReport('report_stage_times', periodArgs(p)),
  },
  {
    id: 'rentabilidad-ot',
    area: 'OPERACIONES',
    name: 'Rentabilidad por OT',
    description:
      'Margen bruto real de cada OT facturada: lo cobrado contra el costo histórico de los repuestos y el costo de las horas trabajadas.',
    usesPeriod: true,
    columns: [
      { key: 'ot_number', label: 'OT', width: 12 },
      { key: 'cliente', label: 'Cliente', width: 26 },
      { key: 'fecha_factura', label: 'Fecha', format: 'date', width: 12 },
      { key: 'ingreso', label: 'Ingreso', format: 'money', total: true, width: 14 },
      { key: 'costo_repuestos', label: 'Costo repuestos', format: 'money', total: true, width: 16 },
      { key: 'costo_mano_obra', label: 'Costo mano de obra', format: 'money', total: true, width: 16 },
      { key: 'costo_total', label: 'Costo total', format: 'money', total: true, width: 14 },
      { key: 'margen', label: 'Margen $', format: 'money', total: true, width: 14 },
      { key: 'margen_pct', label: 'Margen %', format: 'number', width: 10 },
    ],
    run: (p) => callReport('report_work_order_margin', periodArgs(p)),
  },
];

export function findReport(id: string): ReportDefinition | undefined {
  return REPORTS.find((r) => r.id === id);
}

// ===========================================================================
// Formato
// ===========================================================================

export function formatCell(value: unknown, format: ColumnFormat = 'text'): string {
  if (value === null || value === undefined || value === '') return '—';
  switch (format) {
    case 'money':
      return `$ ${formatMoney(Number(value))}`;
    case 'number':
      return Number(value).toLocaleString('es-AR', { maximumFractionDigits: 2 });
    case 'integer':
      return Number(value).toLocaleString('es-AR', { maximumFractionDigits: 0 });
    case 'date':
      return formatDate(String(value));
    default:
      return String(value);
  }
}

export function isNumeric(format: ColumnFormat = 'text'): boolean {
  return format === 'money' || format === 'number' || format === 'integer';
}

export interface GrupoDeInforme {
  clave: string;
  filas: Record<string, unknown>[];
}

/** Agrupa respetando el orden en que vienen las filas (el informe ya las ordena). */
export function agruparFilas(rows: Record<string, unknown>[], key: string): GrupoDeInforme[] {
  const grupos = new Map<string, GrupoDeInforme>();
  for (const row of rows) {
    const clave = String(row[key] ?? '—');
    const grupo = grupos.get(clave) ?? { clave, filas: [] };
    grupo.filas.push(row);
    grupos.set(clave, grupo);
  }
  return [...grupos.values()];
}

/** Totales de las columnas marcadas. Se calculan sobre lo que se ve. */
export function computeTotals(
  rows: Record<string, unknown>[],
  columns: ReportColumn[]
): Record<string, number> {
  const totals: Record<string, number> = {};
  for (const column of columns) {
    if (!column.total) continue;
    totals[column.key] = rows.reduce((sum, row) => sum + (Number(row[column.key]) || 0), 0);
  }
  return totals;
}

// ===========================================================================
// Exportación a Excel
// ===========================================================================

/** Período legible para el encabezado de la planilla. */
function periodLabel(report: ReportDefinition, params: ReportParams): string {
  if (!report.usesPeriod) return `Al ${formatDate(todayLocal())}`;
  return `${report.etiquetasPeriodo?.periodo ?? 'Período'}: ${formatDate(params.from)} al ${formatDate(params.to)}`;
}

/**
 * Escribe la planilla.
 *
 * Los importes van como NÚMEROS, no como texto: es el error más común al
 * exportar y el que arruina el archivo sin que se note hasta que alguien
 * intenta sumar una columna en Excel.
 *
 * Sin negritas ni colores: la edición comunitaria de SheetJS no escribe
 * estilos. Se compensa con filas separadoras y con la fila de totales.
 */
export function exportReportToExcel(
  report: ReportDefinition,
  rows: Record<string, unknown>[],
  params: ReportParams
): void {
  const totals = computeTotals(rows, report.columns);
  const hasTotals = report.columns.some((c) => c.total);

  const matrix: unknown[][] = [
    [report.name],
    [periodLabel(report, params)],
    [`Generado el ${formatDate(todayLocal())}`],
    [],
    report.columns.map((c) => c.label),
  ];

  const fila = (row: Record<string, unknown>) =>
    report.columns.map((column) => {
      const value = row[column.key];
      if (value === null || value === undefined) return isNumeric(column.format) ? 0 : '';
      if (isNumeric(column.format)) return Number(value);
      if (column.format === 'date') return formatDate(String(value));
      return String(value);
    });

  if (report.agruparPor) {
    // El detalle de cada grupo y, debajo, su subtotal: en la planilla va todo
    // desplegado, que es lo que se espera al abrirla.
    for (const grupo of agruparFilas(rows, report.agruparPor)) {
      for (const row of grupo.filas) matrix.push(fila(row));
      const sub = computeTotals(grupo.filas, report.columns);
      matrix.push(
        report.columns.map((column, index) =>
          column.total ? sub[column.key] : index === 0 ? `Subtotal ${grupo.clave}` : ''
        )
      );
      matrix.push([]);
    }
  } else {
    for (const row of rows) matrix.push(fila(row));
  }

  if (hasTotals && rows.length > 0) {
    matrix.push([]);
    matrix.push(
      report.columns.map((column, index) => {
        if (column.total) return totals[column.key];
        return index === 0 ? 'TOTALES' : '';
      })
    );
  }

  const sheet = XLSX.utils.aoa_to_sheet(matrix);
  sheet['!cols'] = report.columns.map((c) => ({ wch: c.width ?? 16 }));

  // El formato numérico se aplica celda por celda: SheetJS no tiene estilos de
  // columna, así que hay que recorrer el rango.
  const range = XLSX.utils.decode_range(sheet['!ref'] ?? 'A1');
  for (let r = 4; r <= range.e.r; r++) {
    report.columns.forEach((column, c) => {
      if (!isNumeric(column.format)) return;
      const cell = sheet[XLSX.utils.encode_cell({ r, c })];
      if (cell && cell.t === 'n') {
        cell.z = column.format === 'integer' ? '#,##0' : '#,##0.00';
      }
    });
  }

  const book = XLSX.utils.book_new();
  // Excel no admite más de 31 caracteres ni algunos símbolos en el nombre de
  // una hoja, y rechaza el archivo entero si se pasa.
  const sheetName = report.name.replace(/[\\/?*[\]:]/g, '').slice(0, 31);
  XLSX.utils.book_append_sheet(book, sheet, sheetName);

  const stamp = report.usesPeriod ? `${params.from}_${params.to}` : todayLocal();
  XLSX.writeFile(book, `${report.id}_${stamp}.xlsx`);
}

/** Traduce errores de base a mensajes accionables para el usuario. */
export function describeReportError(message: string): string {
  if (message.includes('schema cache') || message.includes('does not exist')) {
    return 'Falta aplicar la migración de informes en la base (supabase/reports.sql).';
  }
  return message;
}
