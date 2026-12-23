import { Injectable, InternalServerErrorException } from '@nestjs/common';
import { AuthService } from '../auth/auth.service';
import { OrganizationRepository } from '../organization/repositories/organization.repository';
import {
  normalizeEmail,
  normalizeName,
  resolvePerson,
  type DirectoryPerson,
} from '../organization/person-resolver';
import { SupabaseClient } from '../supabase/supabase.client';
import { UserAdminRepository } from '../user-admin/user-admin.repository';
import { POOL_TEAM_CODE } from '../user-admin/user-admin.planner';
import { TeamAdminService } from './team-admin.service';
import type { TeamPlanningContext } from './team-admin.planner';
import type { TeamOperation, TeamPlanInputDto } from './team-plan.dto';
import type { AdminTeamSummaryDto } from './team-admin.dto';

type TeamRow = AdminTeamSummaryDto & { deleted_at: string | null };
type EmployeeRow = { id: string; full_name: string; email: string };

@Injectable()
export class TeamPlanRepository {
  constructor(
    private readonly supabase: SupabaseClient,
    private readonly users: UserAdminRepository,
    private readonly teams: TeamAdminService,
    private readonly organization: OrganizationRepository,
    private readonly auth: AuthService,
  ) {}

  async userContext(emails: string[], teamIds: string[]) {
    const ctx = await this.users.loadContext({
      emails,
      teamIds,
      forTeamPlan: true,
    });
    const missing = [
      ...new Set([...ctx.people.values()].flatMap(({ teamIds }) => teamIds)),
    ].filter((id) => !ctx.teams.has(id));
    if (missing.length) {
      const extra = await this.users.loadContext({
        emails: [],
        teamIds: missing,
      });
      for (const [id, team] of extra.teams) ctx.teams.set(id, team);
    }
    return ctx;
  }

  async load(
    operation: TeamOperation,
    input: TeamPlanInputDto,
  ): Promise<TeamPlanningContext> {
    const db = this.supabase.getV2Client();
    const teamId = input.equipo_id?.toLowerCase();
    const [teamRows, projects, directoryRows] = await Promise.all([
      this.pages<TeamRow>((start, end) =>
        db
          .from('teams')
          .select('id,name,code,status,deleted_at')
          .order('id')
          .range(start, end),
      ),
      operation === 'team_create'
        ? this.organization.findProjectsOverview()
        : [],
      input.miembros?.some((ref) => !ref.correo && ref.nombre) ||
      input.miembros_fuera?.some((ref) => !ref.correo && ref.nombre)
        ? this.pages<EmployeeRow>((start, end) =>
            db
              .from('employees')
              .select('id,full_name,email')
              .is('deleted_at', null)
              .order('id')
              .range(start, end),
          )
        : Promise.resolve([] as EmployeeRow[]),
    ]);
    const team = teamRows.find(
      ({ id, deleted_at }) => id === teamId && !deleted_at,
    );
    const statusChange =
      team?.status === 'active' && input.estado === 'inactive';
    const [destination, clientRows, statusFacts] = await Promise.all([
      team && (input.miembros || statusChange) && team.code !== POOL_TEAM_CODE
        ? this.teams
            .list(team.status)
            .then((teams) => teams.find(({ id }) => id === team.id))
        : team && {
            ...team,
            isPool: team.code === POOL_TEAM_CODE,
            members: [],
          },
      operation === 'team_create' &&
      !input.proyecto?.proyecto_id &&
      !input.proyecto?.cliente_id
        ? (() => {
            const name = input.proyecto?.cliente_nombre ?? input.nombre!;
            const ids = projects
              .filter(
                ({ clientName }) =>
                  normalizeName(clientName) === normalizeName(name),
              )
              .map(({ clientId }) => clientId);
            return ids.length > 1
              ? this.pages<{ id: string }>((start, end) =>
                  db
                    .from('clients')
                    .select('id')
                    .in('id', ids)
                    .order('created_at')
                    .order('id')
                    .range(start, end),
                )
              : [];
          })()
        : [],
      statusChange && team.code !== POOL_TEAM_CODE
        ? this.deactivationFacts(team.id)
        : undefined,
    ]);

    const references = [
      ...(input.miembros ?? []),
      ...(input.miembros_fuera ?? []),
    ];
    const requestedEmails = [
      ...new Set(
        references.flatMap(({ correo }) =>
          correo ? [normalizeEmail(correo)] : [],
        ),
      ),
    ];
    const extraIds: string[] = [
      ...(destination?.members.map(({ id }) => id) ?? []),
      ...(statusFacts?.absences ?? []),
      ...(statusFacts?.projects ?? []),
    ];
    const directory = new Map<string, EmployeeRow>(
      directoryRows.map((row: EmployeeRow) => [row.id, row] as const),
    );
    const missingIds = [...new Set(extraIds)].filter(
      (id) => !directory.has(id),
    );
    const groups = await Promise.all([
      ...requestedEmails.map(async (email) =>
        this.pages<EmployeeRow>((start, end) =>
          db
            .from('employees')
            .select('id,full_name,email')
            .is('deleted_at', null)
            .filter(
              'email',
              'imatch',
              `^[[:space:]]*${email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[[:space:]]*$`,
            )
            .order('id')
            .range(start, end),
        ),
      ),
      ...Array.from(
        { length: Math.ceil(missingIds.length / 100) },
        (_, index) =>
          this.pages<EmployeeRow>((start, end) =>
            db
              .from('employees')
              .select('id,full_name,email')
              .in('id', missingIds.slice(index * 100, (index + 1) * 100))
              .order('id')
              .range(start, end),
          ),
      ),
    ]);
    for (const row of groups.flat()) directory.set(row.id, row);
    const people: DirectoryPerson[] = [...directory.values()].map(
      ({ id, full_name, email }) => ({
        id,
        name: full_name,
        email,
      }),
    );
    const memberIds = new Set(extraIds);
    const selected = people.filter(({ id }) => memberIds.has(id));
    const emails = [
      ...new Set([
        ...requestedEmails,
        ...selected.map(({ email }) => normalizeEmail(email)),
        ...references.flatMap((ref) => {
          const { person } = resolvePerson(ref, people);
          return person ? [normalizeEmail(person.email)] : [];
        }),
      ]),
    ];
    const users = input.miembros
      ? await this.userContext(emails, team ? [team.id] : [])
      : await this.users.loadContext({
          emails,
          teamIds: [],
          forRoleChange: true,
        });
    const currentLeadership: TeamPlanningContext['currentLeadership'] =
      new Map();
    await Promise.all(
      (input.miembros ?? []).map(async (ref) => {
        if (!ref.rol || ref.cambiar_rol !== true) return;
        const { person } = resolvePerson(ref, people);
        const employee =
          person && users.people.get(normalizeEmail(person.email));
        if (
          !employee?.id ||
          employee.role === ref.rol ||
          employee.roleForChange === ref.rol
        )
          return;
        const options = await this.auth.getLeadershipOptions(employee.id, null);
        currentLeadership.set(employee.id, options.currentLeadership);
      }),
    );

    return {
      teams: teamRows.map(({ deleted_at, ...row }) => ({
        ...row,
        deleted: deleted_at !== null,
      })),
      destination,
      directory: people,
      projects,
      clientOrder: clientRows.map(({ id }) => id),
      users,
      currentLeadership,
      deactivation: statusFacts && {
        sprint: statusFacts.sprint,
        projectMemberIds: [...new Set(statusFacts.projects)].sort(),
        absences: [...new Set(statusFacts.absences)]
          .map((id) => directory.get(id)?.full_name ?? id)
          .sort(),
        departing: [
          ...new Set([
            ...(destination?.members
              .filter(({ leaderRole }) => leaderRole)
              .map(({ id }) => id) ?? []),
            ...statusFacts.projects,
          ]),
        ]
          .flatMap((id) => {
            const employee = directory.get(id);
            if (!employee) return [];
            const person = users.people.get(normalizeEmail(employee.email));
            if (
              person?.id !== id ||
              person.inactive ||
              person.teamIds.some((id) => id !== teamId)
            )
              return [];
            return [{ id, name: employee.full_name }];
          })
          .sort((a, b) => a.id.localeCompare(b.id)),
      },
    };
  }

  private async deactivationFacts(teamId: string) {
    const db = this.supabase.getV2Client();
    const [sprints, absences, projects] = await Promise.all([
      db
        .from('sprints')
        .select('name')
        .eq('team_id', teamId)
        .in('status', ['planned', 'in_progress'])
        .order('id')
        .limit(1),
      this.pages<{
        employee_id: string;
        replacement_employee_id: string | null;
      }>((start, end) =>
        db
          .rpc('active_team_absences', { p_team_id: teamId })
          .order('employee_id')
          .order('replacement_employee_id')
          .range(start, end),
      ),
      this.pages<{ employee_id: string }>((start, end) =>
        db
          .from('team_project_memberships')
          .select(
            'employee_id,team_projects!inner(team_id),employees!inner(status,deleted_at)',
          )
          .eq('team_projects.team_id', teamId)
          .eq('is_active', true)
          .eq('employees.status', 'active')
          .is('employees.deleted_at', null)
          .order('id')
          .range(start, end),
      ),
    ]);
    if (sprints.error)
      throw new InternalServerErrorException(
        'No se pudieron consultar los sprints del equipo',
      );
    return {
      sprint: sprints.data?.[0]?.name as string | undefined,
      absences: absences.flatMap(({ employee_id, replacement_employee_id }) =>
        replacement_employee_id
          ? [employee_id, replacement_employee_id]
          : [employee_id],
      ),
      projects: projects.map(({ employee_id }) => employee_id),
    };
  }

  private async pages<T>(
    query: (
      start: number,
      end: number,
    ) => PromiseLike<{ data: unknown; error: unknown }>,
  ): Promise<T[]> {
    const rows: T[] = [];
    const pageSize = 1000;
    for (let start = 0; ; start += pageSize) {
      const { data, error } = await query(start, start + pageSize - 1);
      if (error || !Array.isArray(data))
        throw new InternalServerErrorException(
          'No se pudo cargar el contexto del equipo',
        );
      rows.push(...(data as T[]));
      if (data.length < pageSize) return rows;
    }
  }
}
