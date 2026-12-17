import {
  isLeadershipRole,
  type LeadershipOptions,
} from '../auth/leadership.types';
import type { ClientProjectsOverviewDto } from '../organization/dto/projects-overview.dto';
import {
  normalizeName,
  resolvePerson,
  type DirectoryPerson,
} from '../organization/person-resolver';
import type { CreateTeamDto } from '../teams/dto/create-team.dto';
import {
  isAdmin,
  normalizeEmail,
  planCreate,
  planDesignate,
  planMove,
  planRole,
  POOL_TEAM_CODE,
  rejectActiveStories,
} from '../user-admin/user-admin.planner';
import type {
  AssignableRole,
  Person,
  PlanContext,
  PlannedRow,
  UserAdminInput,
  UserAdminOperation,
} from '../user-admin/user-admin.types';
import type { AdminTeamDto, AdminTeamSummaryDto } from './team-admin.dto';
import type {
  TeamOperation,
  TeamPlanInputDto,
  TeamPreviewRowDto,
} from './team-plan.dto';

const provisionalId = 'equipo-provisional';
const roleCodes: Record<AssignableRole, string> = {
  Arquitecto: 'ARCHITECT',
  'Scrum Master': 'SCRUM_MASTER',
  'Ingeniero de Software': 'SOFTWARE_ENGINEER',
  'Ingeniero de QA': 'QA_ENGINEER',
};

export interface TeamPlanningContext {
  users: PlanContext;
  directory: DirectoryPerson[];
  teams: (AdminTeamSummaryDto & { deleted?: boolean })[];
  destination?: AdminTeamDto;
  projects: ClientProjectsOverviewDto[];
  clientOrder: string[];
  currentLeadership: Map<string, LeadershipOptions['currentLeadership']>;
  deactivation?: {
    sprint?: string;
    absences: string[];
    departing: { id: string; name: string }[];
    projectMemberIds?: string[];
  };
}

export interface TeamUserStep {
  operation: UserAdminOperation;
  plan: PlannedRow<UserAdminInput>;
  employeeId?: string;
  previousRole?: string | null;
  role?: string | null;
}

interface TeamRow extends TeamPreviewRowDto {
  employeeId?: string;
  steps: TeamUserStep[];
  remove?: { employeeId: string; remainingTeamIds: string[]; poolId?: string };
}

type TeamMutation =
  | {
      kind: 'create';
      input: CreateTeamDto;
      projectId?: string;
      clientId?: string;
    }
  | { kind: 'rename'; name: string }
  | {
      kind: 'status';
      status: 'active' | 'inactive';
      movedToPool?: { id: string; name: string }[];
      projectMemberIds?: string[];
      leaders?: { id: string; role: string }[];
    };

export interface TeamPlan {
  resumen: string;
  avisos: string[];
  errores: string[];
  filas: TeamRow[];
  team?: AdminTeamSummaryDto;
  mutation?: TeamMutation;
}

export function checkTeamInput(
  operation: TeamOperation,
  input: TeamPlanInputDto,
): string[] {
  const errors: string[] = [];
  if ((input.miembros?.length ?? 0) > 15)
    errors.push('Incluye como máximo 15 miembros por llamada');
  if ((input.miembros_fuera?.length ?? 0) > 15)
    errors.push(
      'Incluye como máximo 15 personas en miembros_fuera por llamada',
    );
  if (operation === 'team_create') {
    if (!input.nombre) errors.push('Indica el nombre del equipo');
    if (input.equipo_id || input.estado || input.miembros_fuera)
      errors.push('Usa editar_equipo para modificar un equipo existente');
  } else {
    if (!input.equipo_id) errors.push('Indica el equipo_id');
    if (input.proyecto)
      errors.push('El proyecto solo se indica al crear el equipo');
    if (
      input.estado &&
      (input.nombre !== undefined || input.miembros || input.miembros_fuera)
    )
      errors.push('El cambio de estado va solo, sin otros cambios');
    if (input.miembros_fuera && !input.miembros)
      errors.push(
        'Incluye miembros para decidir sobre quienes quedaron fuera de la lista',
      );
    if (!input.estado && !input.nombre && !input.miembros)
      errors.push('Indica el nombre, los miembros o el estado');
  }
  const project = input.proyecto;
  if (
    project &&
    (project.proyecto_id
      ? Boolean(project.nombre || project.cliente_id || project.cliente_nombre)
      : !project.nombre ||
        Boolean(project.cliente_id) === Boolean(project.cliente_nombre))
  ) {
    errors.push(
      'Indica proyecto_id o un nombre de proyecto con cliente_id o cliente_nombre',
    );
  }
  return errors;
}

function planProject(
  name: string,
  project: TeamPlanInputDto['proyecto'],
  ctx: TeamPlanningContext,
  plan: TeamPlan,
) {
  if (project?.proyecto_id) {
    for (const client of ctx.projects) {
      const existing = client.projects.find(
        ({ projectId }) => projectId === project.proyecto_id,
      );
      if (!existing) continue;
      plan.resumen = `Se creará el equipo ${name} con el proyecto ${existing.projectName} (cliente ${client.clientName})`;
      plan.mutation = {
        kind: 'create',
        input: { name, projectId: existing.projectId },
        projectId: existing.projectId,
        clientId: client.clientId,
      };
      return;
    }
    plan.errores.push('El proyecto no existe o no está activo ni planificado');
    return;
  }
  const projectName = project?.nombre ?? name;
  const clientName = project?.cliente_nombre ?? name;
  const client = project?.cliente_id
    ? ctx.projects.find(({ clientId }) => clientId === project.cliente_id)
    : ctx.projects
        .filter(
          (candidate) =>
            normalizeName(candidate.clientName) === normalizeName(clientName),
        )
        .sort(
          (a, b) =>
            Number(b.clientStatus === 'active') -
              Number(a.clientStatus === 'active') ||
            ctx.clientOrder.indexOf(a.clientId) -
              ctx.clientOrder.indexOf(b.clientId),
        )[0];
  plan.resumen = `Se creará el equipo ${name} con el proyecto ${projectName} (cliente ${client?.clientName ?? clientName})`;
  if (project?.cliente_id && !client) plan.errores.push('El cliente no existe');
  if (!project?.cliente_id && client) {
    if (client.clientStatus === 'inactive')
      plan.errores.push(`El cliente ${client.clientName} está inactivo`);
    else
      plan.avisos.push(
        `Se reutilizará el cliente existente ${client.clientName}`,
      );
  }
  plan.mutation = {
    kind: 'create',
    input: {
      name,
      projectName,
      ...(client ? { clientId: client.clientId } : { clientName }),
    },
    clientId: client?.clientId,
  };
}

function newRow(persona: string, correo?: string): TeamRow {
  return {
    persona,
    correo,
    cambios: [],
    avisos: [],
    preguntas: [],
    errores: [],
    steps: [],
  };
}

function recordStep(
  row: TeamRow,
  operation: UserAdminOperation,
  planned: PlannedRow<UserAdminInput>,
  state: Pick<TeamUserStep, 'employeeId' | 'previousRole' | 'role'> = {},
) {
  row.errores.push(...planned.errors);
  row.avisos.push(...planned.warnings);
  if (planned.noop) return;
  row.cambios.push(planned.summary);
  row.steps.push({ operation, plan: planned, ...state });
}

function leadershipRequested(
  row: TeamRow,
  person: Person,
  member: NonNullable<TeamPlanInputDto['miembros']>[number],
  destination: NonNullable<ReturnType<PlanContext['teams']['get']>>,
) {
  if (!member.designar_como_lider || !isLeadershipRole(person.role))
    return member.designar_como_lider;
  const leader =
    person.role === 'Arquitecto'
      ? destination.leaders.architect
      : destination.leaders.scrumMaster;
  if (
    leader &&
    (!person.id || leader.id !== person.id) &&
    member.reemplazar === false
  ) {
    row.avisos.push(
      `Se conservará a ${leader.name} como ${person.role} de ${destination.name}`,
    );
    return false;
  }
  return true;
}

function planMember(
  row: TeamRow,
  member: NonNullable<TeamPlanInputDto['miembros']>[number],
  person: Person | undefined,
  ctx: TeamPlanningContext,
  destination: NonNullable<ReturnType<PlanContext['teams']['get']>>,
) {
  const { users } = ctx;
  if (!person) {
    if (!row.correo)
      row.preguntas.push('Indica el correo para dar de alta a esta persona');
    if (!member.rol)
      row.preguntas.push('Indica el rol para dar de alta a esta persona');
    if (!member.nombre)
      row.preguntas.push('Indica el nombre para dar de alta a esta persona');
    if (row.preguntas.length) return;
    const candidate: Person = {
      id: null,
      name: row.persona,
      email: row.correo!,
      role: member.rol!,
      teamIds: [],
      activeRoleCodes: [],
      authOnly: false,
      onVacationOrCovering: false,
    };
    const designate = leadershipRequested(row, candidate, member, destination);
    const planned = planCreate(
      [
        {
          nombre: member.nombre!,
          correo: row.correo!,
          rol: member.rol!,
          equipo_id: destination.id,
          designar_como_lider: designate,
          reemplazar: member.reemplazar,
        },
      ],
      users,
    )[0];
    // El alta y la designación son pasos independientes. La segunda requiere el UUID del alta.
    const { resolvedDesignation, ...create } = planned;
    recordStep(row, 'user_create', {
      ...create,
      summary: `Se crea a ${row.persona} como ${member.rol}`,
    });
    if (resolvedDesignation && isLeadershipRole(candidate.role)) {
      row.cambios.push(
        `Designar como ${candidate.role} de ${destination.name}`,
      );
      row.steps.push({
        operation: 'leader_designate',
        plan: {
          ...planned,
          action: 'designar',
          summary: row.cambios.at(-1)!,
          input: {
            correo: candidate.email,
            equipo_id: destination.id,
            rol: candidate.role,
            reemplazar: member.reemplazar,
          },
          resolvedDesignation,
        },
        role: candidate.role,
      });
    }
    return;
  }

  if (
    person.authOnly ||
    isAdmin(person) ||
    person.inactive ||
    users.ambiguousEmails.has(person.email)
  ) {
    row.errores.push(
      person.authOnly
        ? 'El correo ya existe en Auth sin una ficha de personal. Revisa el usuario desde la web'
        : isAdmin(person)
          ? 'Los Admin solo se modifican desde la web'
          : person.inactive
            ? 'La persona está inactiva; actívala desde la web'
            : 'Hay varias personas con este correo; corrígelo desde la web',
    );
    return;
  }
  const inDestination = person.teamIds.includes(destination.id);
  const pool = person.teamIds.find(
    (id) => users.teams.get(id)?.code === POOL_TEAM_CODE,
  );
  if (pool) {
    if (member.pasa_definitivo === undefined) {
      row.preguntas.push(
        `${person.name} está en el Pool de Vacaciones. ¿Va a cubrir temporalmente en ${destination.name} o pasa definitivamente a ese equipo?`,
      );
      return;
    }
    if (!member.pasa_definitivo) {
      row.avisos.push(
        'Queda fuera del cambio. Usa planificar_cobertura para la cobertura temporal',
      );
      return;
    }
  }
  const moving = !inDestination || Boolean(pool);
  let origin = member.equipo_origen_id?.toLowerCase();
  if (moving) {
    if (!origin && person.teamIds.length > 1) {
      row.preguntas.push(
        `Indica equipo_origen_id para ${person.name}: ${person.teamIds.map((id) => `${users.teams.get(id)?.name ?? id} (${id})`).join(', ')}`,
      );
      return;
    }
    origin ??= person.teamIds[0];
    if (
      origin &&
      (!person.teamIds.includes(origin) ||
        origin === destination.id ||
        (pool && pool !== origin))
    ) {
      row.errores.push(
        pool
          ? 'Indica el Pool de Vacaciones como equipo de origen para el traslado definitivo'
          : 'La persona no está activa en el equipo de origen indicado',
      );
      return;
    }
    if (origin)
      rejectActiveStories(person, users.teams.get(origin), row.avisos);
    if (row.avisos.length) {
      row.cambios.push('Queda fuera por HU activas');
      return;
    }
  }
  if (member.rol && member.rol !== person.role) {
    if (member.cambiar_rol === undefined) {
      row.preguntas.push(
        `${person.name} es ${person.role ?? 'una persona sin rol'}; la lista dice ${member.rol}. ¿Apruebas el cambio?`,
      );
      return;
    }
    if (!member.cambiar_rol) {
      row.avisos.push(`Conserva su rol actual: ${person.role ?? 'sin rol'}`);
    } else {
      const planned = planRole(
        { correo: person.email, rol: member.rol },
        users,
        {
          currentLeadership: ctx.currentLeadership.get(person.id!) ?? [],
          teams: [],
        },
        false,
      );
      recordStep(row, 'user_role', planned, {
        employeeId: person.id!,
        previousRole:
          person.roleForChange === undefined
            ? person.role
            : person.roleForChange,
      });
      if (planned.errors.length) return;
      if (planned.noop) {
        row.errores.push(
          'El rol vigente y el rol registrado para cambios difieren. Revisa el perfil en Usuarios',
        );
        return;
      }
      person = {
        ...person,
        role: member.rol,
        activeRoleCodes: [roleCodes[member.rol]],
      };
    }
  }
  const designate = leadershipRequested(row, person, member, destination);
  if (moving) {
    const move = planMove(
      {
        correo: person.email,
        equipo_destino_id: destination.id,
        equipo_origen_id: origin,
        designar_como_lider: designate,
      },
      withPerson(users, person),
      {
        allowNoSource: true,
        deferDesignation: true,
        allowExistingDestination: Boolean(pool),
      },
    );
    move.summary = origin
      ? `Se moverá desde ${users.teams.get(origin)?.name ?? origin}`
      : `Entra en ${destination.name}`;
    recordStep(row, 'user_move', move, {
      employeeId: person.id!,
      role: person.role,
    });
    if (move.errors.length) return;
    person = {
      ...person,
      teamIds: [
        ...person.teamIds.filter((id) => id !== origin),
        destination.id,
      ],
    };
  }
  if (designate) {
    if (!isLeadershipRole(person.role))
      row.errores.push(
        'Solo se puede designar como líder a un Arquitecto o Scrum Master',
      );
    else
      recordStep(
        row,
        'leader_designate',
        planDesignate(
          {
            correo: person.email,
            equipo_id: destination.id,
            rol: person.role,
            reemplazar: member.reemplazar,
          },
          withPerson(users, person),
        ),
        { employeeId: person.id!, role: person.role },
      );
  }
  if (!row.cambios.length) row.cambios.push(`Sigue en ${destination.name}`);
}

function withPerson(users: PlanContext, person: Person): PlanContext {
  return { ...users, people: new Map(users.people).set(person.email, person) };
}

function planRoster(
  input: TeamPlanInputDto,
  ctx: TeamPlanningContext,
  plan: TeamPlan,
  destination: NonNullable<ReturnType<PlanContext['teams']['get']>>,
) {
  const seen = new Set<string>();
  const included = new Set<string>();
  const decisions = new Map<string, 'quitar' | 'mantener'>();
  let newCount = 0;
  function identify(reference: { correo?: string; nombre?: string }) {
    const resolved = resolvePerson(reference, ctx.directory);
    const person = resolved.person;
    const row = newRow(
      person?.name ??
        reference.nombre ??
        reference.correo ??
        'Persona sin identificar',
      person
        ? normalizeEmail(person.email)
        : reference.correo
          ? normalizeEmail(reference.correo)
          : undefined,
    );
    row.employeeId = person?.id;
    if (resolved.error) row.errores.push(resolved.error);
    else if (!reference.correo && !reference.nombre)
      row.errores.push('Indica correo o nombre');
    else {
      const key = person?.id ?? (row.correo || normalizeName(row.persona));
      if (seen.has(key))
        row.errores.push(
          'La persona está repetida en miembros o miembros_fuera',
        );
      seen.add(key);
    }
    return { row, person };
  }
  for (const member of input.miembros ?? []) {
    const { row, person } = identify(member);
    plan.filas.push(row);
    if (row.errores.length) continue;
    if (person) included.add(person.id);
    const existing = row.correo ? ctx.users.people.get(row.correo) : undefined;
    if (!existing) newCount++;
    planMember(row, member, existing, ctx, destination);
  }
  if (newCount > 10)
    plan.errores.push('Incluye como máximo 10 altas nuevas por llamada');
  for (const reference of input.miembros_fuera ?? []) {
    const { row, person } = identify(reference);
    if (
      !row.errores.length &&
      !ctx.destination?.members.some(({ id }) => id === person?.id)
    )
      row.errores.push('La persona no es integrante actual de este equipo');
    if (row.errores.length) plan.filas.push(row);
    else decisions.set(person!.id, reference.accion);
  }
  for (const member of ctx.destination?.members ?? []) {
    if (included.has(member.id)) continue;
    const employee = ctx.directory.find(({ id }) => id === member.id);
    const email = employee ? normalizeEmail(employee.email) : undefined;
    const person = email ? ctx.users.people.get(email) : undefined;
    const row = newRow(member.name, email);
    row.employeeId = member.id;
    row.cambios.push('No está en la lista');
    plan.filas.push(row);
    const decision = decisions.get(member.id);
    if (member.leaderRole)
      row.avisos.push(
        `Sigue como ${member.leaderRole}. Reemplázalo primero en Equipos para poder quitarlo`,
      );
    else if (
      member.covering ||
      member.onVacation ||
      person?.onVacationOrCovering
    )
      row.avisos.push(
        'Sigue en el equipo. Para cerrar la cobertura, el Arquitecto usa el cuadro de sprints y el Admin usa Rotación. Solo el Admin cierra vacaciones en Rotación.',
      );
    else if (
      !person ||
      person.id !== member.id ||
      ctx.users.ambiguousEmails.has(person.email)
    )
      row.errores.push('No se pudo identificar sin ambigüedad al integrante');
    else {
      rejectActiveStories(person, destination, row.avisos);
      if (row.avisos.length)
        row.cambios.push('Sigue en el equipo por HU activas');
      else if (!decision)
        row.preguntas.push(
          `¿Quieres quitar o mantener a ${member.name}? Indícalo en miembros_fuera`,
        );
      else if (decision === 'mantener') row.cambios.push('Sigue en el equipo');
      else {
        const others = person.teamIds
          .filter((id) => id !== destination.id)
          .sort();
        const pool = ctx.teams.find(
          ({ code, status, deleted }) =>
            code === POOL_TEAM_CODE && status === 'active' && !deleted,
        );
        if (!others.length && !pool)
          row.errores.push('El Pool de Vacaciones no está disponible');
        else {
          row.cambios.push(
            others.length
              ? `Se quita y sigue en ${others.map((id) => ctx.users.teams.get(id)?.name ?? id).join(', ')}`
              : 'Se quita y pasa al Pool de Vacaciones',
          );
          row.remove = {
            employeeId: member.id,
            remainingTeamIds: others,
            poolId: others.length ? undefined : pool?.id,
          };
        }
      }
    }
  }
  const designations = new Set<string>();
  for (const row of plan.filas) {
    const step = row.steps.find(
      ({ operation }) => operation === 'leader_designate',
    );
    if (!step) continue;
    const role = step.role!;
    if (designations.has(role))
      row.errores.push(
        `Solo se puede designar a una persona como ${role} en esta llamada`,
      );
    designations.add(role);
  }
}

export function planTeam(
  operation: TeamOperation,
  input: TeamPlanInputDto,
  ctx: TeamPlanningContext,
): TeamPlan {
  const plan: TeamPlan = {
    resumen: '',
    avisos: [],
    errores: checkTeamInput(operation, input),
    filas: [],
  };
  if (plan.errores.length) return plan;
  const team = ctx.destination;
  if (operation === 'team_edit' && !team) {
    plan.errores.push('El equipo no existe');
    return plan;
  }
  if (team)
    plan.team = {
      id: team.id,
      code: team.code,
      name: team.name,
      status: team.status,
    };
  if (team?.isPool) {
    plan.errores.push('El Pool de Vacaciones no se edita');
    return plan;
  }
  const name = input.nombre ?? team!.name;
  const slug = normalizeName(name).replace(/\s+/g, '-');
  if (input.nombre) {
    const collision = ctx.teams.find(
      (other) =>
        other.id !== team?.id &&
        ((other.code === slug && (team || !other.deleted)) ||
          (!other.deleted &&
            normalizeName(other.name) === normalizeName(name))),
    );
    if (slug === POOL_TEAM_CODE)
      plan.errores.push('Ese nombre está reservado al Pool de Vacaciones');
    else if (collision)
      plan.errores.push(
        `El nombre o código ya lo usa el equipo ${collision.name}`,
      );
  }
  if (input.estado && team) {
    plan.resumen =
      team.status === input.estado
        ? `${team.name} ya está ${input.estado === 'active' ? 'activo' : 'inactivo'}`
        : input.estado === 'active'
          ? `Se reactivará ${team.name}. Volverá a los listados sin arquitecto ni Scrum Master designados`
          : `Se desactivará ${team.name}. Saldrá de los listados activos y se cerrarán sus membresías, asignaciones y cargos. Se conservan el proyecto y el historial`;
    const facts = ctx.deactivation;
    if (team.status !== input.estado && facts) {
      if (facts.sprint)
        plan.errores.push(`Completa o elimina el ${facts.sprint} primero`);
      const nonLeaders = team.members.filter(({ leaderRole }) => !leaderRole);
      if (nonLeaders.length)
        plan.errores.push(
          `Mueve primero a estas personas a otro equipo: ${nonLeaders.map(({ name }) => name).join(', ')}`,
        );
      if (facts.absences.length)
        plan.errores.push(
          `Primero cierra las vacaciones o coberturas vigentes de ${facts.absences.join(', ')}`,
        );
      if (!plan.errores.length && facts.departing.length) {
        if (
          !ctx.teams.some(
            ({ code, status, deleted }) =>
              code === POOL_TEAM_CODE && status === 'active' && !deleted,
          )
        )
          plan.errores.push('El Pool de Vacaciones no está disponible');
        plan.avisos.push(
          `Pasarán al Pool de Vacaciones: ${facts.departing.map(({ name }) => name).join(', ')}`,
        );
      }
    }
    plan.mutation = {
      kind: 'status',
      status: input.estado,
      movedToPool: facts?.departing,
      projectMemberIds: facts?.projectMemberIds,
      leaders:
        facts &&
        team.members.flatMap(({ id, leaderRole }) =>
          leaderRole ? [{ id, role: leaderRole }] : [],
        ),
    };
    return plan;
  }

  if (!team) planProject(name, input.proyecto, ctx, plan);
  else {
    plan.resumen =
      input.nombre && input.nombre !== team.name
        ? `${team.name} → ${name}`
        : `Equipo ${team.name}`;
    if (input.nombre && input.nombre !== team.name)
      plan.mutation = { kind: 'rename', name };
    if (team.status === 'inactive' && input.miembros)
      plan.errores.push(
        'Reactiva el equipo antes de modificar sus integrantes',
      );
  }
  if (input.miembros && !plan.errores.length) {
    const id = team?.id ?? provisionalId;
    const existing = ctx.users.teams.get(id);
    if (team && !existing) {
      plan.errores.push(
        'No se pudo cargar el equipo para planificar sus integrantes',
      );
      return plan;
    }
    const destination = existing
      ? { ...existing, name }
      : {
          id,
          code: slug,
          name,
          active: true,
          hasOpenProject: true,
          leaders: { architect: null, scrumMaster: null },
        };
    const users = {
      ...ctx.users,
      teams: new Map(ctx.users.teams).set(id, destination),
    };
    planRoster(input, { ...ctx, users }, plan, destination);
  }
  return plan;
}

export function projectExamples(
  clients: ClientProjectsOverviewDto[],
): string[] {
  return clients
    .flatMap((client) =>
      client.projects.map(
        (project) =>
          `Cliente ${client.clientName} → proyecto ${project.projectName}${project.teams.length ? ` → equipos ${project.teams.map(({ name }) => name).join(', ')}` : ''}`,
      ),
    )
    .slice(0, 3);
}
