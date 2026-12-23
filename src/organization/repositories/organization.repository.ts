import { panamaDate } from '../../coverages/panama-date';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
} from '@nestjs/common';
import { leaderExceptionFromSupabase } from '../../auth/leader-error-codes';
import { teamExceptionFromSupabase } from '../../team-admin/team-error-codes';
import { SupabaseClient } from '../../supabase/supabase.client';
import { POOL_TEAM_CODE } from '../../user-admin/user-admin.planner';
import { hasRoleReplacement, type RoleAssignment } from '../role-assignments';
import type { ClientProjectsOverviewDto } from '../dto/projects-overview.dto';
import {
  TeamLeaders,
  LedTeam,
  LeaderCandidates,
  ReplaceTeamLeaderResult,
  Client,
  Project,
  SaveClientData,
  SaveProjectData,
  SaveTeamProjectMembershipData,
  TeamProjectMember,
  TeamOrganization,
  Team,
  EmployeeSummary,
  Role,
} from '../interfaces/organization.interface';

interface TeamProjectAssignmentRow {
  id: string;
  team_id: string;
  project_id: string;
  started_at: string;
  ended_at: string | null;
  is_primary: boolean;
}

interface EmployeeRow {
  id: string;
  employee_code: string | null;
  full_name: string;
  email: string;
}

interface LeaderEmployeeRow {
  employees: EmployeeRow;
  roles: { code: string };
}

interface TeamLeaderRow extends LeaderEmployeeRow {
  team_projects: {
    team_id: string;
    teams: Pick<LedTeam, 'id' | 'code' | 'name'>;
  };
}

interface RoleRow {
  id: string;
  code: string;
  name: string;
}

interface TeamProjectMembershipRow {
  id: string;
  team_project_id: string;
  employee_id: string;
  role_id: string;
  started_at: string;
  ended_at: string | null;
  is_active: boolean;
}

@Injectable()
export class OrganizationRepository {
  constructor(private readonly supabaseClient: SupabaseClient) {}

  async findClients(): Promise<Client[]> {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('clients')
      .select('*')
      .is('deleted_at', null)
      .order('name');

    if (error) this.throwDatabaseError('clients', error);
    return (data ?? []).map((row) => this.mapClient(row));
  }

  async findProjects(clientId?: string): Promise<Project[]> {
    let query = this.supabaseClient
      .getV2Client()
      .from('projects')
      .select('*')
      .is('deleted_at', null)
      .order('name');

    if (clientId) query = query.eq('client_id', clientId);

    const { data, error } = await query;
    if (error) this.throwDatabaseError('projects', error);
    return (data ?? []).map((row) => this.mapProject(row));
  }

  async findProjectsOverview(): Promise<ClientProjectsOverviewDto[]> {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .rpc('get_projects_overview');

    if (error) this.throwDatabaseError('projects overview', error);
    return (data ?? []) as ClientProjectsOverviewDto[];
  }

  async findClientById(clientId: string): Promise<Client | null> {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('clients')
      .select('*')
      .eq('id', clientId)
      .is('deleted_at', null)
      .maybeSingle();

    if (error) this.throwDatabaseError('client', error);
    return data ? this.mapClient(data) : null;
  }

  async createClient(input: SaveClientData): Promise<Client> {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('clients')
      .insert({
        code: input.code,
        name: input.name,
        status: input.status ?? 'active',
      })
      .select('*')
      .single();

    if (error) this.throwMutationError('client', error);
    return this.mapClient(data);
  }

  async updateClient(
    clientId: string,
    input: Partial<SaveClientData>,
  ): Promise<Client | null> {
    const updates: Record<string, unknown> = {};
    if (input.code !== undefined) updates.code = input.code;
    if (input.name !== undefined) updates.name = input.name;
    if (input.status !== undefined) updates.status = input.status;

    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('clients')
      .update(updates)
      .eq('id', clientId)
      .is('deleted_at', null)
      .select('*')
      .maybeSingle();
    if (error) this.throwMutationError('client', error);
    return data ? this.mapClient(data) : null;
  }

  async findProjectById(projectId: string): Promise<Project | null> {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('projects')
      .select('*')
      .eq('id', projectId)
      .is('deleted_at', null)
      .maybeSingle();
    if (error) this.throwDatabaseError('project', error);
    return data ? this.mapProject(data) : null;
  }

  async createProject(input: SaveProjectData): Promise<Project> {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('projects')
      .insert({
        client_id: input.clientId,
        code: input.code,
        name: input.name,
        description: input.description ?? null,
        status: input.status ?? 'planned',
        start_date: input.startDate ?? null,
        planned_end_date: input.plannedEndDate ?? null,
        actual_end_date: input.actualEndDate ?? null,
      })
      .select('*')
      .single();
    if (error) this.throwMutationError('project', error);
    return this.mapProject(data);
  }

  async updateProject(
    projectId: string,
    input: Partial<SaveProjectData>,
  ): Promise<Project | null> {
    const updates: Record<string, unknown> = {};
    if (input.clientId !== undefined) updates.client_id = input.clientId;
    if (input.code !== undefined) updates.code = input.code;
    if (input.name !== undefined) updates.name = input.name;
    if (input.description !== undefined)
      updates.description = input.description;
    if (input.status !== undefined) updates.status = input.status;
    if (input.startDate !== undefined) updates.start_date = input.startDate;
    if (input.plannedEndDate !== undefined)
      updates.planned_end_date = input.plannedEndDate;
    if (input.actualEndDate !== undefined)
      updates.actual_end_date = input.actualEndDate;

    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('projects')
      .update(updates)
      .eq('id', projectId)
      .is('deleted_at', null)
      .select('*')
      .maybeSingle();
    if (error) this.throwMutationError('project', error);
    return data ? this.mapProject(data) : null;
  }

  async findTeams(): Promise<Team[]> {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('teams')
      .select('*')
      .eq('status', 'active')
      .is('deleted_at', null)
      .order('name');

    if (error) this.throwDatabaseError('teams', error);
    return (data ?? []).map((row) => this.mapTeam(row));
  }

  async findTeamsForEmployee(employeeId: string): Promise<Team[]> {
    const database = this.supabaseClient.getV2Client();
    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    const resolvedEmployeeId = await this.resolveEmployeeId(employeeId);
    if (!resolvedEmployeeId) return [];
    const [
      { data: memberships, error: membershipError },
      { data: projectMemberships, error: projectMembershipError },
      coverageTeamIds,
    ] = await Promise.all([
      database
        .from('team_memberships')
        .select('team_id')
        .eq('employee_id', resolvedEmployeeId)
        .eq('is_active', true)
        .lte('started_at', today)
        .is('ended_at', null),
      database
        .from('team_project_memberships')
        .select('team_project_id')
        .eq('employee_id', resolvedEmployeeId)
        .eq('is_active', true)
        .lte('started_at', today)
        .or(`ended_at.is.null,ended_at.gte.${today}`),
      this.findCoverageTeamIds(resolvedEmployeeId, panamaDate(now)),
    ]);
    if (membershipError)
      this.throwDatabaseError('team memberships', membershipError);
    if (projectMembershipError)
      this.throwDatabaseError(
        'team project memberships',
        projectMembershipError,
      );
    const projectIds = [
      ...new Set((projectMemberships ?? []).map((row) => row.team_project_id)),
    ];
    let projectTeamIds: string[] = [];
    if (projectIds.length) {
      const { data: assignments, error: assignmentError } = await database
        .from('team_projects')
        .select('team_id,projects!inner(status,deleted_at)')
        .is('ended_at', null)
        .not('projects.status', 'in', '(completed,cancelled)')
        .is('projects.deleted_at', null)
        .in('id', projectIds);
      if (assignmentError)
        this.throwDatabaseError('team project assignments', assignmentError);
      projectTeamIds = (assignments ?? []).map((row) => row.team_id);
    }
    const teamIds = [
      ...new Set([
        ...(memberships ?? []).map((row) => row.team_id),
        ...projectTeamIds,
        ...coverageTeamIds,
      ]),
    ];
    if (!teamIds.length) return [];
    const { data, error } = await database
      .from('teams')
      .select('*')
      .in('id', teamIds)
      .neq('code', POOL_TEAM_CODE)
      .eq('status', 'active')
      .is('deleted_at', null)
      .order('name');
    if (error) this.throwDatabaseError('teams', error);
    return (data ?? []).map((row) => this.mapTeam(row));
  }

  async isEmployeeInTeam(employeeId: string, teamId: string): Promise<boolean> {
    const database = this.supabaseClient.getV2Client();
    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    const resolvedEmployeeId = await this.resolveEmployeeId(employeeId);
    if (!resolvedEmployeeId) return false;
    const [
      { data: teamMemberships, error: teamError },
      { data: projectMemberships, error: projectError },
      coverageTeamIds,
    ] = await Promise.all([
      database
        .from('team_memberships')
        .select('employee_id,teams!team_memberships_team_id_fkey!inner(code)')
        .neq('teams.code', POOL_TEAM_CODE)
        .eq('employee_id', resolvedEmployeeId)
        .eq('team_id', teamId)
        .eq('is_active', true)
        .lte('started_at', today)
        .is('ended_at', null)
        .limit(1),
      database
        .from('team_project_memberships')
        .select('team_project_id')
        .eq('employee_id', resolvedEmployeeId)
        .eq('is_active', true)
        .lte('started_at', today)
        .or(`ended_at.is.null,ended_at.gte.${today}`),
      this.findCoverageTeamIds(resolvedEmployeeId, panamaDate(now), teamId),
    ]);
    if (teamError) this.throwDatabaseError('team memberships', teamError);
    if (projectError)
      this.throwDatabaseError('team project memberships', projectError);
    if (teamMemberships?.length || coverageTeamIds.length) return true;

    const projectIds = (projectMemberships ?? []).map(
      (row) => row.team_project_id,
    );
    if (!projectIds.length) return false;
    const { data: assignments, error: assignmentError } = await database
      .from('team_projects')
      .select(
        'id,projects!team_projects_project_id_fkey!inner(status,deleted_at),teams!team_projects_team_id_fkey!inner(code)',
      )
      .neq('teams.code', POOL_TEAM_CODE)
      .is('ended_at', null)
      .not('projects.status', 'in', '(completed,cancelled)')
      .is('projects.deleted_at', null)
      .in('id', projectIds)
      .eq('team_id', teamId)
      .limit(1);
    if (assignmentError)
      this.throwDatabaseError('team project assignments', assignmentError);
    return Boolean(assignments?.length);
  }

  private async findCoverageTeamIds(
    employeeId: string,
    today: string,
    teamId?: string,
  ) {
    const query = this.supabaseClient
      .getV2Client()
      .from('team_coverage_assignments')
      .select('team_id,teams!inner(status,deleted_at,code)')
      .eq('employee_id', employeeId)
      .eq('teams.status', 'active')
      .is('teams.deleted_at', null)
      .neq('teams.code', POOL_TEAM_CODE)
      .is('cancelled_at', null)
      .lte('start_date', today)
      .gte('end_date', today);
    if (teamId) query.eq('team_id', teamId);
    const { data, error } = await query;
    if (error) this.throwDatabaseError('coberturas', error);
    return (data ?? []).map((row) => row.team_id as string);
  }

  private async resolveEmployeeId(identifier: string): Promise<string | null> {
    const database = this.supabaseClient.getV2Client();
    const isUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        identifier,
      );
    const query = database
      .from('employees')
      .select('id')
      .eq('status', 'active')
      .is('deleted_at', null)
      .limit(1);
    const { data, error } = isUuid
      ? await query.eq('id', identifier).maybeSingle()
      : await query.eq('employee_code', identifier).maybeSingle();
    if (error) this.throwDatabaseError('employee', error);
    return data?.id ?? null;
  }

  async findActiveTeamMemberIds(teamId: string): Promise<string[]> {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('team_memberships')
      .select(
        'employee_id,employees!team_memberships_employee_id_fkey!inner(id)',
      )
      .eq('team_id', teamId)
      .eq('is_active', true)
      .is('ended_at', null)
      .lte('started_at', new Date().toISOString().slice(0, 10))
      .eq('employees.status', 'active')
      .is('employees.deleted_at', null);
    if (error) this.throwDatabaseError('integrantes activos', error);
    return [...new Set((data ?? []).map((row) => row.employee_id))];
  }

  async findEmployees(teamId?: string): Promise<EmployeeSummary[]> {
    const database = this.supabaseClient.getV2Client();
    let employeeIds: string[] | undefined;
    if (teamId) {
      const { data: memberships, error: membershipsError } = await database
        .from('team_memberships')
        .select('employee_id')
        .eq('team_id', teamId)
        .eq('is_active', true);
      if (membershipsError)
        this.throwDatabaseError('team memberships', membershipsError);
      employeeIds = [
        ...new Set((memberships ?? []).map((row) => row.employee_id)),
      ];
      if (!employeeIds.length) return [];
    }

    let query = database
      .from('employees')
      .select('id,employee_code,full_name,email')
      .eq('status', 'active')
      .is('deleted_at', null)
      .order('full_name');
    if (employeeIds) query = query.in('id', employeeIds);
    const { data, error } = await query;
    if (error) this.throwDatabaseError('employees', error);
    return (data ?? []).map((row) => this.mapEmployee(row));
  }

  async findRoles(): Promise<Role[]> {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('roles')
      .select('id,code,name')
      .order('name');
    if (error) this.throwDatabaseError('roles', error);
    return (data ?? []).map((row) => ({
      id: row.id,
      code: row.code,
      name: row.name,
    }));
  }

  async findTeamLeaders(teamId: string): Promise<TeamLeaders> {
    const { data, error } = await this.currentTeamLeaderRows().eq(
      'team_projects.team_id',
      teamId,
    );
    if (error) this.throwDatabaseError('líderes de equipo', error);
    return this.mapTeamLeaders((data ?? []) as unknown as LeaderEmployeeRow[]);
  }

  async findLedTeams(employeeId: string): Promise<LedTeam[]> {
    const { data, error } = await this.currentTeamLeaderRows()
      .eq('employee_id', employeeId)
      .eq('team_projects.teams.status', 'active')
      .is('team_projects.teams.deleted_at', null)
      .neq('team_projects.teams.code', POOL_TEAM_CODE);
    if (error) this.throwDatabaseError('equipos liderados', error);

    // La asignación de esta persona identifica candidatos. El desempate
    // debe considerar también las asignaciones de otras personas.
    const teams = [
      ...new Map(
        ((data ?? []) as unknown as TeamLeaderRow[]).map(
          ({ team_projects }) => {
            const { id, code, name } = team_projects.teams;
            return [id, { id, code, name }] as const;
          },
        ),
      ).values(),
    ].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    const results = await Promise.all(
      teams.map(async (team): Promise<LedTeam[]> => {
        const { architect, scrumMaster } = await this.findTeamLeaders(team.id);
        return [
          ...(architect?.id === employeeId
            ? [{ ...team, role: 'ARCHITECT' as const }]
            : []),
          ...(scrumMaster?.id === employeeId
            ? [{ ...team, role: 'SCRUM_MASTER' as const }]
            : []),
        ];
      }),
    );
    return results.flat();
  }

  private currentTeamLeaderRows() {
    const today = new Date().toISOString().slice(0, 10);
    return this.supabaseClient
      .getV2Client()
      .from('team_project_memberships')
      .select(
        'team_projects!team_project_memberships_team_project_id_fkey!inner(team_id,projects!team_projects_project_id_fkey!inner(status,deleted_at),teams!team_projects_team_id_fkey!inner(id,code,name,status,deleted_at)),employees!team_project_memberships_employee_id_fkey!inner(id,employee_code,full_name,email),roles!team_project_memberships_role_id_fkey!inner(code)',
      )
      .eq('is_active', true)
      .lte('started_at', today)
      .or(`ended_at.is.null,ended_at.gte.${today}`)
      .is('team_projects.ended_at', null)
      .not('team_projects.projects.status', 'in', '(completed,cancelled)')
      .is('team_projects.projects.deleted_at', null)
      .eq('employees.status', 'active')
      .is('employees.deleted_at', null)
      .in('roles.code', ['ARCHITECT', 'SCRUM_MASTER'])
      .order('started_at', { ascending: false })
      .order('id');
  }

  async hasActiveEmployeeRole(
    employeeId: string,
    roleId: string,
  ): Promise<boolean> {
    const today = new Date().toISOString().slice(0, 10);
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('employee_roles')
      .select(
        'employee_id,role_id,started_at,ended_at,is_primary,employees!inner(id)',
      )
      .eq('employee_id', employeeId)
      .lte('started_at', today)
      .or(`ended_at.is.null,ended_at.gte.${today}`)
      .eq('employees.status', 'active')
      .is('employees.deleted_at', null);
    if (error) this.throwDatabaseError('rol vigente del empleado', error);
    const assignments = data ?? [];
    return assignments.some(
      (assignment) =>
        assignment.role_id === roleId &&
        !hasRoleReplacement(assignment, assignments, today),
    );
  }

  async findLeaderCandidates(): Promise<LeaderCandidates> {
    const today = new Date().toISOString().slice(0, 10);
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('employee_roles')
      .select(
        'employee_id,role_id,started_at,ended_at,is_primary,employees!inner(id,employee_code,full_name,email),roles!inner(code)',
      )
      .lte('started_at', today)
      .or(`ended_at.is.null,ended_at.gte.${today}`)
      .eq('employees.status', 'active')
      .is('employees.deleted_at', null);
    if (error) this.throwDatabaseError('candidatos a líderes', error);
    const rows = (data ?? []) as unknown as (LeaderEmployeeRow &
      RoleAssignment)[];
    const candidates = (code: string) =>
      [
        ...new Map(
          rows
            .filter(
              (row) =>
                row.roles.code === code &&
                !hasRoleReplacement(row, rows, today),
            )
            .map((row) => [row.employees.id, this.mapEmployee(row.employees)]),
        ).values(),
      ].sort((a, b) => a.fullName.localeCompare(b.fullName));
    return {
      architects: candidates('ARCHITECT'),
      scrumMasters: candidates('SCRUM_MASTER'),
    };
  }

  async replaceTeamLeader(
    teamId: string,
    roleCode: string,
    employeeId: string | null,
    createdBy: string,
    confirmation?: { expectedLeaderId: string | null },
  ): Promise<ReplaceTeamLeaderResult> {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .rpc(
        confirmation ? 'replace_confirmed_team_leader' : 'replace_team_leader',
        {
          p_team_id: teamId,
          p_role_code: roleCode,
          p_employee_id: employeeId,
          p_created_by: createdBy,
          ...(confirmation
            ? { p_expected_leader_id: confirmation.expectedLeaderId }
            : {}),
        },
      );
    if (error) {
      const leaderError = leaderExceptionFromSupabase(error);
      if (leaderError) throw leaderError;
      this.throwMutationError('líder de equipo', error);
    }
    return data as ReplaceTeamLeaderResult;
  }

  private mapTeamLeaders(rows: LeaderEmployeeRow[]): TeamLeaders {
    const employeeFor = (code: string) => {
      const row = rows.find((row) => row.roles.code === code);
      return row ? this.mapEmployee(row.employees) : null;
    };
    return {
      architect: employeeFor('ARCHITECT'),
      scrumMaster: employeeFor('SCRUM_MASTER'),
    };
  }

  async findTeamOrganization(teamId: string): Promise<TeamOrganization | null> {
    const database = this.supabaseClient.getV2Client();
    const { data: teamRow, error: teamError } = await database
      .from('teams')
      .select('*')
      .eq('id', teamId)
      .is('deleted_at', null)
      .maybeSingle();

    if (teamError) this.throwDatabaseError('team', teamError);
    if (!teamRow) return null;

    const { data: assignmentRows, error: assignmentError } = await database
      .from('team_projects')
      .select('id,project_id,is_primary,started_at,ended_at')
      .eq('team_id', teamId)
      .order('is_primary', { ascending: false });
    if (assignmentError)
      this.throwDatabaseError('team project assignments', assignmentError);

    const assignments = (assignmentRows ?? []) as TeamProjectAssignmentRow[];
    const projectIds = assignments.map((row) => row.project_id);
    if (!projectIds.length)
      return {
        team: this.mapTeam(teamRow),
        assignments: [],
        leaders: { architect: null, scrumMaster: null },
      };

    const { data: projectRows, error: projectsError } = await database
      .from('projects')
      .select('*')
      .in('id', projectIds)
      .is('deleted_at', null);
    if (projectsError) this.throwDatabaseError('projects', projectsError);

    const clientIds = [
      ...new Set((projectRows ?? []).map((row) => row.client_id)),
    ];
    const { data: clientRows, error: clientsError } = await database
      .from('clients')
      .select('*')
      .in('id', clientIds)
      .is('deleted_at', null);
    if (clientsError) this.throwDatabaseError('clients', clientsError);

    const projectsById = new Map(
      (projectRows ?? []).map((row) => [row.id, this.mapProject(row)]),
    );
    const clientsById = new Map(
      (clientRows ?? []).map((row) => [row.id, this.mapClient(row)]),
    );
    const assignmentIds = assignments.map((row) => row.id);
    const { data: memberRows, error: membersError } = await database
      .from('team_project_memberships')
      .select('*')
      .in('team_project_id', assignmentIds)
      .order('started_at', { ascending: false });
    if (membersError)
      this.throwDatabaseError('team project members', membersError);

    const employeeIds = [
      ...new Set((memberRows ?? []).map((row) => row.employee_id)),
    ];
    const roleIds = [...new Set((memberRows ?? []).map((row) => row.role_id))];
    const employeesResult = employeeIds.length
      ? await database
          .from('employees')
          .select('id,employee_code,full_name,email')
          .in('id', employeeIds)
      : { data: [], error: null };
    if (employeesResult.error)
      this.throwDatabaseError('employees', employeesResult.error);
    const rolesResult = roleIds.length
      ? await database.from('roles').select('id,code,name').in('id', roleIds)
      : { data: [], error: null };
    if (rolesResult.error) this.throwDatabaseError('roles', rolesResult.error);
    const employeeRows = (employeesResult.data ?? []) as EmployeeRow[];
    const roleRows = (rolesResult.data ?? []) as RoleRow[];
    const memberships = (memberRows ?? []) as TeamProjectMembershipRow[];
    const employeesById = new Map(
      employeeRows.map((row) => [row.id, row] as const),
    );
    const rolesById = new Map(roleRows.map((row) => [row.id, row] as const));
    const membersByAssignment = new Map<string, TeamProjectMember[]>();
    for (const row of memberships) {
      const employee = employeesById.get(row.employee_id);
      const role = rolesById.get(row.role_id);
      if (!employee || !role) continue;
      const members = membersByAssignment.get(row.team_project_id) ?? [];
      members.push(this.mapTeamProjectMember(row, employee, role));
      membersByAssignment.set(row.team_project_id, members);
    }

    return {
      team: this.mapTeam(teamRow),
      leaders: await this.findTeamLeaders(teamId),
      assignments: assignments.flatMap((assignment) => {
        const project = projectsById.get(assignment.project_id);
        const client = project ? clientsById.get(project.clientId) : null;
        if (!project || !client) return [];
        return [
          {
            id: assignment.id,
            isPrimary: assignment.is_primary,
            startedAt: assignment.started_at,
            endedAt: assignment.ended_at,
            project: { ...project, client },
            members: membersByAssignment.get(assignment.id) ?? [],
          },
        ];
      }),
    };
  }

  async findTeamProjectAssignment(
    teamId: string,
    assignmentId: string,
  ): Promise<TeamProjectAssignmentRow | null> {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('team_projects')
      .select('*')
      .eq('id', assignmentId)
      .eq('team_id', teamId)
      .maybeSingle();
    if (error) this.throwDatabaseError('team project assignment', error);
    return data as TeamProjectAssignmentRow | null;
  }

  async findEmployeeById(employeeId: string): Promise<EmployeeRow | null> {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('employees')
      .select('*')
      .eq('id', employeeId)
      .is('deleted_at', null)
      .maybeSingle();
    if (error) this.throwDatabaseError('employee', error);
    return data as EmployeeRow | null;
  }

  async findRoleById(roleId: string): Promise<RoleRow | null> {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('roles')
      .select('*')
      .eq('id', roleId)
      .maybeSingle();
    if (error) this.throwDatabaseError('role', error);
    return data as RoleRow | null;
  }

  async createTeamProjectMembership(
    input: SaveTeamProjectMembershipData,
  ): Promise<TeamProjectMember> {
    const database = this.supabaseClient.getV2Client();
    const { data, error } = await database
      .from('team_project_memberships')
      .insert({
        team_project_id: input.teamProjectId,
        employee_id: input.employeeId,
        role_id: input.roleId,
        started_at: input.startedAt,
        created_by: input.createdBy,
      })
      .select('*')
      .single();
    if (error) this.throwMutationError('team project membership', error);
    const [employee, role] = await Promise.all([
      this.findEmployeeById(input.employeeId),
      this.findRoleById(input.roleId),
    ]);
    if (!employee || !role) {
      throw new InternalServerErrorException(
        'Could not load the employee or role for the new membership',
      );
    }
    return this.mapTeamProjectMember(
      data as TeamProjectMembershipRow,
      employee,
      role,
    );
  }

  async findTeamProjectMembership(
    assignmentId: string,
    membershipId: string,
  ): Promise<TeamProjectMembershipRow | null> {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('team_project_memberships')
      .select('*')
      .eq('id', membershipId)
      .eq('team_project_id', assignmentId)
      .maybeSingle();
    if (error) this.throwDatabaseError('team project membership', error);
    return data as TeamProjectMembershipRow | null;
  }

  async endTeamProjectMembership(
    membershipId: string,
    endedAt: string,
  ): Promise<void> {
    const { error } = await this.supabaseClient
      .getV2Client()
      .from('team_project_memberships')
      .update({ ended_at: endedAt, is_active: false })
      .eq('id', membershipId);
    if (error) this.throwMutationError('team project membership', error);
  }

  private mapClient(row: any): Client {
    return {
      id: row.id,
      code: row.code,
      name: row.name,
      status: row.status,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      deletedAt: row.deleted_at,
    };
  }

  private mapProject(row: any): Project {
    return {
      id: row.id,
      clientId: row.client_id,
      code: row.code,
      name: row.name,
      description: row.description,
      status: row.status,
      startDate: row.start_date,
      plannedEndDate: row.planned_end_date,
      actualEndDate: row.actual_end_date,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      deletedAt: row.deleted_at,
    };
  }

  private mapTeam(row: any): Team {
    return {
      id: row.id,
      code: row.code,
      name: row.name,
      description: row.description,
      status: row.status,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      deletedAt: row.deleted_at,
    };
  }

  private mapTeamProjectMember(
    row: TeamProjectMembershipRow,
    employee: EmployeeRow,
    role: RoleRow,
  ): TeamProjectMember {
    return {
      id: row.id,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      isActive: row.is_active,
      employee: {
        ...this.mapEmployee(employee),
      },
      role: { id: role.id, code: role.code, name: role.name },
    };
  }

  private mapEmployee(row: EmployeeRow): EmployeeSummary {
    return {
      id: row.id,
      employeeCode: row.employee_code,
      fullName: row.full_name,
      email: row.email,
    };
  }

  private throwDatabaseError(
    resource: string,
    error: { message?: string },
  ): never {
    throw new InternalServerErrorException(
      `Could not read ${resource} from the v2 database: ${error.message || 'unknown error'}`,
    );
  }

  private throwMutationError(
    resource: string,
    error: { code?: string; message?: string },
  ): never {
    if (error.code === '40001') {
      const conflict = teamExceptionFromSupabase(error);
      if (conflict) throw conflict;
    }
    if (error.code === 'P0001') {
      throw new BadRequestException(error.message);
    }
    if (error.code === '23505') {
      throw new ConflictException(
        `A ${resource} with the same unique value already exists`,
      );
    }
    this.throwDatabaseError(resource, error);
  }
}
