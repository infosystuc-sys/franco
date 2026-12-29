import React from 'react';
import { Plus, Pencil, Trash2, X, Search, UserCheck, Eye, EyeOff } from 'lucide-react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { cn, coincideBusqueda } from '@/src/lib/utils';
import { Button, Label, PageHeader, Panel, fieldClass } from '@/src/components/ui';
import { useAuth } from '@/src/lib/auth';
import { getErrorMessage } from '@/src/lib/workOrders';
import {
  cambiarCargo,
  cambiarClave,
  crearUsuario,
  darAcceso,
  definirModulos,
  deleteEmployee,
  describeEmployeeError,
  fetchEmployees,
  fetchModulosDeUsuarios,
  updateEmployee,
  CARGO_LABELS,
  CARGOS,
  PASSWORD_INICIAL,
  WORKPLACES,
  type Cargo,
  type Employee,
  type EmployeeInput,
  type NewUserInput,
  type Workplace,
} from '@/src/lib/employees';
import { catalogoDeModulos, type Modulos } from '@/src/lib/menuCategories';

const EMPTY_FORM: EmployeeInput = { name: '', role: '', phone: '', active: true, hourlyCost: null };

export function Users() {
  const { role, modulos: misModulos } = useAuth();
  const isAdmin = role === 'admin';
  // Los permisos los define solo quien entra a todo el sistema: si no, uno
  // con acceso a Usuarios podría habilitarse a sí mismo lo que no tiene.
  const defineModulos = isAdmin && !misModulos;

  const [employees, setEmployees] = React.useState<Employee[]>([]);
  const [modulosPorPerfil, setModulosPorPerfil] = React.useState<Map<string, string[] | null>>(new Map());
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [search, setSearch] = React.useState('');
  const [editing, setEditing] = React.useState<Employee | 'new' | null>(null);
  // El "+" del menu entra con ?nuevo=1 y abre el alta directo. Se limpia el
  // parametro para que recargar la pagina no vuelva a abrir el modal.
  const [searchParams, setSearchParams] = useSearchParams();
  React.useEffect(() => {
    if (searchParams.get('nuevo') !== '1') return;
    setEditing('new');
    setSearchParams((actuales) => {
      const proximos = new URLSearchParams(actuales);
      proximos.delete('nuevo');
      return proximos;
    }, { replace: true });
  }, [searchParams, setSearchParams]);


  const loadEmployees = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      // Los mecánicos sin usuario no son empleados: se ven en Cuentas de mecánicos.
      const [lista, modulos] = await Promise.all([fetchEmployees(), fetchModulosDeUsuarios()]);
      setEmployees(lista.filter((e) => !(e.esMecanico && !e.profileId)));
      setModulosPorPerfil(modulos);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    if (isAdmin) loadEmployees();
  }, [isAdmin, loadEmployees]);

  const filtered = React.useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return employees;
    return employees.filter((e) =>
      coincideBusqueda(term, [e.name, e.role, e.phone])
    );
  }, [employees, search]);

  async function handleDelete(employee: Employee) {
    const aviso = employee.profileId
      ? ' Su usuario deja de poder ingresar y no se puede reactivar desde acá. Si puede volver, desactivalo en lugar de eliminarlo.'
      : '';
    if (!window.confirm(`¿Eliminar a "${employee.name}"?${aviso}`)) return;
    setError(null);
    try {
      await deleteEmployee(employee.id);
      loadEmployees();
    } catch (err) {
      setError(describeEmployeeError(getErrorMessage(err)));
    }
  }

  // El padrón de usuarios es gestión: solo admin. El operario ni ve el ítem
  // en el menú (Sidebar.tsx), pero si escribe la URL a mano lo mandamos afuera.
  if (role && !isAdmin) return <Navigate to="/" replace />;

  return (
    <div className="w-full space-y-6">
      <PageHeader
        title="Usuarios"
        subtitle="Quién trabaja en el taller, con qué cargo y qué ve en el sistema."
        actions={
          <Button onClick={() => setEditing('new')}>
            <Plus size={16} /> Nuevo usuario
          </Button>
        }
      />

      {error && (
        <div className="bg-danger-soft border border-danger/40 text-danger text-sm px-4 py-3">{error}</div>
      )}

      <div className="relative max-w-sm">
        <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-soft" />
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Buscar por nombre, puesto, teléfono..."
          className="h-9 w-full rounded-md border border-line bg-panel pl-9 pr-3 text-sm focus:border-accent-deep focus:outline-none"
        />
      </div>

      <Panel>
        <div className="overflow-x-auto">
          <table className="table-stack w-full text-left text-[15px]">
            <thead>
              <tr className="border-b border-line bg-panel-head text-[13px] uppercase tracking-[0.06em] text-text-soft">
                <th className="p-3 font-semibold">Nombre</th>
                <th className="p-3 font-semibold w-40">Puesto</th>
                <th className="p-3 font-semibold w-36">Teléfono</th>
                <th className="p-3 font-semibold w-52">Usuario</th>
                <th className="p-3 font-semibold w-32">Cargo</th>
                <th className="p-3 font-semibold w-32">Lugar</th>
                <th className="p-3 font-semibold w-20 text-center">Estado</th>
                <th className="p-3 font-semibold w-24 text-right">Acciones</th>
              </tr>
            </thead>
            <tbody>
              {loading && (
                <tr><td colSpan={8} className="p-6 text-center text-text-soft">Cargando...</td></tr>
              )}
              {!loading && filtered.length === 0 && (
                <tr>
                  <td colSpan={8} className="p-6 text-center text-text-soft">
                    {search ? 'Ningún usuario coincide con la búsqueda.' : 'No hay usuarios cargados.'}
                  </td>
                </tr>
              )}
              {filtered.map((employee) => (
                <tr key={employee.id} className={cn(
                  "border-b border-line hover:bg-panel-alt transition-colors",
                  !employee.active && "opacity-55"
                )}>
                  <td data-primary className="p-3 font-bold text-text">{employee.name}</td>
                  <td data-label="Puesto" className="p-3 text-text-soft">
                    {employee.role || <span className="text-text-faint">—</span>}
                  </td>
                  <td data-label="Teléfono" className="p-3 font-mono text-[13px] text-text-soft">
                    {employee.phone || <span className="text-text-faint">—</span>}
                  </td>
                  <td data-label="Usuario" className="p-3">
                    {employee.profileId ? (
                      <span className="inline-flex items-center gap-1.5 text-text-soft">
                        <UserCheck size={13} className="text-state-done" />
                        {employee.email ?? 'Con acceso al sistema'}
                      </span>
                    ) : (
                      // Estado válido, no un error: recibe órdenes sin entrar al sistema.
                      <span className="text-text-faint">Sin acceso</span>
                    )}
                  </td>
                  <td data-label="Cargo" className="p-3 text-text-soft">
                    {employee.cargo ? CARGO_LABELS[employee.cargo] : <span className="text-text-faint">—</span>}
                    {employee.cargo === 'administrativo' && employee.profileId && modulosPorPerfil.get(employee.profileId) && (
                      <span className="block text-[12px] text-text-faint">
                        {modulosPorPerfil.get(employee.profileId)!.length} módulos
                      </span>
                    )}
                  </td>
                  <td data-label="Lugar" className="p-3 text-text-soft">
                    {employee.workplace ?? <span className="text-text-faint">—</span>}
                  </td>
                  <td data-label="Estado" className="p-3 text-center">
                    <span className={cn(
                      "text-[12px] font-bold uppercase tracking-wider",
                      employee.active ? "text-state-done" : "text-text-faint"
                    )}>
                      {employee.active ? 'Activo' : 'Inactivo'}
                    </span>
                  </td>
                  <td className="p-3 text-right space-x-2">
                    <button onClick={() => setEditing(employee)} title="Editar" className="text-text-soft hover:text-text p-1">
                      <Pencil size={16} />
                    </button>
                    <button onClick={() => handleDelete(employee)} title="Eliminar" className="text-text-soft hover:text-danger p-1">
                      <Trash2 size={16} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      {editing && (
        <UserModal
          employee={editing === 'new' ? null : editing}
          modulosIniciales={
            editing !== 'new' && editing.profileId ? modulosPorPerfil.get(editing.profileId) ?? null : null
          }
          defineModulos={defineModulos}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            loadEmployees();
          }}
          onAccessChanged={loadEmployees}
        />
      )}
    </div>
  );
}

/** El desplegable de cargo, con el select de lugar de trabajo cuando es operario. */
function CargoFields({
  cargo,
  onCargoChange,
  workplace,
  onWorkplaceChange,
}: {
  cargo: Cargo;
  onCargoChange: (cargo: Cargo) => void;
  workplace: Workplace | '';
  onWorkplaceChange: (value: Workplace | '') => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <Label>
        Cargo
        <select
          value={cargo}
          onChange={(e) => onCargoChange(e.target.value as Cargo)}
          className={fieldClass(false, 'font-normal normal-case bg-panel')}
        >
          {CARGOS.map((c) => (
            <option key={c} value={c}>{CARGO_LABELS[c]}</option>
          ))}
        </select>
        <span className="mt-1 block text-[12px] font-normal normal-case text-text-soft">
          {cargo === 'contador'
            ? 'Contador tiene su propio acceso: de solo lectura, exclusivo a los informes impositivos.'
            : cargo === 'administrativo'
              ? 'Administrativo: se le eligen los módulos que puede usar (o todo el sistema).'
              : cargo === 'dueño'
                ? 'Dueño: entra a todo el sistema.'
                : 'Operario: ve las órdenes de trabajo de su lugar.'}
        </span>
      </Label>

      {cargo === 'operario' ? (
        <Label>
          Lugar de trabajo
          <select
            value={workplace}
            onChange={(e) => onWorkplaceChange(e.target.value as Workplace | '')}
            className={fieldClass(false, 'font-normal normal-case bg-panel')}
          >
            <option value="">Sin asignar</option>
            {WORKPLACES.map((w) => (
              <option key={w} value={w}>{w}</option>
            ))}
          </select>
        </Label>
      ) : cargo === 'contador' ? (
        <span className="self-end pb-2.5 text-xs text-text-soft">
          Ve Informes → Impositivos (libros de IVA, retenciones) y puede exportarlos. Nada más.
        </span>
      ) : null}
    </div>
  );
}

/**
 * Qué pantallas ve un administrativo: todo el sistema, o solo los módulos
 * tildados. El dueño ve todo siempre; operario y contador tienen su propio
 * acceso fijo.
 */
function ModulosFields({
  total,
  onTotalChange,
  seleccion,
  onSeleccionChange,
}: {
  total: boolean;
  onTotalChange: (total: boolean) => void;
  seleccion: string[];
  onSeleccionChange: (seleccion: string[]) => void;
}) {
  const grupos = React.useMemo(() => catalogoDeModulos(), []);

  function alternar(path: string) {
    onSeleccionChange(seleccion.includes(path) ? seleccion.filter((x) => x !== path) : [...seleccion, path]);
  }

  function alternarGrupo(paths: string[]) {
    const todos = paths.every((x) => seleccion.includes(x));
    onSeleccionChange(todos ? seleccion.filter((x) => !paths.includes(x)) : [...new Set([...seleccion, ...paths])]);
  }

  return (
    <div className="space-y-2">
      <span className="block text-xs font-bold uppercase tracking-wider text-text-soft">Qué puede usar</span>
      <div className="flex flex-wrap gap-4 text-sm text-text">
        <label className="flex items-center gap-2">
          <input type="radio" checked={total} onChange={() => onTotalChange(true)} className="accent-accent-deep" />
          Todo el sistema
        </label>
        <label className="flex items-center gap-2">
          <input type="radio" checked={!total} onChange={() => onTotalChange(false)} className="accent-accent-deep" />
          Solo los módulos elegidos
        </label>
      </div>
      {!total && (
        <div className="max-h-72 space-y-3 overflow-y-auto border border-line p-3">
          {grupos.map(({ grupo, modulos }) => {
            const paths = modulos.map((m) => m.path);
            const todos = paths.every((x) => seleccion.includes(x));
            return (
              <div key={grupo}>
                <div className="mb-1 flex items-center justify-between">
                  <span className="text-[13px] font-semibold text-text">{grupo}</span>
                  <button
                    type="button"
                    onClick={() => alternarGrupo(paths)}
                    className="text-[12px] font-semibold text-accent-deep hover:underline"
                  >
                    {todos ? 'Ninguno' : 'Todos'}
                  </button>
                </div>
                <div className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
                  {modulos.map((m) => (
                    <label key={m.path} className="flex items-center gap-2 text-[13px] text-text-soft">
                      <input
                        type="checkbox"
                        checked={seleccion.includes(m.path)}
                        onChange={() => alternar(m.path)}
                        className="h-3.5 w-3.5 accent-accent-deep"
                      />
                      {m.label}
                    </label>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}
      <p className="text-[12px] font-normal normal-case text-text-soft">
        Lo que no tiene habilitado no le aparece en el menú, y si entra por un link le dice que no tiene acceso.
      </p>
    </div>
  );
}

function UserModal({
  employee,
  modulosIniciales,
  defineModulos,
  onClose,
  onSaved,
  onAccessChanged,
}: {
  employee: Employee | null;
  modulosIniciales: Modulos;
  defineModulos: boolean;
  onClose: () => void;
  onSaved: () => void;
  onAccessChanged: () => void;
}) {
  const [form, setForm] = React.useState<EmployeeInput>(
    employee
      ? {
          name: employee.name,
          role: employee.role ?? '',
          phone: employee.phone ?? '',
          active: employee.active,
          hourlyCost: employee.hourlyCost,
        }
      : EMPTY_FORM
  );
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  // Datos de acceso para el alta nueva (un solo paso: no hay employeeId
  // todavía, así que no se puede llamar a la Edge Function hasta enviar
  // este mismo formulario).
  const [newCargo, setNewCargo] = React.useState<Cargo>('operario');
  const [newWorkplace, setNewWorkplace] = React.useState<Workplace | ''>('');
  const [createdSummary, setCreatedSummary] = React.useState<string | null>(null);

  // El vínculo puede crearse dentro de este mismo modal (botón "Dar acceso"),
  // así que se sigue localmente: esperar a que el padre recargue la lista y
  // vuelva a pasar `employee` dejaría el estado mostrando lo viejo.
  const [hasAccess, setHasAccess] = React.useState(!!employee?.profileId);
  const [accessCargo, setAccessCargo] = React.useState<Cargo>('operario');
  const [accessWorkplace, setAccessWorkplace] = React.useState<Workplace | ''>('');
  const [grantingAccess, setGrantingAccess] = React.useState(false);
  const [accessError, setAccessError] = React.useState<string | null>(null);
  const [accessSuccess, setAccessSuccess] = React.useState<string | null>(null);

  const [showChangePassword, setShowChangePassword] = React.useState(false);
  const [newPassword, setNewPassword] = React.useState('');
  const [showNewPassword, setShowNewPassword] = React.useState(false);
  const [changingPassword, setChangingPassword] = React.useState(false);
  const [changeError, setChangeError] = React.useState<string | null>(null);
  const [changeSuccess, setChangeSuccess] = React.useState(false);

  // El cargo actual se sigue localmente por el mismo motivo que hasAccess.
  const [cargo, setCargo] = React.useState<Cargo | null>(employee?.cargo ?? null);
  const [workplace, setWorkplace] = React.useState<Workplace | null>(employee?.workplace ?? null);
  const [cargoDraft, setCargoDraft] = React.useState<Cargo>(employee?.cargo ?? 'operario');
  const [workplaceDraft, setWorkplaceDraft] = React.useState<Workplace | ''>(employee?.workplace ?? '');

  // Módulos: solo para el administrativo (el dueño ve todo).
  const [accesoTotal, setAccesoTotal] = React.useState(!modulosIniciales);
  const [seleccion, setSeleccion] = React.useState<string[]>(modulosIniciales ?? []);
  const cargoElegido = employee ? cargoDraft : newCargo;
  const muestraModulos = defineModulos && cargoElegido === 'administrativo' && (!employee || hasAccess);
  /** Lo que se guarda: null es todo el sistema. */
  const modulosElegidos: Modulos = cargoElegido === 'administrativo' && !accesoTotal ? seleccion : null;

  async function handleGrantAccess() {
    if (!employee) return;
    setGrantingAccess(true);
    setAccessError(null);
    try {
      const { usuario } = await darAcceso(employee.id, accessCargo, {
        workplace: accessCargo === 'operario' ? (accessWorkplace || null) : null,
      });
      setHasAccess(true);
      setCargo(accessCargo);
      setWorkplace(accessCargo === 'operario' ? (accessWorkplace || null) : null);
      // Los campos de cargo aparecen recién ahora: se alinean con lo que se
      // acaba de crear, para que el "Guardar" del modal no los pise.
      setCargoDraft(accessCargo);
      setWorkplaceDraft(accessCargo === 'operario' ? (accessWorkplace || '') : '');
      setAccessSuccess(`Usuario creado: ${usuario} / contraseña inicial ${PASSWORD_INICIAL}. Se la pide cambiar en el primer ingreso.`);
      onAccessChanged();
    } catch (err) {
      setAccessError(getErrorMessage(err));
    } finally {
      setGrantingAccess(false);
    }
  }

  async function handleChangePassword() {
    if (!employee) return;
    if (!newPassword) {
      setChangeError('Ingresá la contraseña nueva.');
      return;
    }
    setChangingPassword(true);
    setChangeError(null);
    try {
      await cambiarClave(employee.id, newPassword);
      setChangeSuccess(true);
      setNewPassword('');
      setShowChangePassword(false);
      onAccessChanged();
    } catch (err) {
      setChangeError(getErrorMessage(err));
    } finally {
      setChangingPassword(false);
    }
  }

  function patch(changes: Partial<EmployeeInput>) {
    setForm((prev) => ({ ...prev, ...changes }));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.name.trim()) {
      setError('El nombre es obligatorio.');
      return;
    }
    if (muestraModulos && modulosElegidos && modulosElegidos.length === 0) {
      setError('Elegí al menos un módulo, o dale acceso a todo el sistema.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      if (employee) {
        await updateEmployee(employee.id, form);
        // El cargo y el lugar de trabajo viven en la Edge Function (tocan el
        // perfil de acceso), pero se guardan con este mismo botón: tenerlos
        // en un sub-formulario aparte hacía que elegir un lugar y apretar
        // "Guardar" descartara el cambio sin avisar.
        if (hasAccess) {
          const lugarElegido = cargoDraft === 'operario' ? (workplaceDraft || null) : null;
          if (cargoDraft !== cargo || lugarElegido !== workplace) {
            await cambiarCargo(employee.id, cargoDraft, lugarElegido);
          }
          if (defineModulos && JSON.stringify(modulosElegidos) !== JSON.stringify(modulosIniciales)) {
            await definirModulos(employee.id, modulosElegidos);
          }
        }
        onSaved();
      } else {
        const input: NewUserInput = {
          ...form,
          cargo: newCargo,
          workplace: newCargo === 'operario' ? (newWorkplace || null) : null,
        };
        const { usuario } = await crearUsuario(input);
        let aviso = '';
        if (muestraModulos && modulosElegidos) {
          // El alta no devuelve el id: se lo busca por su email de acceso.
          const email = usuario.includes('@') ? usuario : `${usuario}@taller.local`;
          const creado = (await fetchEmployees()).find((x) => x.email?.toLowerCase() === email.toLowerCase());
          try {
            if (!creado) throw new Error('no se encontró el usuario recién creado');
            await definirModulos(creado.id, modulosElegidos);
          } catch (err) {
            aviso = ` OJO: no se pudieron guardar sus módulos (${getErrorMessage(err)}): por ahora entra a todo. Editalo para elegirlos.`;
          }
        }
        setCreatedSummary(`Usuario creado: ${usuario} / contraseña inicial ${PASSWORD_INICIAL}. Anotalo — se lo tenés que dar al empleado, y se la va a pedir cambiar en el primer ingreso.${aviso}`);
      }
    } catch (err) {
      setError(describeEmployeeError(getErrorMessage(err)));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 bg-black/40 z-[60] flex items-center justify-center p-4">
      <div className="bg-panel w-full max-w-lg flex flex-col max-h-[90vh]">
        <div className="flex justify-between items-center px-5 py-4 border-b border-line">
          <h2 className="text-base font-bold text-text">
            {employee ? 'Editar usuario' : 'Nuevo usuario'}
          </h2>
          <button onClick={onClose} className="text-text-soft hover:text-text">
            <X size={18} />
          </button>
        </div>

        {createdSummary ? (
          <div className="p-5 space-y-4">
            <p className="text-sm text-state-done">{createdSummary}</p>
            <div className="flex justify-end border-t border-line pt-4">
              <button
                type="button"
                onClick={onSaved}
                className="bg-accent text-accent-ink font-semibold text-[13px] uppercase tracking-wider px-4 py-2 hover:bg-accent-deep hover:text-white transition-colors"
              >
                Listo
              </button>
            </div>
          </div>
        ) : (
        <form onSubmit={handleSubmit} className="p-5 space-y-4 overflow-y-auto">
          {error && <div className="bg-danger-soft border border-danger/40 text-danger text-xs px-3 py-2">{error}</div>}

          <Label>
            Nombre
            <input
              value={form.name}
              onChange={(e) => patch({ name: e.target.value })}
              className={fieldClass(true, 'font-normal normal-case')}
              placeholder="Carlos Méndez"
            />
          </Label>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Label>
              Puesto
              <input
                value={form.role}
                onChange={(e) => patch({ role: e.target.value })}
                className={fieldClass(false, 'font-normal normal-case')}
                placeholder="Mecánico inyección"
              />
            </Label>
            <Label>
              Teléfono
              <input
                value={form.phone}
                onChange={(e) => patch({ phone: e.target.value })}
                className={fieldClass(false, 'font-normal normal-case')}
                placeholder="+54 9 11 5555-0001"
              />
            </Label>
          </div>

          <Label>
            Costo por hora
            <input
              type="number" step="0.01" min="0"
              value={form.hourlyCost ?? ''}
              onChange={(e) => patch({ hourlyCost: e.target.value === '' ? null : Number(e.target.value) })}
              className={fieldClass(false, 'font-normal normal-case')}
              placeholder="Opcional — para el margen bruto por OT"
            />
          </Label>

          <label className="flex items-center gap-2 text-sm text-text cursor-pointer">
            <input
              type="checkbox"
              checked={form.active}
              onChange={(e) => patch({ active: e.target.checked })}
              className="w-4 h-4 accent-accent-deep"
            />
            Activo (puede ingresar al sistema y recibir órdenes de trabajo)
          </label>
          {hasAccess && !form.active && (
            <p className="text-xs text-danger">
              Al guardar se le corta el ingreso, aunque tenga el sistema abierto. Para devolvérselo, volvé a marcar Activo.
            </p>
          )}

          {!employee && (
            <div className="border-t border-line pt-4 space-y-3">
              <span className="block font-semibold uppercase tracking-wider text-[13px] text-text-faint">
                Acceso al sistema
              </span>
              <CargoFields
                cargo={newCargo}
                onCargoChange={setNewCargo}
                workplace={newWorkplace}
                onWorkplaceChange={setNewWorkplace}
              />
              {muestraModulos && (
                <ModulosFields
                  total={accesoTotal}
                  onTotalChange={setAccesoTotal}
                  seleccion={seleccion}
                  onSeleccionChange={setSeleccion}
                />
              )}
              <p className="text-[12px] font-normal normal-case text-text-soft">
                El usuario y la contraseña inicial ({PASSWORD_INICIAL}) los arma el sistema. Se muestran al terminar de crear.
              </p>
            </div>
          )}

          {employee && (
            <div className="border-t border-line pt-4 space-y-3">
              <span className="block font-semibold uppercase tracking-wider text-[13px] text-text-faint">
                Acceso al sistema
              </span>

              {!hasAccess && (
                <div className="space-y-3">
                  <p className="text-xs text-text-soft">
                    Sin acceso: este usuario no tiene con qué entrar a la app.
                  </p>
                  {accessError && (
                    <div className="bg-danger-soft border border-danger/40 text-danger text-xs px-3 py-2">{accessError}</div>
                  )}
                  {accessSuccess ? (
                    <p className="text-xs text-state-done">{accessSuccess}</p>
                  ) : (
                    <>
                      <CargoFields
                        cargo={accessCargo}
                        onCargoChange={setAccessCargo}
                        workplace={accessWorkplace}
                        onWorkplaceChange={setAccessWorkplace}
                      />
                      <button
                        type="button"
                        onClick={handleGrantAccess}
                        disabled={grantingAccess}
                        className="bg-accent text-accent-ink font-semibold text-[13px] uppercase tracking-wider px-4 py-2 hover:bg-accent-deep hover:text-white transition-colors disabled:opacity-50"
                      >
                        {grantingAccess ? 'Creando...' : 'Dar acceso'}
                      </button>
                    </>
                  )}
                </div>
              )}

              {hasAccess && (
                <div className="space-y-2">
                  <p className="text-xs text-text-soft">
                    {employee.email ?? 'Tiene usuario, pero no vemos su email desde acá.'}
                  </p>

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <Label>
                      Cargo
                      <select
                        value={cargoDraft}
                        onChange={(e) => setCargoDraft(e.target.value as Cargo)}
                        className={fieldClass(false, 'font-normal normal-case bg-panel')}
                      >
                        {CARGOS.map((c) => (
                          <option key={c} value={c}>{CARGO_LABELS[c]}</option>
                        ))}
                      </select>
                    </Label>

                    {cargoDraft === 'operario' && (
                      <Label>
                        Lugar de trabajo
                        <select
                          value={workplaceDraft}
                          onChange={(e) => setWorkplaceDraft(e.target.value as Workplace | '')}
                          className={fieldClass(false, 'font-normal normal-case bg-panel')}
                        >
                          <option value="">Sin asignar</option>
                          {WORKPLACES.map((w) => (
                            <option key={w} value={w}>{w}</option>
                          ))}
                        </select>
                      </Label>
                    )}
                  </div>

                  {muestraModulos && (
                    <ModulosFields
                      total={accesoTotal}
                      onTotalChange={setAccesoTotal}
                      seleccion={seleccion}
                      onSeleccionChange={setSeleccion}
                    />
                  )}

                  {changeSuccess && <p className="text-xs text-state-done">Contraseña actualizada.</p>}
                  {!showChangePassword ? (
                    <button
                      type="button"
                      onClick={() => {
                        setShowChangePassword(true);
                        setChangeSuccess(false);
                      }}
                      className="px-4 py-2 text-[13px] font-bold uppercase tracking-wider text-text-soft hover:bg-panel-alt border border-line"
                    >
                      Cambiar contraseña
                    </button>
                  ) : (
                    <div className="space-y-2">
                      {changeError && (
                        <div className="bg-danger-soft border border-danger/40 text-danger text-xs px-3 py-2">{changeError}</div>
                      )}
                      <Label>
                        Contraseña nueva
                        <div className="relative">
                          <input
                            type={showNewPassword ? 'text' : 'password'}
                            value={newPassword}
                            onChange={(e) => setNewPassword(e.target.value)}
                            className={fieldClass(false, 'font-normal normal-case pr-9')}
                            placeholder="Mínimo 6 caracteres"
                          />
                          <button
                            type="button"
                            onClick={() => setShowNewPassword((v) => !v)}
                            title={showNewPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                            className="absolute right-2 top-1/2 -translate-y-1/2 text-text-soft hover:text-text"
                          >
                            {showNewPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                          </button>
                        </div>
                      </Label>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={handleChangePassword}
                          disabled={changingPassword}
                          className="bg-accent text-accent-ink font-semibold text-[13px] uppercase tracking-wider px-4 py-2 hover:bg-accent-deep hover:text-white transition-colors disabled:opacity-50"
                        >
                          {changingPassword ? 'Guardando...' : 'Guardar contraseña'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setShowChangePassword(false);
                            setChangeError(null);
                          }}
                          className="px-4 py-2 text-[13px] font-bold uppercase tracking-wider text-text-soft hover:bg-panel-alt"
                        >
                          Cancelar
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2 border-t border-line">
            <button type="button" onClick={onClose} className="px-4 py-2 text-[13px] font-bold uppercase tracking-wider text-text-soft hover:bg-panel-alt">
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving}
              className="bg-accent text-accent-ink font-semibold text-[13px] uppercase tracking-wider px-4 py-2 hover:bg-accent-deep hover:text-white transition-colors disabled:opacity-50"
            >
              {saving ? 'Guardando...' : employee ? 'Guardar' : 'Crear usuario'}
            </button>
          </div>
        </form>
        )}
      </div>
    </div>
  );
}
