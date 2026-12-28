-- Usuarios: desactivar o eliminar a una persona le corta el ingreso.
--
-- Hasta ahora "Activo" solo decidía si se la podía asignar a una orden, y
-- eliminarla borraba la ficha pero no el usuario: en los dos casos seguía
-- entrando con su contraseña.
--
-- El corte vive en un disparador de employees, así vale para cualquier camino
-- (pantalla de Usuarios, Cuentas de mecánicos, SQL). Hace tres cosas:
--   1. bloquea el usuario en Auth (banned_until): no puede volver a ingresar;
--   2. borra sus sesiones: no puede renovar la que tenga abierta;
--   3. marca profiles.bloqueado, que is_admin(), is_contador() y
--      definir_modulos() miran: deja de tener permisos en el momento, sin
--      esperar a que venza el token (hasta una hora).
--
-- El usuario de Auth no se borra: las facturas, recibos y pagos que cargó lo
-- referencian (created_by).
--
-- No toca a nadie al correrla. Quien ya estaba inactivo queda bloqueado
-- recién cuando se vuelve a guardar su ficha.

do $$
begin
  if not has_table_privilege('auth.users', 'UPDATE')
     or not has_table_privilege('auth.sessions', 'DELETE') then
    raise exception 'Este usuario de la base no puede modificar auth.users o auth.sessions. Corré la migración desde el SQL Editor de Supabase.';
  end if;
end;
$$;

alter table public.profiles add column if not exists bloqueado boolean not null default false;

comment on column public.profiles.bloqueado is
  'true: no puede ingresar (persona desactivada o eliminada). Lo mantiene el disparador employees_corta_ingreso.';

create or replace function public.is_admin()
returns boolean
language sql
stable security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles where id = auth.uid() and role = 'admin' and not bloqueado
  );
$$;

create or replace function public.is_contador()
returns boolean
language sql
stable security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles where id = auth.uid() and role = 'contador' and not bloqueado
  );
$$;

create or replace function public.employees_corta_ingreso()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile uuid;
  v_bloquear boolean;
  v_bloqueado boolean;
  v_role text;
begin
  if tg_op = 'DELETE' then
    v_profile := old.profile_id;
    v_bloquear := true;
  else
    v_profile := new.profile_id;
    v_bloquear := not coalesce(new.active, true);
  end if;

  if v_profile is null then
    return null;
  end if;

  select bloqueado, role into v_bloqueado, v_role from profiles where id = v_profile;
  if not found or v_bloqueado = v_bloquear then
    return null;
  end if;

  if v_bloquear then
    if v_profile = auth.uid() then
      -- Guardar otro dato de la propia ficha, ya inactiva de antes, no es desactivarse.
      if tg_op = 'UPDATE' and old.active is not distinct from new.active then
        return null;
      end if;
      raise exception 'No podés desactivar ni eliminar tu propio usuario. Pedíselo a otro administrador.';
    end if;

    if v_role = 'admin' and not exists (
      select 1 from profiles where role = 'admin' and not bloqueado and id <> v_profile
    ) then
      raise exception 'No se puede: es el único dueño o administrativo que puede ingresar.';
    end if;
  end if;

  update profiles set bloqueado = v_bloquear where id = v_profile;
  -- Una fecha lejana y no 'infinity': Auth no sabe leer 'infinity'.
  update auth.users
     set banned_until = case when v_bloquear then now() + interval '100 years' end
   where id = v_profile;
  if v_bloquear then
    delete from auth.sessions where user_id = v_profile;
  end if;

  return null;
end;
$$;

revoke all on function public.employees_corta_ingreso() from public, anon, authenticated;

drop trigger if exists employees_corta_ingreso on public.employees;
create trigger employees_corta_ingreso
after insert or update or delete on public.employees
for each row execute function public.employees_corta_ingreso();

-- Igual que en 20261113_permisos_por_modulo.sql, más el "not bloqueado".
create or replace function public.definir_modulos(p_employee_id uuid, p_modulos text[])
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile uuid;
begin
  if not exists (
    select 1 from profiles where id = auth.uid() and role = 'admin' and modulos is null and not bloqueado
  ) then
    raise exception 'Solo un usuario con acceso a todo el sistema puede definir qué módulos usa cada uno.';
  end if;

  select profile_id into v_profile from employees where id = p_employee_id;
  if v_profile is null then
    raise exception 'Ese empleado todavía no tiene usuario para entrar al sistema.';
  end if;

  if v_profile = auth.uid() then
    raise exception 'No podés cambiar tus propios permisos. Pedíselo a otro usuario con acceso total.';
  end if;

  if p_modulos is not null and cardinality(p_modulos) = 0 then
    raise exception 'Elegí al menos un módulo.';
  end if;

  update profiles set modulos = p_modulos where id = v_profile;
end;
$$;

notify pgrst, 'reload schema';

-- Quiénes quedaron de antes: inactivos que todavía entran, y usuarios cuya
-- ficha se eliminó (o que nunca tuvieron, como puede ser la cuenta del dueño).
select p.email, p.position as cargo,
       coalesce(e.name, '(sin ficha en Usuarios)') as persona,
       case when e.id is null then 'Sin ficha: revisar si corresponde que entre'
            else 'Inactivo: abrí su ficha y tocá Guardar para cortarle el ingreso' end as que_hacer
  from public.profiles p
  left join public.employees e on e.profile_id = p.id
 where not p.bloqueado and (e.id is null or not e.active)
 order by 3, 1;
