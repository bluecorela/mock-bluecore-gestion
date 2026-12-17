import { isEmail } from 'class-validator';
import {
  isLeadershipRole as isLeaderRole,
  leadershipRoleName as leaderName,
  type LeadershipOptions,
} from '../auth/leadership.types';
import { AUTH_ROLES } from '../auth/auth.constants';
import { normalizeEmail } from '../organization/person-resolver';
import type {
  CreateRow,
  DesignateRow,
  MoveRow,
  Person,
  PlanContext,
  PlannedRow,
  RoleRow,
} from './user-admin.types';

export const POOL_TEAM_CODE = 'pool-de-vacaciones';
type Team = PlanContext['teams'] extends Map<string, infer T> ? T : never;
function memberWarning(role: 'Arquitecto' | 'Scrum Master'): string {
  return role === 'Arquitecto'
    ? 'Queda como integrante; no podrá crear sprints como arquitecto del equipo hasta que lo designes'
    : 'Queda como integrante; no figura como Scrum Master del equipo';
}

export { normalizeEmail } from '../organization/person-resolver';

export function isAdmin(person: Person): boolean {
  return person.role === 'Admin' || person.activeRoleCodes.includes('ADMIN');
}

function planned<T extends { correo: string }>(
  input: T,
  action: PlannedRow<T>['action'],
): PlannedRow<T> {
  const result: PlannedRow<T> = {
    row: 1,
    input: { ...input, correo: normalizeEmail(input.correo) },
    action,
    noop: false,
    summary: '',
    errors: [],
    warnings: [],
  };
  if (!isEmail(result.input.correo)) result.errors.push('Correo inválido');
  return result;
}

function validateRole(role: string | null, errors: string[]): void {
  if (role === 'Admin') errors.push('El rol Admin solo se asigna desde la web');
  else if (!AUTH_ROLES.some((allowed) => allowed === role))
    errors.push('Rol desconocido');
}

function findPerson(
  email: string,
  ctx: PlanContext,
  errors: string[],
): Person | undefined {
  if (rejectAmbiguousEmail(email, ctx, errors)) return undefined;
  const person = ctx.people.get(normalizeEmail(email));
  if (!person || person.authOnly) {
    errors.push('No existe una persona con ese correo');
    return undefined;
  }
  if (isAdmin(person)) {
    errors.push('Los Admin solo se modifican desde la web');
  }
  return person;
}

function rejectInactive(person: Person, errors: string[]): void {
  if (person.inactive)
    errors.push('La persona está inactiva; actívala desde la web');
}

function rejectAmbiguousEmail(
  email: string,
  ctx: PlanContext,
  errors: string[],
): boolean {
  if (!ctx.ambiguousEmails.has(normalizeEmail(email))) return false;
  errors.push('Hay varias personas con este correo; corrígelo desde la web');
  return true;
}

function findTeam(
  id: string,
  ctx: PlanContext,
  errors: string[],
): Team | undefined {
  const team = ctx.teams.get(id);
  if (!team || !team.active) {
    errors.push('El equipo no existe o está inactivo');
    return undefined;
  }
  return team;
}

function replacementQuestion(
  name: string,
  role: DesignateRow['rol'],
  team: string,
  target: string,
): string {
  return `Actualmente ${name} es ${leaderName(role)} de ${team}. ¿Quieres cambiarlo por ${target}?`;
}

function samePerson(a: Person | null, b: Person): boolean {
  return a !== null && a.id !== null && a.id === b.id;
}

function planLeadership(
  role: string | null,
  person: Person,
  team: Team | undefined,
  result: PlannedRow<unknown>,
  requireActiveRole: boolean,
  replace: boolean | undefined,
): boolean {
  const { errors, warnings } = result;
  if (!isLeaderRole(role)) {
    errors.push(
      'Solo se puede designar como líder a un Arquitecto o Scrum Master',
    );
    return false;
  }
  const code = role === 'Arquitecto' ? 'ARCHITECT' : 'SCRUM_MASTER';
  if (requireActiveRole && !person.activeRoleCodes.includes(code))
    errors.push(
      `La persona no tiene el rol ${role} vigente. Cámbiale primero el rol`,
    );
  if (!team) return false;
  if (
    samePerson(
      role === 'Arquitecto' ? team.leaders.scrumMaster : team.leaders.architect,
      person,
    )
  )
    errors.push(
      'La misma persona no puede ser Arquitecto y Scrum Master del equipo',
    );
  if (!team.hasOpenProject) errors.push('El equipo no tiene proyectos activos');
  const current =
    role === 'Arquitecto' ? team.leaders.architect : team.leaders.scrumMaster;
  result.resolvedDesignation = {
    teamId: team.id,
    replace: replace === true,
    expectedLeaderId: current?.id ?? null,
  };
  if (samePerson(current, person)) return true;
  if (current && isAdmin(current))
    errors.push(
      `El líder actual de ${team.name} es Admin; cámbialo desde la web`,
    );
  else if (current && replace !== true)
    errors.push(
      replace === false
        ? `El líder de ${team.name} se conservará.`
        : replacementQuestion(current.name, role, team.name, person.name),
    );
  else if (current)
    warnings.push(
      `Reemplaza a ${current.name} como ${leaderName(role)} de ${team.name}; sus sprints planificados pasan a ${person.name}`,
    );
  return false;
}

export function planCreate(
  rows: CreateRow[],
  ctx: PlanContext,
): PlannedRow<CreateRow>[] {
  if (rows.length < 1 || rows.length > 10)
    throw new Error('El lote debe tener entre 1 y 10 usuarios');
  const seen = new Set<string>();
  const leadership = new Map<string, PlannedRow<CreateRow>[]>();
  return rows.map((input, index) => {
    const result = planned(input, 'crear');
    result.row = index + 1;
    const email = result.input.correo;
    if (seen.has(email)) result.errors.push('Correo repetido en el lote');
    seen.add(email);
    if (input.designar_como_lider && isLeaderRole(input.rol)) {
      const key = `${input.equipo_id}:${email}`;
      const prior = leadership.get(key) ?? [];
      const conflicting = prior.filter((row) => row.input.rol !== input.rol);
      if (conflicting.length) {
        const message =
          'La misma persona no puede ser Arquitecto y Scrum Master del equipo';
        for (const row of [...conflicting, result]) {
          if (!row.errors.includes(message)) row.errors.push(message);
        }
      }
      prior.push(result);
      leadership.set(key, prior);
    }
    validateRole(input.rol, result.errors);
    rejectAmbiguousEmail(email, ctx, result.errors);
    const existing = ctx.people.get(email);
    if (existing && isAdmin(existing))
      result.errors.push('Los Admin solo se modifican desde la web');
    if (existing) {
      result.action = 'omitir';
      result.noop = true;
      result.summary = `Omitir a ${existing.name || input.nombre}`;
      result.warnings.push('Ya existe; se omite');
      return result;
    }
    const team = findTeam(input.equipo_id, ctx, result.errors);
    if (team?.code === POOL_TEAM_CODE)
      result.errors.push(
        'Para registrar vacaciones, el Admin usa Rotación. Para cubrir un equipo, usa planificar_cobertura.',
      );
    result.summary = `Crear a ${input.nombre} como ${input.rol} en ${team?.name ?? input.equipo_id}`;
    if (input.designar_como_lider) {
      planLeadership(
        input.rol,
        {
          id: null,
          name: input.nombre,
          email,
          role: input.rol,
          teamIds: [],
          onVacationOrCovering: false,
          authOnly: false,
          activeRoleCodes: [],
        },
        team,
        result,
        false,
        input.reemplazar,
      );
      result.summary += '; designar como líder';
    } else if (isLeaderRole(input.rol))
      result.warnings.push(memberWarning(input.rol));
    return result;
  });
}

export function planRole(
  input: RoleRow,
  ctx: PlanContext,
  options: LeadershipOptions = { currentLeadership: [], teams: [] },
  autoDesignate = true,
): PlannedRow<RoleRow> {
  const result = planned(input, 'cambiar_rol');
  validateRole(input.rol, result.errors);
  const person = findPerson(input.correo, ctx, result.errors);
  if (!person || result.errors.length) return result;
  const currentRole =
    person.roleForChange === undefined ? person.role : person.roleForChange;
  if (currentRole === input.rol) {
    result.noop = true;
    result.summary = 'Sin cambios';
    if (input.equipo_id !== undefined || input.reemplazar !== undefined)
      result.errors.push('La designación requiere un cambio real de rol');
    return result;
  }

  result.summary = `Cambiar el rol de ${person.name} de ${currentRole ?? 'sin rol'} a ${input.rol}`;
  const current = options.currentLeadership[0];
  if (current) {
    result.errors.push(
      `${person.name} es ${leaderName(current.role)} de ${current.teamName}. Reemplázala primero en Equipos.`,
    );
    return result;
  }
  if (!autoDesignate) {
    rejectInactive(person, result.errors);
    return result;
  }
  const role = input.rol;
  if (!isLeaderRole(role)) {
    if (input.equipo_id !== undefined || input.reemplazar !== undefined)
      result.errors.push(
        'La designación requiere un cambio de rol a Arquitecto o Scrum Master',
      );
    return result;
  }

  const { teams } = options;
  if (input.equipo_id === 'ninguno') {
    if (teams.length < 2)
      result.errors.push(
        'La opción ninguno está disponible si hay varios equipos',
      );
    else result.warnings.push(memberWarning(role));
    return result;
  }
  if (!input.equipo_id && teams.length > 1) {
    result.errors.push(
      `Elige un equipo o indica ninguno. Equipos: ${teams.map((team) => `${team.teamName} (${team.teamId})`).join(', ')}`,
    );
    return result;
  }
  const team = input.equipo_id
    ? teams.find(({ teamId }) => teamId === input.equipo_id?.toLowerCase())
    : teams[0];
  if (!team) {
    if (input.equipo_id)
      result.errors.push(
        'La persona no pertenece al equipo seleccionado o no puede ser designada allí',
      );
    else result.warnings.push(memberWarning(role));
    return result;
  }
  const leader = team.currentLeader;
  if (leader?.isAdmin)
    result.errors.push(
      `El líder actual de ${team.teamName} es Admin; cámbialo desde Equipos.`,
    );
  else if (!team.hasActiveProject)
    result.errors.push(`${team.teamName} no tiene un proyecto activo.`);
  else if (leader && input.reemplazar === undefined)
    result.errors.push(
      replacementQuestion(leader.name, role, team.teamName, person.name),
    );
  else {
    if (!leader || input.reemplazar === true)
      rejectInactive(person, result.errors);
    result.resolvedDesignation = {
      teamId: team.teamId,
      replace: input.reemplazar === true,
      expectedLeaderId: leader?.id ?? null,
    };
    if (leader && input.reemplazar === false)
      result.warnings.push(memberWarning(role));
    else if (leader)
      result.warnings.push(
        `Reemplaza a ${leader.name} como ${leaderName(role)} de ${team.teamName}; sus sprints planificados pasan a ${person.name}`,
      );
    else
      result.warnings.push(
        `Se designará a ${person.name} como ${leaderName(role)} de ${team.teamName}`,
      );
  }
  return result;
}

function resolveSource(
  person: Person,
  explicitSource: string | undefined,
  ctx: PlanContext,
  errors: string[],
  allowNoSource = false,
): string | undefined {
  let sourceId = explicitSource;
  if (!sourceId) {
    if (person.teamIds.length > 1) {
      const names = person.teamIds.map((id) => ctx.teams.get(id)?.name ?? id);
      errors.push(
        `Indica el equipo de origen: está en ${names.slice(0, -1).join(', ')} y ${names.at(-1)}`,
      );
    } else if (person.teamIds.length === 0) {
      if (!allowNoSource)
        errors.push('La persona no tiene un equipo de origen activo');
    } else sourceId = person.teamIds[0];
  }
  if (sourceId && !person.teamIds.includes(sourceId))
    errors.push('La persona no está activa en el equipo de origen');
  return sourceId;
}

function originLeadership(
  person: Person,
  source: Team | undefined,
  result: PlannedRow<unknown>,
): void {
  if (!source) return;
  if (samePerson(source.leaders.architect, person))
    result.errors.push(
      `Es el arquitecto de ${source.name}: designa primero a su reemplazo`,
    );
  if (samePerson(source.leaders.scrumMaster, person)) {
    if (!result.resolvedMove?.designationRole) {
      result.errors.push(
        `Es el Scrum Master de ${source.name}: primero reemplázalo o cierra su cargo en Equipos`,
      );
      return;
    }
    result.warnings.push(`${source.name} queda sin Scrum Master`);
    if (result.resolvedMove && person.id)
      result.resolvedMove.closeSourceLeader = {
        teamId: source.id,
        employeeId: person.id,
      };
  }
}

export function rejectActiveStories(
  person: Person,
  source: Team | undefined,
  errors: string[],
) {
  if (!source) return;
  const codes = person.activeStoriesByTeam?.get(source.id);
  if (codes?.length) {
    errors.push(
      `${person.name} mantiene actualmente ${codes.length} historias activas en ${source.name} (${codes.join(', ')}). Se recomienda cerrarlas o reasignarlas antes de cambiarlo de equipo. Habla con el arquitecto de ${source.name}.`,
    );
  }
}

const vacationOrCoverageMessage =
  'Tiene vacaciones activas o una cobertura vigente o futura. Solo el Admin cierra vacaciones en Rotación. Para cerrar la cobertura, el Arquitecto usa el cuadro de sprints y el Admin usa Rotación.';

export function planMove(
  input: MoveRow,
  ctx: PlanContext,
  options: {
    allowNoSource?: boolean;
    deferDesignation?: boolean;
    allowExistingDestination?: boolean;
  } = {},
): PlannedRow<MoveRow> {
  const result = planned(input, 'mover');
  const person = findPerson(input.correo, ctx, result.errors);
  const destination = findTeam(input.equipo_destino_id, ctx, result.errors);
  if (destination?.code === POOL_TEAM_CODE)
    result.errors.push(
      'Para vacaciones, el Admin usa Rotación. Para una cobertura temporal, usa planificar_cobertura.',
    );
  if (!person) return result;
  rejectInactive(person, result.errors);
  if (person.onVacationOrCovering)
    result.errors.push(vacationOrCoverageMessage);
  const sourceId = resolveSource(
    person,
    input.equipo_origen_id,
    ctx,
    result.errors,
    options.allowNoSource,
  );
  if (
    (sourceId || (options.allowNoSource && !person.teamIds.length)) &&
    person.id
  )
    result.resolvedMove = {
      employeeId: person.id,
      sourceTeamId: sourceId ?? null,
      designationRole: input.designar_como_lider
        ? person.role === 'Arquitecto'
          ? 'architect'
          : person.role === 'Scrum Master'
            ? 'scrum-master'
            : null
        : null,
    };
  const source = sourceId ? findTeam(sourceId, ctx, result.errors) : undefined;
  if (sourceId === input.equipo_destino_id)
    result.errors.push('El equipo de destino es igual al de origen');
  else if (
    !options.allowExistingDestination &&
    person.teamIds.includes(input.equipo_destino_id)
  )
    result.errors.push('La persona ya está activa en el equipo de destino');
  result.summary = `Mover a ${person.name} de ${source?.name ?? 'origen sin resolver'} a ${destination?.name ?? input.equipo_destino_id}`;
  rejectActiveStories(person, source, result.errors);
  originLeadership(person, source, result);
  if (input.designar_como_lider && !options.deferDesignation) {
    planLeadership(
      person.role,
      person,
      destination,
      result,
      true,
      input.reemplazar,
    );
    result.summary += '; designar como líder';
  } else if (isLeaderRole(person.role))
    result.warnings.push(memberWarning(person.role));
  return result;
}

export function planDesignate(
  input: DesignateRow,
  ctx: PlanContext,
): PlannedRow<DesignateRow> {
  const result = planned(input, 'designar');
  validateRole(input.rol, result.errors);
  const person = findPerson(input.correo, ctx, result.errors);
  const team = findTeam(input.equipo_id, ctx, result.errors);
  if (!person) return result;
  rejectInactive(person, result.errors);
  const alreadyLeader = planLeadership(
    input.rol,
    person,
    team,
    result,
    true,
    input.reemplazar,
  );
  if (!person.teamIds.includes(input.equipo_id)) {
    const sourceId = resolveSource(
      person,
      input.equipo_origen_id,
      ctx,
      result.errors,
      true,
    );
    const source = sourceId
      ? findTeam(sourceId, ctx, result.errors)
      : undefined;
    if (person.onVacationOrCovering)
      result.errors.push(vacationOrCoverageMessage);
    if (team?.code === POOL_TEAM_CODE)
      result.errors.push(
        'Para vacaciones, el Admin usa Rotación. Para una cobertura temporal, usa planificar_cobertura.',
      );
    if (person.id)
      result.resolvedMove = {
        employeeId: person.id,
        sourceTeamId: sourceId ?? null,
        designationRole:
          input.rol === 'Arquitecto' ? 'architect' : 'scrum-master',
      };
    rejectActiveStories(person, source, result.errors);
    originLeadership(person, source, result);
    const movement =
      person.teamIds.length === 0
        ? `Agregar a ${person.name}`
        : `Mover a ${person.name}${source ? ` de ${source.name}` : ''}`;
    result.summary = `${movement} a ${team?.name ?? input.equipo_id} y designarlo como ${input.rol} de ${team?.name ?? input.equipo_id}`;
    return result;
  }
  result.noop = alreadyLeader;
  result.summary = alreadyLeader
    ? `Ya es el ${leaderName(input.rol)} del equipo`
    : `Designar a ${person.name} como ${isLeaderRole(input.rol) ? leaderName(input.rol) : input.rol} de ${team?.name ?? input.equipo_id}`;
  return result;
}
