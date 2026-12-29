import { supabase } from '@/src/lib/supabase';

/**
 * Cargo dentro del sistema. No es exactamente el nivel de acceso (eso es
 * `role`): administrativo y dueño acceden igual (ambos son role='admin'),
 * solo cambia la etiqueta. Contador es la excepción — tiene su propio role
 * ('contador'), de solo lectura sobre informes impositivos.
 */
export type Cargo = 'operario' | 'administrativo' | 'dueño' | 'contador';

export const CARGO_LABELS: Record<Cargo, string> = {
  operario: 'Operario',
  administrativo: 'Administrativo',
  dueño: 'Dueño',
  contador: 'Contador',
};

export const CARGOS: Cargo[] = ['operario', 'administrativo', 'dueño', 'contador'];

/** Lugar de trabajo del operario. Solo tiene sentido para cargo='operario'. */
export type Workplace = 'Laboratorio 1' | 'Laboratorio 2' | 'Playa';

export const WORKPLACES: Workplace[] = ['Laboratorio 1', 'Laboratorio 2', 'Playa'];

export interface Employee {
  id: string;
  name: string;
  role: string | null;
  phone: string | null;
  active: boolean;
  profileId: string | null;
  email: string | null;
  /** Cargo del acceso al sistema. null si todavía no tiene acceso creado. */
  cargo: Cargo | null;
  workplace: Workplace | null;
  /** Costo por hora, para el margen bruto por OT. null = no aporta costo de mano de obra. */
  hourlyCost: number | null;
  /** Mecánico de las OT: cobra comisión. Puede no tener usuario. */
  esMecanico: boolean;
}

/**
 * La ficha de empleado del usuario logueado, si tiene.
 *
 * Sirve para sugerirlo como quien toma la orden: la recibe el que la está
 * cargando casi siempre, y tener que elegirse a uno mismo en un desplegable
 * es un paso que no aporta nada. Queda sugerido, no impuesto: es un valor en
 * un formulario que se puede cambiar antes de guardar.
 *
 * NO filtra por cargo, a diferencia de fetchOperarios. La recepción y el alta
 * de órdenes son pantallas de admin, así que quien carga es casi siempre un
 * dueño: filtrando por "operario" la sugerencia no se activaría nunca, que es
 * exactamente el error que tenía la primera versión de esto.
 *
 * Devuelve null si el usuario no tiene ficha de empleado —un contador que solo
 * consulta, por ejemplo— o si está inactiva.
 */
export async function fetchEmpleadoDelUsuario(userId: string | undefined): Promise<Employee | null> {
  if (!userId) return null;
  const { data, error } = await supabase
    .from('employees')
    .select(SELECT)
    .eq('profile_id', userId)
    .eq('active', true)
    .maybeSingle();
  if (error) throw error;
  return data ? mapEmployee(data) : null;
}

/**
 * Agrega al propio usuario a la lista de asignables si no está.
 *
 * La lista ofrece solo operarios, y un dueño que además trabaja no figura ahí.
 * Sin esto, sugerirlo dejaría el desplegable mostrando un valor que no existe
 * entre sus opciones: el navegador lo muestra vacío y el campo miente.
 */
export function conElUsuarioIncluido(
  empleados: Employee[],
  propio: Employee | null
): Employee[] {
  if (!propio || empleados.some((e) => e.id === propio.id)) return empleados;
  return [propio, ...empleados];
}

export interface EmployeeInput {
  name: string;
  role: string;
  phone: string;
  active: boolean;
  hourlyCost: number | null;
}

/** Lo que se pide al dar de alta un usuario: el registro y el acceso, en un solo paso. */
export interface NewUserInput extends EmployeeInput {
  cargo: Cargo;
  /** Solo aplica si cargo === 'operario'. */
  workplace?: Workplace | null;
}

// La política de fila de profiles deja ver todos los perfiles a un admin
// (además del propio): ver profiles-position.sql, "admin read all profiles".
function mapEmployee(row: any): Employee {
  return {
    id: row.id,
    name: row.name,
    role: row.role,
    phone: row.phone,
    active: row.active,
    profileId: row.profile_id,
    email: row.profile?.email ?? null,
    cargo: (row.profile?.position as Cargo) ?? null,
    workplace: (row.workplace as Workplace) ?? null,
    hourlyCost: row.hourly_cost !== null && row.hourly_cost !== undefined ? Number(row.hourly_cost) : null,
    esMecanico: !!row.es_mecanico,
  };
}

const SELECT = 'id, name, role, phone, active, profile_id, workplace, hourly_cost, es_mecanico, profile:profiles(email, position)';

export async function fetchEmployees(onlyActive = false): Promise<Employee[]> {
  let query = supabase.from('employees').select(SELECT).order('name');
  if (onlyActive) query = query.eq('active', true);

  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []).map(mapEmployee);
}

/** Solo los operarios activos: es lo que puede asignarse a una orden de trabajo. */
export async function fetchOperarios(): Promise<Employee[]> {
  const { data, error } = await supabase
    .from('employees')
    .select('id, name, role, phone, active, profile_id, workplace, hourly_cost, es_mecanico, profile:profiles!inner(email, position)')
    .eq('active', true)
    .eq('profile.position', 'operario')
    .order('name');
  if (error) throw error;
  return (data ?? []).map(mapEmployee);
}

// ---------------------------------------------------------------------------
// Mecánicos
// ---------------------------------------------------------------------------
// No son empleados: no entran al sistema, cobran comisión por las OT que
// hacen. Viven en employees marcados es_mecanico (ver
// 20261104_mecanicos_sin_usuario.sql) y se cargan desde Cuentas de mecánicos.

export interface MecanicoInput {
  name: string;
  phone: string;
  notes: string;
  active: boolean;
}

/** Los mecánicos, para elegir en la OT (solo activos) o para la pantalla de cuentas (todos). */
export async function fetchMecanicos(onlyActive = false): Promise<Employee[]> {
  let query = supabase.from('employees').select(SELECT).eq('es_mecanico', true).order('name');
  if (onlyActive) query = query.eq('active', true);
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []).map(mapEmployee);
}

export async function guardarMecanico(id: string | null, input: MecanicoInput): Promise<void> {
  const row = {
    name: input.name.trim(),
    phone: input.phone.trim() || null,
    // role es el texto libre del puesto: acá, lo que haga falta anotar.
    role: input.notes.trim() || 'Mecánico',
    active: input.active,
    es_mecanico: true,
  };
  const { error } = id
    ? await supabase.from('employees').update(row).eq('id', id)
    : await supabase.from('employees').insert(row);
  if (error) throw error;
}

export async function updateEmployee(id: string, input: EmployeeInput): Promise<Employee> {
  const { data, error } = await supabase
    .from('employees')
    .update({
      name: input.name,
      role: input.role,
      phone: input.phone,
      active: input.active,
      hourly_cost: input.hourlyCost,
    })
    .eq('id', id)
    .select(SELECT)
    .single();
  if (error) throw error;
  return mapEmployee(data);
}

export async function deleteEmployee(id: string): Promise<void> {
  const { error } = await supabase.from('employees').delete().eq('id', id);
  if (error) throw error;
}

/**
 * La contraseña con la que nace todo usuario, para mostrarla en pantalla. La que
 * vale es la de la Edge Function gestionar-empleado: tienen que ser iguales.
 */
export const PASSWORD_INICIAL = '123456';

/**
 * Alta en un solo paso: crea el usuario y le da acceso al sistema en el
 * mismo llamado. Usuario y contraseña inicial los arma el servidor (ver
 * gestionar-empleado) — acá solo se manda lo que el admin eligió.
 */
export async function crearUsuario(input: NewUserInput): Promise<{ usuario: string }> {
  const { data, error } = await supabase.functions.invoke('gestionar-empleado', {
    body: { accion: 'crearUsuario', ...input },
  });
  if (error) throw new Error(await describeFunctionError(error));
  return data as { usuario: string };
}

/**
 * Da de alta el acceso al sistema de un usuario que ya existe pero todavía
 * no lo tiene (caso raro: la creación normal ya incluye el acceso). Queda
 * como camino de recuperación desde la pantalla de edición.
 */
export async function darAcceso(
  employeeId: string,
  cargo: Cargo,
  options?: { workplace?: Workplace | null }
): Promise<{ usuario: string }> {
  const { data, error } = await supabase.functions.invoke('gestionar-empleado', {
    body: { accion: 'crear', employeeId, cargo, ...options },
  });
  if (error) throw new Error(await describeFunctionError(error));
  return data as { usuario: string };
}

/**
 * Los módulos habilitados de cada usuario, por perfil: null es todo el
 * sistema. Va aparte del listado de empleados para que, si la migración de
 * permisos todavía no corrió, el resto de la app no se entere.
 */
export async function fetchModulosDeUsuarios(): Promise<Map<string, string[] | null>> {
  const { data, error } = await supabase.from('profiles').select('id, modulos');
  if (error) return new Map();
  return new Map(((data ?? []) as { id: string; modulos: string[] | null }[]).map((r) => [r.id, r.modulos]));
}

/** Qué módulos ve un usuario (null: todo el sistema). Solo lo puede hacer quien tiene acceso total. */
export async function definirModulos(employeeId: string, modulos: string[] | null): Promise<void> {
  const { error } = await supabase.rpc('definir_modulos', { p_employee_id: employeeId, p_modulos: modulos });
  if (error) {
    if (/definir_modulos|schema cache/i.test(error.message)) {
      throw new Error('Falta correr la migración 20261113_permisos_por_modulo.sql en Supabase.');
    }
    throw error;
  }
}

/** Cambia la contraseña de un usuario que ya tiene acceso creado. */
export async function cambiarClave(employeeId: string, password: string): Promise<void> {
  const { error } = await supabase.functions.invoke('gestionar-empleado', {
    body: { accion: 'clave', employeeId, password },
  });
  if (error) throw new Error(await describeFunctionError(error));
}

/**
 * Cambia el cargo (y con eso el rol) de un usuario que ya tiene acceso, y
 * de paso su lugar de trabajo si el cargo nuevo es operario. La propia
 * función rechaza dejar el sistema sin ningún admin.
 */
export async function cambiarCargo(employeeId: string, cargo: Cargo, workplace?: Workplace | null): Promise<void> {
  const { error } = await supabase.functions.invoke('gestionar-empleado', {
    body: { accion: 'cargo', employeeId, cargo, workplace },
  });
  if (error) throw new Error(await describeFunctionError(error));
}

/**
 * La función siempre responde JSON con `{ error: '<mensaje accionable>' }`
 * cuando falla, pero el cliente de Supabase no lo expone en `error.message`
 * (que queda en un genérico "Edge Function returned a non-2xx status code").
 * El cuerpo real viaja en `error.context`, la respuesta HTTP cruda.
 */
async function describeFunctionError(error: unknown): Promise<string> {
  const context = (error as { context?: Response }).context;
  if (context && typeof context.json === 'function') {
    try {
      const body = await context.json();
      if (body?.error) return String(body.error);
    } catch {
      // El cuerpo no era JSON: se sigue con el mensaje genérico de abajo.
    }
  }
  return error instanceof Error ? error.message : 'No se pudo completar la operación.';
}

/** Traduce errores de base a mensajes accionables para el usuario. */
export function describeEmployeeError(message: string): string {
  if (
    message.includes('work_orders_employee_id_fkey') ||
    message.includes('foreign key') ||
    message.includes('viola la llave')
  ) {
    return 'No se puede eliminar: el empleado tiene órdenes asignadas. Es el registro ' +
      'de quién hizo cada trabajo. Marcalo como inactivo en lugar de borrarlo.';
  }
  return message;
}
