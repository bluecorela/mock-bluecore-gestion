import {
  readDashboardCoveragePeriods,
  readDashboardVacations,
  readSprintPeople,
  vacationContainsPeriod,
} from '../coverages/coverage-reads';
import { panamaDate } from '../coverages/panama-date';
import {
  hasTeamLeaderRole,
  type TeamLeaderRole,
  type TeamLeaders,
} from '../organization/interfaces/organization.interface';
import { POOL_TEAM_CODE } from '../user-admin/user-admin.planner';
import { OrganizationRepository } from '../organization/repositories/organization.repository';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { SupabaseClient } from './supabase.client';
import {
  CreatePersonnelData,
  DashboardMember,
  Team,
  SaveEvaluationRequest,
  MaintenanceStatus,
  SidebarModule,
  Personnel,
  Sprint,
  SprintMember,
  RotationHistory,
  UpdatePersonnelData,
} from './interfaces/supabase-interface';
import {
  CreateCoverageEvaluationDto,
  CreatePerformanceEvaluationDto,
  PerformanceEvaluationAnswersDto,
} from '../performance/dto/performance-evaluation.dto';
import {
  mapEvaluationCoverages,
  readEvaluationCoveragePeriods,
} from './repositories/evaluation-coverages.repository';
import { CreateOtoEvaluationDto } from '../oto/dto/create-oto-evaluation.dto';
import { ForbiddenException } from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/interfaces/auth-user.interface';
import type { CreateTeamDto } from '../teams/dto/create-team.dto';
import { TeamDirectoryRepository } from './repositories/team-directory.repository';
import { NavigationRepository } from './repositories/navigation.repository';
import type { HISTORICAL_ROLE_CODES } from '../auth/auth.constants';
import { sprintExceptionFromSupabase } from '../sprints/sprint-error-codes';
import { MAX_SPRINT_DISPLAY_NUMBER } from '../sprints/sprint-number';

import { leaderExceptionFromSupabase } from '../auth/leader-error-codes';
import { teamExceptionFromSupabase } from '../team-admin/team-error-codes';
import type {
  LeadershipRole,
  LeadershipOptions,
  LeadershipSelection,
  LeadershipDesignation,
} from '../auth/leadership.types';

interface RoleSummaryRow {
  id: string;
  code: string;
  name: string;
}

interface TeamSummaryRow {
  id: string;
  code: string;
  name: string;
}

interface PoolCoverageCycleAssignment {
  evaluation_id: string;
  pool_cycle_id: string;
  pool_cycle_started_at: string;
  pool_cycle_closed_at: string;
}

interface TeamStatusRow extends TeamSummaryRow {
  status: string;
}

interface EmployeeRoleAssignmentRow {
  employee_id: string;
  role_id: string;
}

interface TeamMembershipRow {
  employee_id: string;
  team_id: string;
}

interface PersonnelRow {
  id: string;
  employee_code: string | null;
  full_name: string;
  email: string | null;
  status: string;
}

interface PersonnelProfileCompensation {
  employeeId: string;
  version: string;
  restoreProfile: {
    fullName?: string;
    email?: string | null;
    status?: string;
    terminatedAt?: string | null;
    roleCode?: string | null;
    expectedCurrentRoleCode?: string;
  };
}

interface SprintMetricEmployeeRow {
  id: string;
  employee_code: string | null;
  full_name: string;
  email: string | null;
}

interface SprintMetricRow {
  id: string;
  employee_id: string;
  evaluated_by: string;
  assigned_tasks: number | null;
  delivered_tasks: number | null;
  returned_tasks: number | null;
  code_quality_score: number | null;
  component_1_score: number | null;
  component_2_score: number | null;
  component_3_score: number | null;
  final_score: number | null;
  rating: string | null;
  comments: string | null;
  evaluated_at: string | null;
}

interface SprintRow {
  id: string;
  name: string | null;
  sprint_number: number;
  start_date: string | null;
  end_date: string | null;
  status: Sprint['status'];
}

interface PerformanceAnswerRow {
  evaluation_id: string;
  question_key: string;
  score: number | string;
  comment: string | null;
}

export interface EvaluationMember extends Personnel {
  evaluable: boolean;
  optional: boolean;
  leaderRole: TeamLeaderRole | null;
}

interface PerformanceCycleRow {
  period_start: string;
  period_end: string | null;
  id: string;
  team_id: string;
  enabled_by: string | null;
  status: string;
  created_at: string;
  updated_at: string;
  completed_evaluations: number;
  expected_evaluations: number;
}

interface PerformanceEvaluationRow {
  id: string;
  cycle_id: string;
  counts_toward_cycle: boolean;
  employee_id: string;
  evaluator_id: string;
  evaluation_number: number;
  period: string;
  achievements: string | null;
  growth_potential: string | null;
  additional_observations: string | null;
  feedback_confirmed: boolean;
  evaluated_at: string;
  team_id: string;
  metadata: {
    coverageId?: string;
    coverageTeamId?: string;
    generalPoolAfterClose?: boolean;
    leaderEvaluation?: boolean;
  };
}

interface PerformanceEvaluationSummaryRow {
  id: string;
  employee_id: string;
  evaluator_id: string;
  cycle_id: string;
  evaluated_at: string;
  counts_toward_cycle: boolean;
  coverage_id: string | null;
  coverage_team_id: string | null;
  general_pool_after_close: boolean | null;
  leader_evaluation: boolean | null;
  evaluator: { full_name: string } | null;
  team: TeamSummaryRow;
}

export const OPEN_PERFORMANCE_CYCLE_STATUSES = ['enabled', 'in_progress'];

interface PerformanceProgress {
  evaluatedCount: number;
  totalExpected: number;
  pendingEmployeeIds: string[];
  coverageEvaluationIds: string[];
}

@Injectable()
export class SupabaseDataService {
  constructor(
    private readonly supabaseClient: SupabaseClient,
    private readonly teamDirectory: TeamDirectoryRepository,
    private readonly navigation: NavigationRepository,
    private readonly organization: OrganizationRepository,
  ) {}

  async assertLegacyTeamAccess(
    teamId: string,
    user: AuthenticatedUser,
    {
      leader,
      requireActive = false,
    }: {
      leader?: readonly TeamLeaderRole[];
      requireActive?: boolean;
    } = {},
  ): Promise<TeamLeaders | undefined> {
    if (user.role === 'Admin' && !requireActive) return;
    const query = this.supabaseClient
      .getV2Client()
      .from('teams')
      .select('id,name,status')
      .eq('code', teamId.toLowerCase())
      .is('deleted_at', null);
    if (!requireActive) query.eq('status', 'active');
    const { data, error } = await query.maybeSingle();
    if (error) throw error;
    const team = data as Omit<TeamStatusRow, 'code'> | null;
    let leaders: TeamLeaders | undefined;
    if (user.role !== 'Admin') {
      if (
        !user.employeeId ||
        teamId.toLowerCase() === POOL_TEAM_CODE ||
        !team
      ) {
        throw new ForbiddenException('No tiene acceso a este equipo');
      }
      if (leader) leaders = await this.organization.findTeamLeaders(team.id);
      const allowed = leader
        ? !!leaders && hasTeamLeaderRole(leaders, user.employeeId, leader)
        : await this.organization.isEmployeeInTeam(user.employeeId, team.id);
      if (!allowed)
        throw new ForbiddenException('No tiene acceso a este equipo');
    }
    if (requireActive && team) this.assertTeamActive(team);
    return leaders;
  }

  findLedTeams(employeeId: string | null) {
    return employeeId
      ? this.organization.findLedTeams(employeeId)
      : Promise.resolve([]);
  }

  findTeamLeaders(teamId: string) {
    return this.organization.findTeamLeaders(teamId);
  }

  async findLegacyTeamsForUser(
    user: AuthenticatedUser,
    onlyWithEvaluations = false,
  ): Promise<Team[]> {
    const teams = await this.getTeams(onlyWithEvaluations);
    if (user.role === 'Admin') return teams;
    if (!user.employeeId) return [];
    const allowed = await this.organization.findTeamsForEmployee(
      user.employeeId,
    );
    const codes = new Set(allowed.map((team) => team.code));
    return teams.filter((team) => codes.has(team.id));
  }

  private slug(value: string): string {
    return value
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim()
      .replace(/\s+/g, '-');
  }

  private getSprintNumero(sprintId: string): number {
    const parts = String(sprintId).split('-');
    return parts.length > 1 ? parseInt(parts[1], 10) : 0;
  }

  getTeams(
    onlyWithEvaluations = false,
    includeInactive = onlyWithEvaluations,
  ): Promise<Team[]> {
    return this.teamDirectory.getTeams(onlyWithEvaluations, includeInactive);
  }

  getTeam(teamId: string, includeUuid = false): Promise<Team | null> {
    return this.teamDirectory.getTeam(teamId, includeUuid);
  }

  findTeamByName(name: string): Promise<Team | null> {
    return this.teamDirectory.findTeamByName(name);
  }

  createTeamWithProject(input: CreateTeamDto) {
    return this.teamDirectory.createTeamWithProject(input);
  }

  createTeam(input: CreateTeamDto): Promise<{ id: string; name: string }> {
    return this.teamDirectory.createTeam(input);
  }

  async getPersonnel(): Promise<Personnel[]> {
    return this.getV2Personnel();
  }

  async getPersonnelByEmail(email: string) {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('employees')
      .select('id,email')
      .ilike('email', email)
      .is('deleted_at', null)
      .maybeSingle();
    if (error) throw error;
    if (!data || data.email.toLowerCase() !== email.toLowerCase()) return null;
    return (await this.getV2Personnel([data.id]))[0] ?? null;
  }

  async getPersonnelByAuthUserId(authUserId: string) {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('employees')
      .select('id')
      .eq('auth_user_id', authUserId)
      .is('deleted_at', null)
      .maybeSingle();
    if (error) throw error;
    if (!data) return null;
    return (await this.getV2Personnel([data.id]))[0] ?? null;
  }

  async getPersonnelAuthUserId(personnelId: string): Promise<string | null> {
    const employee = await this.resolveV2Employee(personnelId);
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('employees')
      .select('auth_user_id')
      .eq('id', employee.id)
      .maybeSingle();
    if (error) throw error;
    return data?.auth_user_id ?? null;
  }

  async getPersonnelById(id: string) {
    try {
      const employee = await this.resolveV2Employee(id);
      return (await this.getV2Personnel([employee.id]))[0] ?? null;
    } catch (error: any) {
      if (String(error?.message ?? '').startsWith('Employee not found:'))
        return null;
      throw error;
    }
  }

  async getEmployeeByTeam(teamId: string): Promise<Personnel[]> {
    const team = await this.resolveV2Team(teamId);
    return this.getV2Personnel(await this.getTeamPersonnelIds(team.id));
  }

  private async getTeamPersonnelIds(teamId: string): Promise<string[]> {
    const database = this.supabaseClient.getV2Client();
    const { data: memberships, error } = await database
      .from('team_memberships')
      .select('employee_id')
      .eq('team_id', teamId)
      .eq('is_active', true);
    if (error) throw error;
    const { data: teamProjects, error: projectsError } = await database
      .from('team_projects')
      .select('id')
      .eq('team_id', teamId);
    if (projectsError) throw projectsError;
    const projectIds = (teamProjects ?? []).map((row) => row.id);
    const projectMembers = projectIds.length
      ? await database
          .from('team_project_memberships')
          .select('employee_id')
          .in('team_project_id', projectIds)
          .is('ended_at', null)
      : { data: [], error: null };
    if (projectMembers.error) throw projectMembers.error;
    const employeeIds = [
      ...(memberships ?? []).map((row) => row.employee_id),
      ...(projectMembers.data ?? []).map((row) => row.employee_id),
    ];
    return [...new Set(employeeIds)];
  }

  async getDashboardPersonnel(
    teamId: string,
    sprints: { id: string; from: string | null; to: string | null }[],
  ) {
    const team = await this.resolveV2Team(teamId);
    const db = this.supabaseClient.getV2Client();
    const datedSprints = sprints.filter(({ from, to }) => from && to);
    const from = datedSprints
      .map((sprint) => sprint.from)
      .sort()
      .at(0);
    const to = datedSprints
      .map((sprint) => sprint.to)
      .sort()
      .at(-1);
    const [teamEmployeeIds, coveragePeriods] = await Promise.all([
      this.getTeamPersonnelIds(team.id),
      from && to ? readDashboardCoveragePeriods(db, team.id, from, to) : [],
    ]);
    const employeeIds = [
      ...new Set<string>([
        ...teamEmployeeIds,
        ...coveragePeriods.map((row) => row.employee_id),
      ]),
    ];
    const [personnel, vacations] = await Promise.all([
      this.getV2Personnel(teamEmployeeIds),
      from && to
        ? readDashboardVacations(db, employeeIds, from, to)
        : undefined,
    ]);
    const engineers = personnel
      .filter(({ role, status }) => {
        const name = role?.toLowerCase();
        return (
          status === 'activo' &&
          (name?.includes('ingeniero de software') ||
            name?.includes('ingeniero de qa'))
        );
      })
      .map(({ employeeId }) => employeeId!);
    const metricPeople = new Map<string, Set<string>>();
    for (const { id, from, to } of sprints) {
      const eligible = new Set(engineers);
      if (from && to) {
        for (const coverage of coveragePeriods) {
          if (coverage.start_date <= to && coverage.end_date >= from)
            eligible.add(coverage.employee_id);
        }
        for (const employeeId of eligible) {
          if (vacationContainsPeriod(vacations?.get(employeeId), from, to))
            eligible.delete(employeeId);
        }
      }
      metricPeople.set(id, eligible);
    }
    return { totalMembers: personnel.length, metricPeople };
  }

  async getEffectiveMembers(teamId: string, from: string, to: string) {
    const team = await this.resolveV2Team(teamId);
    const people = await readSprintPeople(
      this.supabaseClient.getV2Client(),
      team.id,
      from,
      to,
      false,
    );
    const eligible = new Map(
      people
        .filter((person) => person.onVacation?.kind !== 'completo')
        .map((person) => [person.id, person]),
    );
    const members = await this.getV2Personnel([...eligible.keys()]);
    return members.flatMap((member) => {
      const person = eligible.get(member.employeeId ?? '');
      return person
        ? [
            {
              ...member,
              employeeId: person.id,
              kind: person.kind,
              evaluable: person.evaluable,
              onVacation: person.onVacation !== null,
            },
          ]
        : [];
    });
  }

  async getEvaluationMembers(teamId: string) {
    return this.findEvaluationMembers(await this.resolveV2Team(teamId));
  }

  private async findEvaluationMembers(
    team: TeamSummaryRow,
    coverageEmployeeIds?: string[],
  ): Promise<EvaluationMember[]> {
    const [employees, leaders] = await Promise.all([
      this.organization.findActiveTeamMemberIds(team.id),
      this.organization.findTeamLeaders(team.id),
    ]);
    const leaderRoles = new Map<string, TeamLeaderRole>();
    if (leaders.scrumMaster)
      leaderRoles.set(leaders.scrumMaster.id, 'SCRUM_MASTER');
    if (leaders.architect) leaderRoles.set(leaders.architect.id, 'ARCHITECT');
    const direct = new Set(employees);
    const members = await this.getV2Personnel(
      coverageEmployeeIds
        ? [...new Set(coverageEmployeeIds)].filter(
            (id) => !direct.has(id) && !leaderRoles.has(id),
          )
        : [...new Set([...employees, ...leaderRoles.keys()])],
    );
    const covered = new Set(coverageEmployeeIds);
    return members.map((member) => {
      const isScrumMaster = member.role === 'Scrum Master';
      const leaderRole = isScrumMaster
        ? 'SCRUM_MASTER'
        : (leaderRoles.get(member.employeeId!) ?? null);
      const eligible =
        member.status === 'activo' &&
        !['Admin', 'Pasante', 'Creador de Bienestar'].includes(
          member.role ?? '',
        );
      const isDirect = direct.has(member.employeeId!);
      const evaluable =
        eligible &&
        isDirect &&
        !leaderRole &&
        (team.code === POOL_TEAM_CODE ||
          ['Arquitecto', 'Ingeniero de Software', 'Ingeniero de QA'].includes(
            member.role ?? '',
          ));
      const optional =
        eligible &&
        !evaluable &&
        (leaderRoles.has(member.employeeId!) ||
          (isDirect && isScrumMaster) ||
          covered.has(member.employeeId!));
      return { ...member, evaluable, optional, leaderRole };
    });
  }

  private assertEvaluationTarget(
    member: EvaluationMember | undefined,
    user: AuthenticatedUser,
    allowOptional: boolean,
  ) {
    if (member?.employeeId && user.employeeId === member.employeeId) {
      throw new BadRequestException('No puedes evaluarte a ti mismo');
    }
    if (!member?.employeeId || (!member.evaluable && !member.optional)) {
      throw new BadRequestException(
        'El integrante indicado no es evaluable en este equipo',
      );
    }
    if (!member.evaluable && !allowOptional) {
      throw new ForbiddenException('Solo un Admin puede evaluar a un líder');
    }
    return {
      employeeId: member.employeeId,
      countsTowardCycle: member.evaluable,
    };
  }

  private async resolveEvaluationTarget(
    team: TeamSummaryRow,
    name: string,
    user: AuthenticatedUser,
  ) {
    const members = await this.findEvaluationMembers(team);
    if (
      user.role !== 'Admin' &&
      (team.code === POOL_TEAM_CODE ||
        !members.some(
          (member) =>
            member.employeeId === user.employeeId &&
            member.leaderRole === 'ARCHITECT',
        ))
    ) {
      throw new ForbiddenException(
        'Solo el Arquitecto designado o un Admin puede evaluar',
      );
    }
    const matches = members.filter(
      (member) => member.name?.toLowerCase() === name.toLowerCase(),
    );
    return {
      ...this.assertEvaluationTarget(
        matches.length === 1 ? matches[0] : undefined,
        user,
        user.role === 'Admin',
      ),
    };
  }

  private evaluationAuthor(user: AuthenticatedUser): string {
    if (!user.employeeId) {
      throw new ForbiddenException(
        'El evaluador no tiene un empleado asociado',
      );
    }
    return user.employeeId;
  }

  private async getV2Personnel(employeeIds?: string[]): Promise<Personnel[]> {
    if (employeeIds && !employeeIds.length) return [];
    const database = this.supabaseClient.getV2Client();
    let employeeQuery = database
      .from('employees')
      .select('*')
      .is('deleted_at', null)
      .order('full_name');
    if (employeeIds) employeeQuery = employeeQuery.in('id', employeeIds);
    const { data: employees, error: employeeError } = await employeeQuery;
    if (employeeError) throw employeeError;
    if (!employees?.length) return [];
    const ids = employees.map((employee) => employee.id);
    const [roleAssignments, memberships, absences] = await Promise.all([
      database
        .from('employee_roles')
        .select('employee_id,role_id,is_primary,started_at')
        .in('employee_id', ids)
        .is('ended_at', null)
        .order('is_primary', { ascending: false })
        .order('started_at', { ascending: false }),
      database
        .from('team_memberships')
        .select('employee_id,team_id,started_at')
        .in('employee_id', ids)
        .eq('is_active', true)
        .order('started_at', { ascending: false }),
      database
        .from('current_absences')
        .select('employee_id')
        .in('employee_id', ids),
    ]);
    if (roleAssignments.error) throw roleAssignments.error;
    if (memberships.error) throw memberships.error;
    if (absences.error) throw absences.error;
    const roleIds = [
      ...new Set((roleAssignments.data ?? []).map((row) => row.role_id)),
    ];
    const teamIds = [
      ...new Set((memberships.data ?? []).map((row) => row.team_id)),
    ];
    const [roles, teams] = await Promise.all([
      roleIds.length
        ? database.from('roles').select('id,code,name').in('id', roleIds)
        : Promise.resolve({ data: [], error: null }),
      teamIds.length
        ? database.from('teams').select('id,code,name').in('id', teamIds)
        : Promise.resolve({ data: [], error: null }),
    ]);
    if (roles.error) throw roles.error;
    if (teams.error) throw teams.error;
    const roleRows = (roles.data ?? []) as RoleSummaryRow[];
    const teamRows = (teams.data ?? []) as TeamSummaryRow[];
    const employeeRoleAssignments = (roleAssignments.data ??
      []) as EmployeeRoleAssignmentRow[];
    const teamMemberships = (memberships.data ?? []) as TeamMembershipRow[];
    const rolesById = new Map(roleRows.map((role) => [role.id, role] as const));
    const teamsById = new Map(teamRows.map((team) => [team.id, team] as const));
    const primaryRoleByEmployee = new Map<string, RoleSummaryRow | undefined>();
    for (const assignment of employeeRoleAssignments) {
      if (!primaryRoleByEmployee.has(assignment.employee_id)) {
        primaryRoleByEmployee.set(
          assignment.employee_id,
          rolesById.get(assignment.role_id),
        );
      }
    }
    const teamsByEmployee = new Map<string, TeamSummaryRow[]>();
    for (const membership of teamMemberships) {
      const team = teamsById.get(membership.team_id);
      if (!team) continue;
      const employeeTeams = teamsByEmployee.get(membership.employee_id) ?? [];
      if (!employeeTeams.some((candidate) => candidate.id === team.id)) {
        employeeTeams.push(team);
        teamsByEmployee.set(membership.employee_id, employeeTeams);
      }
    }
    const vacationingIds = new Set(
      (absences.data ?? []).map((absence) => absence.employee_id),
    );
    // Solo lectura: filas históricas.
    const legacyRoles: Record<string, string> = {
      ADMIN: 'Admin',
      ARCHITECT: 'Arquitecto',
      SCRUM_MASTER: 'Scrum Master',
      SOFTWARE_ENGINEER: 'Ingeniero de Software',
      QA_ENGINEER: 'Ingeniero de QA',
      WELLBEING_CREATOR: 'Creador de Bienestar',
      INTERN: 'Pasante',
    };
    const personnelRows = employees as PersonnelRow[];
    return personnelRows.map((employee) => {
      const role = primaryRoleByEmployee.get(employee.id);
      const employeeTeams = teamsByEmployee.get(employee.id) ?? [];
      const team = employeeTeams[0];
      return {
        id: employee.employee_code ?? employee.id,
        employeeId: employee.id,
        name: employee.full_name,
        role: role ? (legacyRoles[role.code] ?? role.name) : null,
        email: employee.email,
        teamId: team?.code ?? null,
        teamIds: employeeTeams.map((item) => item.code),
        status: employee.status === 'inactive' ? 'inactivo' : 'activo',
        onVacation: vacationingIds.has(employee.id),
        replacementStartSprintId: null,
        team: team
          ? {
              id: team.code,
              path: `teams/${team.code}`,
              referencePath: `teams/${team.code}`,
            }
          : null,
        teams: employeeTeams.map((item) => ({
          id: item.code,
          path: `teams/${item.code}`,
          referencePath: `teams/${item.code}`,
        })),
      };
    });
  }

  async getVacationingPersonnel(): Promise<Personnel[]> {
    const database = this.supabaseClient.getV2Client();
    const { data: absences, error } = await database
      .from('current_absences')
      .select('employee_id,team_id')
      .eq('absence_type', 'vacation');
    if (error) throw error;
    if (!absences?.length) return [];
    const employeeIds = [
      ...new Set(absences.map((absence) => absence.employee_id)),
    ];
    const teamIds = [
      ...new Set(absences.map((absence) => absence.team_id).filter(Boolean)),
    ];
    const [
      { data: employees, error: employeeError },
      { data: teams, error: teamError },
    ] = await Promise.all([
      database
        .from('employees')
        .select('id,employee_code,full_name,email,status')
        .in('id', employeeIds),
      teamIds.length
        ? database.from('teams').select('id,code,name').in('id', teamIds)
        : Promise.resolve({ data: [], error: null }),
    ]);
    if (employeeError) throw employeeError;
    if (teamError) throw teamError;
    const employeesById = new Map(
      (employees ?? []).map((employee) => [employee.id, employee] as const),
    );
    const teamsById = new Map(
      (teams ?? []).map((team) => [team.id, team] as const),
    );
    return absences.flatMap((absence): Personnel[] => {
      const employee = employeesById.get(absence.employee_id);
      if (!employee) return [];
      const team = teamsById.get(absence.team_id);
      return [
        {
          id: employee.employee_code ?? employee.id,
          employeeId: employee.id,
          name: employee.full_name,
          role: null,
          email: employee.email,
          teamId: team?.code ?? null,
          status: employee.status === 'inactive' ? 'inactivo' : 'activo',
          onVacation: true,
          replacementStartSprintId: null,
          team: team
            ? {
                id: team.code,
                path: `teams/${team.code}`,
                referencePath: `teams/${team.code}`,
              }
            : null,
        },
      ];
    });
  }

  async createPersonnel(data: CreatePersonnelData): Promise<{ id: string }> {
    const roleCodes: Record<string, string> = {
      Admin: 'ADMIN',
      Arquitecto: 'ARCHITECT',
      'Scrum Master': 'SCRUM_MASTER',
      'Ingeniero de Software': 'SOFTWARE_ENGINEER',
      'Ingeniero de QA': 'QA_ENGINEER',
    };
    const roleCode = roleCodes[data.role];
    if (!roleCode) throw new Error(`Unsupported personnel role: ${data.role}`);
    const { data: id, error } = await this.supabaseClient
      .getV2Client()
      .rpc('create_employee_with_assignments', {
        p_payload: {
          fullName: data.name,
          email: data.email,
          roleCode,
          teamCode: data.teamId ?? null,
          authUserId: data.authUserId ?? null,
          createdBy: data.createdBy ?? null,
        },
      });
    if (error) throw teamExceptionFromSupabase(error) ?? error;
    return { id: String(id) };
  }

  async updatePersonnel(
    personnelId: string,
    data: UpdatePersonnelData,
    options: { allowHistoricalRoles?: boolean } = {},
  ) {
    const { data: employeeId, error } = await this.supabaseClient
      .getV2Client()
      .rpc('update_employee_with_assignments', {
        p_payload: this.personnelUpdatePayload(
          personnelId,
          data,
          options.allowHistoricalRoles,
        ),
      });
    if (error) throw teamExceptionFromSupabase(error) ?? error;
    return this.getPersonnelById(String(employeeId));
  }

  async changePersonnelRole(
    personnelId: string,
    data: UpdatePersonnelData,
    designate?: LeadershipSelection,
  ) {
    const { data: result, error } = await this.supabaseClient
      .getV2Client()
      .rpc('change_employee_role_with_leadership', {
        p_payload: {
          ...this.personnelUpdatePayload(personnelId, data),
          designate,
        },
      });
    if (error) {
      throw (
        leaderExceptionFromSupabase(error) ??
        teamExceptionFromSupabase(error) ??
        error
      );
    }
    const { employeeId, designation, version, restoreProfile, authProfile } =
      result as PersonnelProfileCompensation & {
        designation: LeadershipDesignation | null;
        authProfile: Pick<Personnel, 'email' | 'name'> & {
          status: NonNullable<Personnel['status']>;
        };
      };
    let personnel: Personnel | null = null;
    try {
      personnel = await this.getPersonnelById(employeeId);
    } catch {
      // La relectura solo completa la respuesta, la RPC ya confirmó el cambio.
    }
    return {
      personnel,
      designation,
      authProfile,
      compensation: { employeeId, version, restoreProfile },
    };
  }

  async restorePersonnelProfile(
    compensation: PersonnelProfileCompensation,
    restoreRole = true,
  ): Promise<void> {
    const { employeeId, version, restoreProfile } = compensation;
    const { roleCode, expectedCurrentRoleCode, ...authFields } = restoreProfile;
    if (
      (!restoreRole || roleCode === undefined) &&
      !Object.keys(authFields).length
    )
      return;

    const { error } = await this.supabaseClient
      .getV2Client()
      .rpc('change_employee_role_with_leadership', {
        p_payload: {
          ...authFields,
          ...(restoreRole && roleCode !== undefined
            ? { roleCode, expectedCurrentRoleCode }
            : {}),
          employeeId,
          expectedVersion: version,
          allowHistoricalRoles: true,
        },
      });
    if (error) {
      throw (
        leaderExceptionFromSupabase(error) ??
        teamExceptionFromSupabase(error) ??
        error
      );
    }
  }

  async findLeadershipOptions(
    personnelId: string,
    role: LeadershipRole | null,
    includeTeam?: string,
  ): Promise<LeadershipOptions | null> {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .rpc('get_employee_leadership_options', {
        p_employee_identifier: personnelId,
        p_role_code:
          role === 'Arquitecto'
            ? 'ARCHITECT'
            : role === 'Scrum Master'
              ? 'SCRUM_MASTER'
              : null,
        p_include_team: includeTeam ?? null,
      });
    if (error)
      throw new BadRequestException(
        'No se pudieron consultar las opciones de designación',
      );
    return data as LeadershipOptions | null;
  }

  private personnelUpdatePayload(
    personnelId: string,
    data: UpdatePersonnelData,
    allowHistoricalRoles = false,
  ) {
    const payload: Record<string, unknown> = { employeeId: personnelId };
    if (data.name !== undefined) payload.fullName = data.name;
    if (data.email !== undefined) payload.email = data.email;
    if (data.status !== undefined)
      payload.status = data.status === 'inactivo' ? 'inactive' : 'active';
    if (data.teamId !== undefined) payload.teamCode = data.teamId;
    if (data.createdBy !== undefined) payload.createdBy = data.createdBy;
    if (data.role !== undefined)
      payload.roleCode = this.personnelRoleCode(
        data.role,
        allowHistoricalRoles,
      );
    return payload;
  }

  private personnelRoleCode(
    role: string,
    allowHistoricalRoles = false,
  ): string {
    const roleCodes: Record<string, string> = {
      Admin: 'ADMIN',
      Arquitecto: 'ARCHITECT',
      'Scrum Master': 'SCRUM_MASTER',
      'Ingeniero de Software': 'SOFTWARE_ENGINEER',
      'Ingeniero de QA': 'QA_ENGINEER',
    };
    // Los roles retirados solo se admiten para restauraciones internas.
    if (allowHistoricalRoles) {
      const historicalRoleCodes: Record<
        string,
        (typeof HISTORICAL_ROLE_CODES)[number]
      > = {
        Pasante: 'INTERN',
        'Creador de Bienestar': 'WELLBEING_CREATOR',
      };
      Object.assign(roleCodes, historicalRoleCodes);
    }
    const roleCode = roleCodes[role];
    if (!roleCode) throw new Error(`Unsupported personnel role: ${role}`);
    return roleCode;
  }

  async linkPersonnelToAuthUser(
    personnelId: string,
    authUserId: string,
  ): Promise<boolean> {
    const employee = await this.resolveV2Employee(personnelId);
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('employees')
      .update({
        auth_user_id: authUserId,
        updated_at: new Date().toISOString(),
      })
      .eq('id', employee.id)
      .is('auth_user_id', null)
      .select('id')
      .maybeSingle();
    if (error) throw error;
    return !!data;
  }

  async getSprintsByTeam(teamId: string): Promise<Sprint[]> {
    const database = this.supabaseClient.getV2Client();
    const team = await this.resolveV2Team(teamId);
    const { data, error } = await database
      .from('sprints')
      .select('*')
      .eq('team_id', team.id)
      .order('start_date', { ascending: true });
    if (error) throw error;
    return ((data ?? []) as SprintRow[]).map((sprint) =>
      this.mapV2Sprint(sprint, team.code),
    );
  }

  async getSprint(teamId: string, sprintId: string): Promise<Sprint | null> {
    const database = this.supabaseClient.getV2Client();
    const team = await this.resolveV2Team(teamId);
    const sprintNumber = this.getSprintNumero(sprintId);
    let query = database.from('sprints').select('*').eq('team_id', team.id);
    const isUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        sprintId,
      );
    if (!isUuid && sprintNumber > MAX_SPRINT_DISPLAY_NUMBER) return null;
    query = isUuid
      ? query.eq('id', sprintId)
      : sprintNumber > 0
        ? query.eq('display_number', sprintNumber)
        : query.eq('name', sprintId);
    const { data, error } = await query.maybeSingle();
    if (error) throw error;
    return data ? this.mapV2Sprint(data as SprintRow, team.code) : null;
  }

  async getMembersBySprint(
    teamId: string,
    sprintId: string,
  ): Promise<SprintMember[]> {
    const database = this.supabaseClient.getV2Client();
    const sprint = await this.getSprint(teamId, sprintId);
    if (!sprint) return [];
    const { data: metrics, error } = await database
      .from('sprint_member_metrics')
      .select('*')
      .eq('sprint_id', sprint.id)
      .order('evaluated_at');
    if (error) throw error;
    if (!metrics?.length) return [];
    const employeeIds = [
      ...new Set(
        metrics
          .flatMap((metric) => [metric.employee_id, metric.evaluated_by])
          .filter(Boolean),
      ),
    ];
    const { data: employees, error: employeeError } = await database
      .from('employees')
      .select('id,employee_code,full_name,email')
      .in('id', employeeIds);
    if (employeeError) throw employeeError;
    const employeeRows = (employees ?? []) as SprintMetricEmployeeRow[];
    const metricRows = metrics as SprintMetricRow[];
    const employeesById = new Map(
      employeeRows.map((employee) => [employee.id, employee]),
    );
    return metricRows.map((metric): SprintMember => {
      const employee = employeesById.get(metric.employee_id);
      const evaluator = employeesById.get(metric.evaluated_by);
      return {
        id: metric.id,
        employeeId: metric.employee_id,
        employeeCode:
          employee?.employee_code ??
          this.slug(employee?.full_name ?? metric.employee_id),
        sprint_id: sprint.id,
        team_id: sprint.team_id,
        name: employee?.full_name ?? '',
        assigned_tasks: metric.assigned_tasks,
        delivered_tasks: metric.delivered_tasks,
        returned_tasks: metric.returned_tasks,
        code_quality: metric.code_quality_score,
        total1: metric.component_1_score,
        total2: metric.component_2_score,
        total3: metric.component_3_score,
        total_final: metric.final_score,
        rating: metric.rating,
        comments: metric.comments,
        evaluated_by: evaluator?.email ?? null,
        evaluation_date: metric.evaluated_at,
      };
    });
  }

  async getDashboardMembers(teamId: string) {
    const team = await this.resolveV2Team(teamId);
    const db = this.supabaseClient.getV2Client();
    const bySprint = new Map<
      string,
      { employeeId: string; member: DashboardMember }[]
    >();
    const pageSize = 500;
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await db
        .from('sprint_member_metrics')
        .select(
          'id,sprint_id,employee_id,component_1_score,component_2_score,component_3_score,final_score,rating,comments,employee:employees!sprint_member_metrics_employee_id_fkey(full_name),sprints!sprint_member_metrics_sprint_id_fkey!inner(team_id)',
        )
        .eq('sprints.team_id', team.id)
        .order('evaluated_at')
        .order('id')
        .range(offset, offset + pageSize - 1);
      if (error) throw error;
      const rows = data ?? [];
      for (const row of rows) {
        const sprintId = String(row.sprint_id);
        const members = bySprint.get(sprintId) ?? [];
        const employee = row.employee as unknown as {
          full_name: string;
        } | null;
        members.push({
          employeeId: row.employee_id,
          member: {
            id: row.id,
            name: employee?.full_name ?? '',
            total1: row.component_1_score,
            total2: row.component_2_score,
            total3: row.component_3_score,
            total_final: row.final_score,
            rating: row.rating,
            comments: row.comments,
          },
        });
        bySprint.set(sprintId, members);
      }
      if (rows.length < pageSize) return bySprint;
    }
  }

  private mapV2Sprint(row: SprintRow, teamCode: string): Sprint {
    return {
      id: row.id,
      code: row.name || `sprint-${row.sprint_number}`,
      sprint_number: row.sprint_number,
      team_id: teamCode,
      start_date: row.start_date,
      end_date: row.end_date,
      sprint_closed: row.status === 'completed',
      status: row.status,
    };
  }

  async getLegacyMembersBySprint(
    teamId: string,
    sprintId: string,
    includeMetrics: boolean,
  ) {
    const members = await this.getMembersBySprint(teamId, sprintId);
    return members.map((member) => ({
      id: member.employeeCode,
      employeeId: member.employeeId,
      name: member.name ?? '',
      ...(includeMetrics
        ? {
            assignedTasks: Number(member.assigned_tasks ?? 0),
            deliveredTasks: Number(member.delivered_tasks ?? 0),
            returnedTasks: Number(member.returned_tasks ?? 0),
            codeQuality: Number(member.code_quality ?? 0),
          }
        : {}),
      total1: member.total1 ?? 0,
      total2: member.total2 ?? 0,
      total3: member.total3 ?? 0,
      total_final: member.total_final ?? 0,
      rating: member.rating ?? '',
      comments: member.comments ?? undefined,
    }));
  }

  async getRotationHistory(
    coverageTeamIds: string[] | null,
  ): Promise<RotationHistory[]> {
    const database = this.supabaseClient.getV2Client();
    const coverageQuery = database
      .from('team_coverage_assignments')
      .select('id,employee_id,team_id,start_date,end_date,cancelled_at');
    const [legacy, absences, coverages] = await Promise.all([
      database
        .from('team_rotation_events')
        .select('*')
        .order('effective_at', { ascending: false }),
      database
        .from('employee_absences')
        .select('id,employee_id,team_id,start_date,end_date,status,updated_at')
        .eq('absence_type', 'vacation')
        .is('replacement_employee_id', null)
        .not('start_date', 'is', null)
        .not('end_date', 'is', null),
      coverageTeamIds === null
        ? coverageQuery
        : coverageTeamIds.length
          ? coverageQuery.in('team_id', coverageTeamIds)
          : { data: [], error: null },
    ]);
    for (const result of [legacy, absences, coverages])
      if (result.error) throw result.error;
    const today = panamaDate();
    const legacyEvents = (legacy.data ?? []).filter((event) => {
      if (coverageTeamIds === null) return true;
      const { event_type: type } = event;
      if (
        type !== 'assignment' &&
        type !== 'unassignment' &&
        type !== 'coverage_cancelled'
      )
        return true;
      const teamId =
        type === 'unassignment' ? event.from_team_id : event.to_team_id;
      return typeof teamId === 'string' && coverageTeamIds.includes(teamId);
    });
    const recordedVacations = new Set<string>();
    for (const event of legacyEvents) {
      if (event.event_type !== 'vacation_start') continue;
      const key = [event.employee_id, event.effective_at.slice(0, 10)];
      recordedVacations.add(JSON.stringify(key));
      recordedVacations.add(JSON.stringify([...key, event.from_team_id]));
    }
    const events = [...legacyEvents];
    for (const a of absences.data ?? []) {
      const cancelled = a.status === 'cancelled';
      const key = [a.employee_id, a.start_date];
      const recorded = recordedVacations.has(
        JSON.stringify(a.team_id ? [...key, a.team_id] : key),
      );
      if (recorded) continue;
      events.push({
        id: `absence:${a.id}`,
        employee_id: a.employee_id,
        from_team_id: a.team_id,
        to_team_id: null,
        effective_at: cancelled ? a.updated_at : a.start_date,
        event_type: cancelled ? 'vacation_cancelled' : 'vacation_start',
      });
      if (!cancelled && a.end_date < today)
        events.push({
          id: `absence:${a.id}:end`,
          employee_id: a.employee_id,
          from_team_id: null,
          to_team_id: a.team_id,
          effective_at: new Date(Date.parse(String(a.end_date)) + 86_400_000)
            .toISOString()
            .slice(0, 10),
          event_type: 'vacation_end',
        });
    }
    for (const c of coverages.data ?? []) {
      events.push({
        id: `coverage:${c.id}`,
        employee_id: c.employee_id,
        from_team_id: null,
        to_team_id: c.team_id,
        effective_at: c.cancelled_at ?? c.start_date,
        event_type: c.cancelled_at ? 'coverage_cancelled' : 'assignment',
      });
      if (!c.cancelled_at && c.end_date < today)
        events.push({
          id: `coverage:${c.id}:end`,
          employee_id: c.employee_id,
          from_team_id: c.team_id,
          to_team_id: null,
          effective_at: c.end_date,
          event_type: 'unassignment',
        });
    }
    events.sort(
      (a, b) =>
        b.effective_at.localeCompare(a.effective_at) ||
        a.id.localeCompare(b.id),
    );
    if (!events?.length) return [];
    const employeeIds = [...new Set(events.map((event) => event.employee_id))];
    const teamIds = [
      ...new Set(
        events
          .flatMap((event) => [event.from_team_id, event.to_team_id])
          .filter(Boolean),
      ),
    ];
    const [
      { data: employees, error: employeeError },
      { data: teams, error: teamError },
    ] = await Promise.all([
      database
        .from('employees')
        .select('id,employee_code,full_name')
        .in('id', employeeIds),
      teamIds.length
        ? database.from('teams').select('id,code,name').in('id', teamIds)
        : { data: [], error: null },
    ]);
    if (employeeError) throw employeeError;
    if (teamError) throw teamError;
    const employeesById = new Map(
      (employees ?? []).map((employee) => [employee.id, employee]),
    );
    const teamsById = new Map(
      ((teams ?? []) as TeamSummaryRow[]).map(
        (team) => [team.id, team] as const,
      ),
    );
    const legacyTypes: Record<string, string> = {
      rotation: 'rotacion',
      vacation_start: 'vacaciones',
      vacation_end: 'reintegracion',
      vacation_cancelled: 'vacaciones-canceladas',
      coverage_cancelled: 'cobertura-cancelada',
      assignment: 'cubriendo-vacaciones',
      unassignment: 'fin-cobertura-vacaciones',
    };
    return events.map((event) => {
      const employee = employeesById.get(event.employee_id);
      const source = teamsById.get(String(event.from_team_id));
      const destination = teamsById.get(String(event.to_team_id));
      return {
        id: event.id,
        date: event.effective_at,
        type: legacyTypes[event.event_type] ?? event.event_type,
        name: employee?.full_name ?? '',
        fromTeam: source?.code ?? null,
        sourceName: source?.name ?? null,
        toTeam: destination?.code ?? null,
        destinationName: destination?.name ?? null,
        personnelId:
          employee?.employee_code ?? employee?.id ?? event.employee_id,
      };
    });
  }

  async manageEmployeeMovement(input: {
    personnelId: string;
    sourceTeamId?: string;
    destinationTeamId?: string;
    createdBy?: string;
  }) {
    const database = this.supabaseClient.getV2Client();
    const employee = await this.resolveV2Employee(input.personnelId);
    const sourceTeam = input.sourceTeamId
      ? await this.resolveV2Team(input.sourceTeamId)
      : null;
    const destinationTeam = input.destinationTeamId
      ? await this.resolveV2Team(input.destinationTeamId)
      : null;
    const { data: movementId, error } = await database.rpc(
      'manage_employee_movement',
      {
        p_action: 'rotate',
        p_employee_id: employee.id,
        p_source_team_id: sourceTeam?.id ?? null,
        p_destination_team_id: destinationTeam?.id ?? null,
        p_replacement_id: null,
        p_created_by: input.createdBy ?? null,
      },
    );
    if (error) throw error;
    return { ok: true, movementId };
  }

  getModulesByRole(role: string): Promise<SidebarModule[]> {
    return this.navigation.getModulesByRole(role);
  }

  getSidebarConfiguration() {
    return this.navigation.getSidebarConfiguration();
  }

  saveSidebarModule(input: object) {
    return this.navigation.saveSidebarModule(input);
  }

  async getMaintenanceStatus(): Promise<MaintenanceStatus> {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('app_settings')
      .select('value')
      .eq('key', 'maintenance')
      .maybeSingle();
    if (error) throw error;
    return { active: Boolean(data?.value?.active ?? false) };
  }

  async getPerformanceConfig() {
    return this.getPublishedEvaluationConfig('performance');
  }

  async savePerformanceConfig(data: Record<string, unknown>) {
    return this.saveEvaluationConfig(
      'performance',
      'Performance Evaluation',
      data,
    );
  }

  async getOtoConfig() {
    return this.getPublishedEvaluationConfig('one_to_one');
  }

  async saveOtoConfig(data: Record<string, unknown>) {
    return this.saveEvaluationConfig(
      'one_to_one',
      'One-to-One Evaluation',
      data,
    );
  }

  private async getPublishedEvaluationConfig(
    type: 'performance' | 'one_to_one',
  ) {
    const database = this.supabaseClient.getV2Client();
    const { data: template, error: templateError } = await database
      .from('evaluation_templates')
      .select('id')
      .eq('type', type)
      .eq('is_active', true)
      .maybeSingle();
    if (templateError) throw templateError;
    if (!template) return null;

    const { data: version, error: versionError } = await database
      .from('evaluation_template_versions')
      .select('configuration')
      .eq('template_id', template.id)
      .not('published_at', 'is', null)
      .order('version', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (versionError) throw versionError;
    return version?.configuration ?? null;
  }

  private async saveEvaluationConfig(
    type: 'performance' | 'one_to_one',
    name: string,
    configuration: Record<string, unknown>,
  ) {
    const database = this.supabaseClient.getV2Client();
    const { data: template, error: templateError } = await database
      .from('evaluation_templates')
      .upsert({ type, name, is_active: true }, { onConflict: 'type,name' })
      .select('id')
      .single();
    if (templateError) throw templateError;

    const { data: latest, error: latestError } = await database
      .from('evaluation_template_versions')
      .select('version,configuration')
      .eq('template_id', template.id)
      .order('version', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (latestError) throw latestError;

    if (
      latest &&
      JSON.stringify(latest.configuration) === JSON.stringify(configuration)
    ) {
      return { ok: true, version: latest.version, created: false };
    }

    const nextVersion = (latest?.version ?? 0) + 1;
    const { error: versionError } = await database
      .from('evaluation_template_versions')
      .insert({
        template_id: template.id,
        version: nextVersion,
        configuration,
        published_at: new Date().toISOString(),
      });
    if (versionError) throw versionError;
    return { ok: true, version: nextVersion, created: true };
  }

  async savePerformanceEvaluation(
    data: CreatePerformanceEvaluationDto,
    user: AuthenticatedUser,
  ) {
    const team = await this.resolveV2Team(data.teamId);
    this.assertTeamActive(team);
    const [reference] = await this.findPerformanceReferenceCycles(team.id);
    const cycle = this.requirePerformanceReference(reference, data.cycleId);

    const target = await this.resolveEvaluationTarget(
      team,
      data.engineerName,
      user,
    );
    const targetWasRequired = target.countsTowardCycle;
    if (cycle.status === 'completed' && targetWasRequired) {
      if (team.code !== POOL_TEAM_CODE) {
        throw new ConflictException('El ciclo de Desempeño ya está cerrado');
      }
      target.countsTowardCycle = false;
    }
    return this.writePerformanceEvaluation(
      data,
      team,
      cycle,
      this.evaluationAuthor(user),
      {
        ...target,
        generalPoolEvaluation:
          team.code === POOL_TEAM_CODE && targetWasRequired,
      },
    );
  }

  private requirePerformanceReference(
    cycle: PerformanceCycleRow | undefined,
    cycleId: string,
  ) {
    if (!cycle) {
      throw new ConflictException(
        'No hay un ciclo de Desempeño habilitado para este equipo',
      );
    }
    if (cycleId.toLowerCase() !== cycle.id) {
      throw new ConflictException(
        'El ciclo de Desempeño ya no es el ciclo de referencia',
      );
    }
    return cycle;
  }

  private coverageWindowStart(previous?: PerformanceCycleRow) {
    if (!previous) return null;
    const createdDate = panamaDate(new Date(previous.created_at));
    return previous.period_start < createdDate
      ? previous.period_start
      : createdDate;
  }

  private async writePerformanceEvaluation(
    data: PerformanceEvaluationAnswersDto,
    team: TeamSummaryRow,
    cycle: PerformanceCycleRow,
    evaluatorId: string,
    target: {
      employeeId: string;
      countsTowardCycle: boolean;
      generalPoolEvaluation?: boolean;
    },
    coverageId?: string,
  ) {
    const { employeeId, countsTowardCycle, generalPoolEvaluation } = target;
    const database = this.supabaseClient.getV2Client();
    const evaluations = (
      await this.getPerformanceCycleEvaluations(cycle.id)
    ).filter((row) => row.employee_id === employeeId);
    const duplicateMessage =
      countsTowardCycle || coverageId || generalPoolEvaluation
        ? 'El integrante ya fue evaluado en este ciclo'
        : 'Ya registraste una evaluación opcional para esta persona en este ciclo';
    if (
      evaluations.some(
        (row) =>
          coverageId ||
          ((!row.metadata?.coverageTeamId || team.code !== POOL_TEAM_CODE) &&
            (generalPoolEvaluation
              ? row.team_id === team.id &&
                (row.counts_toward_cycle ||
                  row.metadata?.generalPoolAfterClose === true)
              : row.metadata?.coverageId ||
                (countsTowardCycle
                  ? row.counts_toward_cycle
                  : !row.counts_toward_cycle &&
                    row.evaluator_id === evaluatorId))),
      )
    ) {
      throw new ConflictException(duplicateMessage);
    }

    let evaluationNumber = data.evaluationNumber;
    if (
      !evaluationNumber ||
      evaluations.some((row) => row.evaluation_number === evaluationNumber)
    ) {
      const { data: previous, error: previousError } = await database
        .from('performance_evaluations')
        .select('evaluation_number')
        .eq('team_id', team.id)
        .eq('employee_id', employeeId)
        .order('evaluation_number', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (previousError) throw previousError;
      evaluationNumber =
        Math.max(
          Number(previous?.evaluation_number ?? 0),
          ...evaluations.map((row) => row.evaluation_number),
        ) + 1;
    }

    const templateVersionId =
      await this.getLatestTemplateVersion('performance');
    const { data: evaluationId, error } = await database.rpc(
      'save_performance_evaluation',
      {
        p_payload: {
          cycleId: cycle.id,
          teamId: team.id,
          employeeId,
          evaluatorId,
          templateVersionId,
          evaluationNumber,
          countsTowardCycle,
          generalPoolEvaluation,
          cycleVersion: cycle.updated_at,
          coverageId,
          period: data.period,
          answers: data.answers,
          achievements: data.achievements,
          growthPotential: data.growthPotential,
          additionalObservations: data.additionalObservations,
          feedbackConfirmed: data.feedbackConfirmed,
        },
      },
    );
    if (error) {
      if (error.code === 'PT403') throw new ForbiddenException(error.message);
      if (error.code === '23505') {
        throw new ConflictException(
          error.details === 'EVALUATION_DUPLICATE'
            ? duplicateMessage
            : 'El número de evaluación ya está en uso en este ciclo. Vuelve a intentarlo.',
        );
      }
      throw teamExceptionFromSupabase(error) ?? error;
    }
    return { ok: true, evaluationId, evaluationNumber };
  }

  async getPoolEvaluationDetails(
    viewer: AuthenticatedUser,
    members: EvaluationMember[],
  ) {
    if (viewer.role !== 'Admin') {
      throw new ForbiddenException(
        'Solo un Admin puede consultar las evaluaciones del Pool',
      );
    }
    const pool = await this.resolveV2Team(POOL_TEAM_CODE);
    const database = this.supabaseClient.getV2Client();
    const [cycle, previous] = await this.findPerformanceReferenceCycles(
      pool.id,
    );
    const [progress, periods] = await Promise.all([
      this.getPerformanceProgress(pool.id, cycle?.id ?? null),
      readEvaluationCoveragePeriods(
        database,
        this.coverageWindowStart(previous),
        panamaDate(),
      ),
    ]);
    const memberIds = new Set(members.map((member) => member.employeeId));
    const [
      coverages,
      coverageEvaluations,
      activeEnablement,
      previousCoverageEvaluations,
    ] = await Promise.all([
      mapEvaluationCoverages(
        database,
        periods.filter((row) => memberIds.has(row.employee_id)),
        (id) => this.findTeamLeaders(id),
      ),
      progress.coverageEvaluationIds.length
        ? this.readPerformanceHistory(
            database
              .from('performance_evaluations')
              .select('*')
              .in('id', progress.coverageEvaluationIds)
              .order('evaluated_at'),
            true,
          )
        : [],
      cycle ? this.mapPerformanceCycleWithAdmin(pool, cycle, progress) : null,
      cycle && previous
        ? this.getPreviousPoolCoverageEvaluations(
            pool.id,
            cycle.id,
            progress.coverageEvaluationIds,
          )
        : [],
    ]);
    return {
      activeEnablement,
      coverages,
      coverageEvaluations,
      previousCoverageEvaluations,
      pendingEmployeeIds: progress.pendingEmployeeIds,
    };
  }

  private async getPreviousPoolCoverageEvaluations(
    poolId: string,
    referenceCycleId: string,
    currentCoverageIds: string[],
  ) {
    const database = this.supabaseClient.getV2Client();
    const { data, error } = await database.rpc(
      'pool_coverage_evaluation_cycles',
      {
        p_team_id: poolId,
      },
    );
    if (error) throw error;
    const currentIds = new Set(currentCoverageIds);
    const assignments = ((data ?? []) as PoolCoverageCycleAssignment[]).filter(
      (row) =>
        row.pool_cycle_id !== referenceCycleId &&
        !currentIds.has(row.evaluation_id),
    );
    const assignmentById = new Map(
      assignments.map((row) => [row.evaluation_id, row]),
    );
    const history: Awaited<
      ReturnType<SupabaseDataService['readPerformanceHistory']>
    > = [];
    // Limita la consulta de respuestas y el tamaño de la lista de UUID en cada petición.
    const pageSize = 50;
    for (let offset = 0; offset < assignments.length; offset += pageSize) {
      const ids = assignments
        .slice(offset, offset + pageSize)
        .map((row) => row.evaluation_id);
      history.push(
        ...(await this.readPerformanceHistory(
          database
            .from('performance_evaluations')
            .select('*')
            .in('id', ids)
            .order('evaluated_at')
            .order('id'),
          true,
        )),
      );
    }
    return history.map((evaluation) => {
      const assignment = assignmentById.get(evaluation.id)!;
      return {
        ...evaluation,
        poolCycleId: assignment.pool_cycle_id,
        poolCycleStartedAt: assignment.pool_cycle_started_at,
        poolCycleClosedAt: assignment.pool_cycle_closed_at,
      };
    });
  }

  private async resolveCoverageEvaluationTeam(teamId: string) {
    const { data: team, error } = await this.supabaseClient
      .getV2Client()
      .from('teams')
      .select('id,code,name,status')
      .eq('id', teamId)
      .is('deleted_at', null)
      .maybeSingle<TeamStatusRow>();
    if (error) throw error;
    if (!team) throw new NotFoundException('No existe el equipo destino');
    if (team.code === POOL_TEAM_CODE)
      throw new BadRequestException(
        'Indica un equipo destino distinto del Pool',
      );
    this.assertTeamActive(team);
    return team;
  }

  async getCoverageEvaluationContext(
    teamId: string,
    viewer: AuthenticatedUser,
  ) {
    const team = await this.resolveCoverageEvaluationTeam(teamId);
    const [cycle, previous] = await this.findPerformanceReferenceCycles(
      team.id,
    );
    const teamInfo = { id: team.id, code: team.code, name: team.name };
    if (!cycle) {
      return {
        team: teamInfo,
        isPool: false,
        activeEnablement: null,
        members: [],
        coverages: [],
        history: [],
      };
    }
    const database = this.supabaseClient.getV2Client();
    const periods = await readEvaluationCoveragePeriods(
      database,
      this.coverageWindowStart(previous),
      panamaDate(),
      team.id,
    );
    const candidates = await this.findEvaluationMembers(
      team,
      periods.map((row) => row.employee_id),
    );
    const members = candidates.filter(
      (member) =>
        member.optional &&
        member.employeeId !== viewer.employeeId &&
        (!member.leaderRole || viewer.role === 'Admin'),
    );
    const memberIds = members.map((member) => member.employeeId!);
    const [activeEnablement, coverages] = await Promise.all([
      this.mapPerformanceCycleWithAdmin(team, cycle),
      mapEvaluationCoverages(
        database,
        periods.filter((row) => memberIds.includes(row.employee_id)),
        (id) => this.findTeamLeaders(id),
      ),
    ]);
    if (!memberIds.length)
      return {
        team: teamInfo,
        isPool: false,
        activeEnablement,
        members: [],
        coverages,
        history: [],
      };

    const summaries = await this.readPerformanceEvaluationSummaries(memberIds);
    const isAdmin = viewer.role === 'Admin';
    const visibleSummaries = summaries.filter((row) => {
      if (!isAdmin && row.leader_evaluation) return false;
      const poolEvaluation =
        row.team.code === POOL_TEAM_CODE && !row.coverage_team_id;
      return (
        row.coverage_id ||
        ((row.team.id === team.id || poolEvaluation) &&
          (isAdmin ||
            row.counts_toward_cycle ||
            (poolEvaluation && row.general_pool_after_close)))
      );
    });

    const historyIds = visibleSummaries
      .filter((row) => isAdmin || row.evaluator_id === viewer.employeeId)
      .map((row) => row.id);
    const history = historyIds.length
      ? await this.readPerformanceHistory(
          database
            .from('performance_evaluations')
            .select('*')
            .in('id', historyIds)
            .order('evaluated_at'),
          true,
        )
      : [];
    return {
      team: teamInfo,
      isPool: false,
      activeEnablement,
      coverages,
      history,
      members: members.map((member) => ({
        ...member,
        evaluatedInCycle: summaries.some(
          (row) =>
            row.employee_id === member.employeeId && row.cycle_id === cycle.id,
        ),
        evaluations: visibleSummaries
          .filter((row) => row.employee_id === member.employeeId)
          .map((row) => this.mapPerformanceEvaluationSummary(row, viewer)),
      })),
    };
  }

  async getPerformanceContextMembers(
    teamId: string,
    viewer: AuthenticatedUser,
  ) {
    const team = await this.resolveV2Team(teamId);
    const members = await this.findEvaluationMembers(team);
    const summaries = await this.readPerformanceEvaluationSummaries(
      members
        .filter((member) => member.evaluable)
        .map((member) => member.employeeId!),
      team.id,
    );
    return members.map((member) => ({
      ...member,
      evaluations: summaries
        .filter(
          (row) =>
            row.employee_id === member.employeeId &&
            (viewer.role === 'Admin' || !row.leader_evaluation),
        )
        .map((row) => this.mapPerformanceEvaluationSummary(row, viewer)),
    }));
  }

  private async readPerformanceEvaluationSummaries(
    memberIds: string[],
    coverageTeamId?: string,
  ) {
    if (!memberIds.length) return [];
    let query = this.supabaseClient
      .getV2Client()
      .from('performance_evaluations')
      .select(
        'id,employee_id,evaluator_id,cycle_id,evaluated_at,counts_toward_cycle,coverage_id:metadata->>coverageId,coverage_team_id:metadata->>coverageTeamId,general_pool_after_close:metadata->generalPoolAfterClose,leader_evaluation:metadata->leaderEvaluation,evaluator:employees!performance_evaluations_evaluator_id_fkey(full_name),team:teams!performance_evaluations_team_id_fkey(id,code,name)',
      )
      .in('employee_id', memberIds);
    if (coverageTeamId)
      query = query
        .eq('team_id', coverageTeamId)
        .not('metadata->>coverageId', 'is', null);
    const { data, error } = await query
      .order('evaluated_at', { ascending: false })
      .returns<PerformanceEvaluationSummaryRow[]>();
    if (error) throw error;
    return data ?? [];
  }

  private mapPerformanceEvaluationSummary(
    row: PerformanceEvaluationSummaryRow,
    viewer: AuthenticatedUser,
  ) {
    return {
      date: row.evaluated_at,
      evaluatorName: row.evaluator?.full_name ?? '',
      team: { id: row.team.id, code: row.team.code, name: row.team.name },
      own: viewer.employeeId === row.evaluator_id,
    };
  }

  async saveCoverageEvaluation(
    teamId: string,
    data: CreateCoverageEvaluationDto,
    user: AuthenticatedUser,
  ) {
    const team = await this.resolveCoverageEvaluationTeam(teamId);
    const [reference, previous] = await this.findPerformanceReferenceCycles(
      team.id,
    );
    const cycle = this.requirePerformanceReference(reference, data.cycleId);
    const periods = await readEvaluationCoveragePeriods(
      this.supabaseClient.getV2Client(),
      this.coverageWindowStart(previous),
      panamaDate(),
      team.id,
      data.employeeId,
    );
    const coverage = periods[periods.length - 1];
    if (!coverage) {
      throw new ForbiddenException(
        'El reemplazo no tiene cobertura elegible en este equipo',
      );
    }
    const [member] = await this.findEvaluationMembers(team, [
      coverage.employee_id,
    ]);
    if (member?.leaderRole && user.role !== 'Admin') {
      throw new ForbiddenException('Solo un Admin puede evaluar a un líder');
    }
    if (
      !member &&
      (await this.getPerformanceCycleEvaluations(cycle.id)).some(
        (row) => row.employee_id === coverage.employee_id,
      )
    ) {
      throw new ConflictException(
        'El integrante ya fue evaluado en este ciclo',
      );
    }
    const target = this.assertEvaluationTarget(member, user, true);
    return this.writePerformanceEvaluation(
      data,
      team,
      cycle,
      this.evaluationAuthor(user),
      target,
      coverage.id,
    );
  }

  private async getPerformanceCycleEvaluations(cycleId: string) {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('performance_evaluations')
      .select(
        'team_id,employee_id,evaluator_id,evaluation_number,counts_toward_cycle,metadata',
      )
      .eq('cycle_id', cycleId);
    if (error) throw error;
    return (data ?? []) as Pick<
      PerformanceEvaluationRow,
      | 'team_id'
      | 'employee_id'
      | 'evaluator_id'
      | 'evaluation_number'
      | 'counts_toward_cycle'
      | 'metadata'
    >[];
  }

  async getPerformanceHistory(
    teamId: string,
    includeCycleId = false,
    viewer?: AuthenticatedUser,
  ) {
    const database = this.supabaseClient.getV2Client();
    const team = await this.resolveV2Team(teamId);
    let query = database
      .from('performance_evaluations')
      .select('*')
      .eq('team_id', team.id);
    if (viewer?.role !== 'Admin') {
      const evaluatorId = viewer?.employeeId;
      const regular =
        'and(counts_toward_cycle.eq.true,metadata->>coverageId.is.null)';
      // Quien evaluó a un reemplazo conserva su lectura aunque la cobertura termine.
      query = evaluatorId
        ? query.or(
            `${regular},and(metadata->>coverageId.not.is.null,evaluator_id.eq.${evaluatorId})`,
          )
        : query
            .eq('counts_toward_cycle', true)
            .is('metadata->>coverageId', null);
    }
    return this.readPerformanceHistory(
      query.order('evaluated_at'),
      includeCycleId,
      team,
    );
  }

  private async readPerformanceHistory(
    query: PromiseLike<{ data: unknown; error: unknown }>,
    includeCycleId: boolean,
    team?: TeamSummaryRow,
  ) {
    const database = this.supabaseClient.getV2Client();
    const { data, error } = await query;
    const evaluations = data as PerformanceEvaluationRow[] | null;
    if (error) throw error;
    if (!evaluations?.length) return [];

    const employeeIds = [
      ...new Set(
        evaluations.flatMap((row) => [row.employee_id, row.evaluator_id]),
      ),
    ];
    const evaluationIds = evaluations.map((row) => row.id);
    const [
      { data: employees, error: employeeError },
      { data: answers, error: answerError },
      { data: teams, error: teamError },
    ] = await Promise.all([
      database.from('employees').select('id,full_name').in('id', employeeIds),
      database
        .from('performance_answers')
        .select('*')
        .in('evaluation_id', evaluationIds),
      team
        ? Promise.resolve({ data: [team], error: null })
        : database
            .from('teams')
            .select('id,code,name')
            .in('id', [...new Set(evaluations.map((row) => row.team_id))]),
    ]);
    if (teamError) throw teamError;
    const teamsById = new Map(
      (teams ?? []).map(
        ({ id, code, name }) => [id, { id, code, name }] as const,
      ),
    );

    if (employeeError) throw employeeError;
    if (answerError) throw answerError;
    const names = new Map(
      (employees ?? []).map((row) => [row.id, row.full_name]),
    );
    const answersByEvaluation = new Map<
      string,
      Record<string, { score: number; comment: string }>
    >();
    const answerRows = (answers ?? []) as PerformanceAnswerRow[];
    for (const answer of answerRows) {
      const current = answersByEvaluation.get(answer.evaluation_id) ?? {};
      current[answer.question_key] = {
        score: Number(answer.score),
        comment: answer.comment ?? '',
      };
      answersByEvaluation.set(answer.evaluation_id, current);
    }
    return evaluations.map((row) => ({
      id: row.id,
      ...(includeCycleId ? { cycleId: row.cycle_id } : {}),
      teamId: team?.code ?? teamsById.get(row.team_id)?.code ?? row.team_id,
      ...(row.metadata?.coverageId
        ? {
            coverageId: row.metadata.coverageId,
            coverageTeam: teamsById.get(row.team_id) ?? null,
          }
        : {}),
      employeeId: row.employee_id,
      evaluationNumber: row.evaluation_number,
      countsTowardCycle: row.counts_toward_cycle,
      engineerName: names.get(row.employee_id) ?? '',
      evaluatorName: names.get(row.evaluator_id) ?? '',
      period: row.period,
      answers: answersByEvaluation.get(row.id) ?? {},
      achievements: row.achievements,
      growthPotential: row.growth_potential,
      additionalObservations: row.additional_observations,
      feedbackConfirmed: row.feedback_confirmed,
      date: row.evaluated_at,
    }));
  }

  async saveOtoEvaluation(
    data: CreateOtoEvaluationDto,
    user: AuthenticatedUser,
  ) {
    const database = this.supabaseClient.getV2Client();
    const team = await this.resolveV2Team(data.teamId);
    this.assertTeamActive(team);
    const { employeeId, countsTowardCycle } =
      await this.resolveEvaluationTarget(team, data.engineerName, user);
    const evaluatorId = this.evaluationAuthor(user);
    const onDemand = team.code === POOL_TEAM_CODE || !countsTowardCycle;
    if (data.onDemand !== undefined && data.onDemand !== onDemand) {
      throw new ConflictException({
        statusCode: 409,
        code: 'EVALUATION_KIND_CHANGED',
        message:
          'Cambió el tipo de sesión de esta persona. No se guardó nada y se actualizaron los datos.',
      });
    }
    if (
      !onDemand &&
      (!data.summary ||
        typeof data.summary !== 'object' ||
        Array.isArray(data.summary))
    ) {
      throw new BadRequestException('El resumen de métricas es obligatorio');
    }

    const templateVersionId = await this.getLatestTemplateVersion('one_to_one');
    const range = onDemand
      ? null
      : await this.resolveOtoSprintRange(team.id, data);

    let evaluationNumber = data.evaluationNumber;
    if (!evaluationNumber) {
      const { data: previous, error: previousError } = await database
        .from('one_to_one_sessions')
        .select('evaluation_number')
        .eq('team_id', team.id)
        .eq('employee_id', employeeId)
        .eq('counts_toward_cycle', countsTowardCycle)
        .order('evaluation_number', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (previousError) throw previousError;
      evaluationNumber = (previous?.evaluation_number ?? 0) + 1;
    }

    const { data: session, error } = await database
      .from('one_to_one_sessions')
      .insert({
        team_id: team.id,
        employee_id: employeeId,
        evaluator_id: evaluatorId,
        counts_toward_cycle: countsTowardCycle,
        template_version_id: templateVersionId,
        sprint_from_id: range?.firstId ?? null,
        sprint_to_id: range?.lastId ?? null,
        evaluation_number: evaluationNumber,
        period: data.period,
        summary: onDemand ? {} : data.summary,
        final_synthesis: data.finalSummary,
        reflection_answers: data.reflectionQuestions,
        soft_skill_answers: data.softSkills,
      })
      .select('id')
      .single();
    if (error?.code === '23505') {
      throw new ConflictException(
        'El número de sesión de One to One ya está en uso para este integrante',
      );
    }
    if (error) throw teamExceptionFromSupabase(error) ?? error;
    return { ok: true, sessionId: session.id, evaluationNumber };
  }

  private async resolveOtoSprintRange(
    teamId: string,
    data: CreateOtoEvaluationDto,
  ) {
    const checkBlock = data.onDemand === false;
    const numbers = [...data.period.matchAll(/Sprint\s+(\d+)/gi)].map((match) =>
      Number(match[1]),
    );
    if (!checkBlock && numbers.length < 2) return null;
    const [first, last] = numbers;
    const maxInternalSprintNumber = 2_147_483_647;
    const invalidRange = () =>
      new BadRequestException('No se encontró el rango de sprints indicado');
    if (
      checkBlock &&
      (!first ||
        !last ||
        data.period !== `Sprint ${first} al Sprint ${last}` ||
        first > maxInternalSprintNumber ||
        last > maxInternalSprintNumber)
    ) {
      throw invalidRange();
    }

    const query = this.supabaseClient
      .getV2Client()
      .from('sprints')
      .select('id,sprint_number')
      .eq('team_id', teamId);
    const blockStart = Math.floor((first - 1) / 4) * 4 + 1;
    const { data: sprints, error } = await (checkBlock
      ? query
          .gte('sprint_number', blockStart)
          .lte(
            'sprint_number',
            Math.min(blockStart + 3, maxInternalSprintNumber),
          )
      : query.in('sprint_number', [first, last]));
    if (error) throw error;
    const sprintByNumber = new Map(
      (sprints ?? []).map((sprint) => [sprint.sprint_number, sprint.id]),
    );
    const firstId = sprintByNumber.get(first);
    const lastId = sprintByNumber.get(last);
    if (
      !firstId ||
      !lastId ||
      (checkBlock &&
        [...sprintByNumber.keys()].some(
          (number) => number < first || number > last,
        ))
    ) {
      throw invalidRange();
    }
    return { firstId, lastId };
  }

  async getOtoHistory(teamId: string, viewer?: AuthenticatedUser) {
    const database = this.supabaseClient.getV2Client();
    const team = await this.resolveV2Team(teamId);
    const query = database
      .from('one_to_one_sessions')
      .select('*')
      .eq('team_id', team.id);
    if (viewer?.role !== 'Admin') query.eq('counts_toward_cycle', true);
    const { data: sessions, error } = await query.order('evaluated_at', {
      ascending: true,
    });
    if (error) throw error;
    if (!sessions?.length) return [];
    const employeeIds = [
      ...new Set(
        sessions.flatMap((row) => [row.employee_id, row.evaluator_id]),
      ),
    ];
    const { data: employees, error: employeeError } = await database
      .from('employees')
      .select('id,full_name')
      .in('id', employeeIds);
    if (employeeError) throw employeeError;
    const names = new Map(
      (employees ?? []).map((row) => [row.id, row.full_name]),
    );

    return sessions.map((row) => ({
      id: row.id,
      teamId: team.code,
      employeeId: row.employee_id,
      evaluationNumber: row.evaluation_number,
      countsTowardCycle: row.counts_toward_cycle,
      engineerName: names.get(row.employee_id) ?? '',
      evaluatorName: names.get(row.evaluator_id) ?? '',
      period: row.period,
      summary: row.summary,
      finalSummary: row.final_synthesis,
      reflectionQuestions: row.reflection_answers,
      softSkills: row.soft_skill_answers,
      date: row.evaluated_at,
    }));
  }

  private async resolveV2Team(teamIdOrName: string): Promise<TeamStatusRow> {
    const database = this.supabaseClient.getV2Client();
    for (const column of ['code', 'name'] as const) {
      const { data, error } = await database
        .from('teams')
        .select('id,code,name,status')
        .eq(
          column,
          column === 'code' ? teamIdOrName.toLowerCase() : teamIdOrName,
        )
        .is('deleted_at', null)
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      if (data) return data as TeamStatusRow;
    }
    throw new NotFoundException(`No existe el equipo ${teamIdOrName}`);
  }

  private assertTeamActive(team: Pick<TeamStatusRow, 'name' | 'status'>): void {
    if (team.status === 'inactive') {
      throw new ConflictException({
        code: 'TEAM_INACTIVE',
        message: `El equipo ${team.name} está inactivo`,
        statusCode: 409,
      });
    }
  }

  private async resolveV2EmployeeByName(fullName: string) {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('employees')
      .select('id,full_name')
      .ilike('full_name', fullName)
      .is('deleted_at', null)
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    if (!data || data.full_name.toLowerCase() !== fullName.toLowerCase())
      throw new Error(`Employee not found: ${fullName}`);
    return data;
  }

  private async resolveV2Employee(identifier: string) {
    const database = this.supabaseClient.getV2Client();
    const isUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        identifier,
      );
    const query = database
      .from('employees')
      .select('id,employee_code,full_name')
      .is('deleted_at', null)
      .limit(1);
    const { data, error } = isUuid
      ? await query.eq('id', identifier).maybeSingle()
      : await query.eq('employee_code', identifier).maybeSingle();
    if (error) throw error;
    if (!data) throw new Error(`Employee not found: ${identifier}`);
    return data;
  }

  private async getLatestTemplateVersion(type: 'performance' | 'one_to_one') {
    const database = this.supabaseClient.getV2Client();
    const { data: template, error: templateError } = await database
      .from('evaluation_templates')
      .select('id')
      .eq('type', type)
      .eq('is_active', true)
      .maybeSingle();
    if (templateError) throw templateError;
    if (!template)
      throw new Error(`Active evaluation template not found: ${type}`);
    const { data: version, error: versionError } = await database
      .from('evaluation_template_versions')
      .select('id')
      .eq('template_id', template.id)
      .not('published_at', 'is', null)
      .order('version', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (versionError) throw versionError;
    if (!version)
      throw new Error(
        `Published evaluation template version not found: ${type}`,
      );
    return version.id;
  }

  async enablePerformance(
    teamId: string,
    user: AuthenticatedUser,
    confirmNew = false,
    cycleId?: string,
  ) {
    if (confirmNew && !cycleId)
      throw new BadRequestException('cycleId es obligatorio al confirmar');
    const team = await this.resolveV2Team(teamId);
    this.assertTeamActive(team);
    const [reference] = cycleId
      ? []
      : await this.findPerformanceReferenceCycles(team.id);
    if (reference && !confirmNew)
      return this.mapPerformanceCycleWithAdmin(team, reference);
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .rpc('enable_performance_cycle', {
        p_team_id: team.id,
        p_admin_id: this.evaluationAuthor(user),
        p_reference_id: cycleId ?? null,
        p_confirm_new: confirmNew,
      });
    if (error) {
      if (error.code === 'PT403') throw new ForbiddenException(error.message);
      throw teamExceptionFromSupabase(error) ?? error;
    }
    return data
      ? this.mapPerformanceCycleWithAdmin(team, data as PerformanceCycleRow)
      : null;
  }

  async getPerformanceEnablements(teamId?: string, includeCycleStatus = false) {
    const database = this.supabaseClient.getV2Client();
    const selectedTeam = teamId ? await this.resolveV2Team(teamId) : null;
    let query = database
      .from('performance_cycles')
      .select('*')
      .order('created_at', { ascending: false })
      .order('id', { ascending: false });
    if (selectedTeam) query = query.eq('team_id', selectedTeam.id);
    const { data: cycles, error } = await query;
    if (error) throw error;
    if (!cycles?.length) return [];

    const teamIds = [...new Set(cycles.map((cycle) => cycle.team_id))];
    const adminIds = [
      ...new Set(cycles.map((cycle) => cycle.enabled_by).filter(Boolean)),
    ];
    const [
      { data: teams, error: teamError },
      { data: administrators, error: adminError },
    ] = await Promise.all([
      database
        .from('teams')
        .select('id,code,name')
        .in('id', teamIds)
        .returns<TeamSummaryRow[]>(),
      adminIds.length
        ? database.from('employees').select('id,full_name').in('id', adminIds)
        : Promise.resolve({ data: [], error: null }),
    ]);
    if (teamError) throw teamError;
    if (adminError) throw adminError;
    const teamsById = new Map((teams ?? []).map((team) => [team.id, team]));
    const adminsById = new Map(
      ((administrators ?? []) as { id: string; full_name: string }[]).map(
        (employee) => [employee.id, employee] as const,
      ),
    );
    const referenceIds = new Map<string, string>();
    return Promise.all(
      (cycles as PerformanceCycleRow[]).map(async (cycle) => {
        const team = teamsById.get(cycle.team_id);
        if (
          !referenceIds.has(cycle.team_id) &&
          !['draft', 'cancelled'].includes(cycle.status)
        ) {
          referenceIds.set(cycle.team_id, cycle.id);
        }
        const progress =
          referenceIds.get(cycle.team_id) === cycle.id
            ? await this.getReferenceProgress(cycle, team?.code)
            : undefined;
        return {
          ...this.mapV2Enablement(
            cycle,
            team,
            cycle.enabled_by ? adminsById.get(cycle.enabled_by) : undefined,
            progress,
          ),
          ...(includeCycleStatus ? { cycleStatus: cycle.status } : {}),
        };
      }),
    );
  }

  async getActiveEnablement(teamId: string) {
    const team = await this.resolveV2Team(teamId);
    const [cycle] = await this.findPerformanceReferenceCycles(team.id);
    return cycle ? this.mapPerformanceCycleWithAdmin(team, cycle) : null;
  }

  private async findPerformanceReferenceCycles(teamId: string) {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .rpc('performance_reference_cycles', { p_team_id: teamId });
    if (error) throw error;
    return (data ?? []) as PerformanceCycleRow[];
  }

  private async getPerformanceProgress(
    teamId: string,
    cycleId: string | null,
  ): Promise<PerformanceProgress> {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .rpc('performance_cycle_progress', {
        p_team_id: teamId,
        p_cycle_id: cycleId,
      });
    if (error) throw error;
    return data as PerformanceProgress;
  }

  async getPerformanceProgressForTeam(teamCode: string) {
    const team = await this.resolveV2Team(teamCode);
    return this.getPerformanceProgress(team.id, null);
  }

  private getReferenceProgress(cycle: PerformanceCycleRow, teamCode?: string) {
    if (
      teamCode === POOL_TEAM_CODE ||
      OPEN_PERFORMANCE_CYCLE_STATUSES.includes(cycle.status)
    ) {
      return this.getPerformanceProgress(cycle.team_id, cycle.id);
    }
  }

  private async mapPerformanceCycleWithAdmin(
    team: TeamSummaryRow,
    cycle: PerformanceCycleRow,
    progress?: PerformanceProgress,
  ) {
    const administrator = cycle.enabled_by
      ? await this.supabaseClient
          .getV2Client()
          .from('employees')
          .select('id,full_name')
          .eq('id', cycle.enabled_by)
          .maybeSingle()
      : { data: null, error: null };
    if (administrator.error) throw administrator.error;
    return this.mapV2Enablement(
      cycle,
      team,
      administrator.data,
      progress ?? (await this.getReferenceProgress(cycle, team.code)),
    );
  }

  private mapV2Enablement(
    row: PerformanceCycleRow,
    team: Pick<TeamSummaryRow, 'code' | 'name'> | undefined,
    administrator: { full_name: string } | null | undefined,
    progress?: PerformanceProgress,
  ) {
    const status: Record<string, string> = {
      draft: 'Pendiente',
      enabled: 'Pendiente',
      in_progress: 'En proceso',
      completed: 'Completado',
      cancelled: 'Cancelado',
    };
    return {
      id: row.id,
      teamId: team?.code ?? row.team_id,
      teamName: team?.name ?? row.team_id,
      adminName: administrator?.full_name ?? '',
      enabledAt: row.created_at,
      status: status[row.status] ?? row.status,
      evaluatedCount: progress?.evaluatedCount ?? row.completed_evaluations,
      totalExpected: progress?.totalExpected ?? row.expected_evaluations,
      pendingEmployeeIds: progress?.pendingEmployeeIds ?? [],
      lastUpdate: row.updated_at,
    };
  }

  async getMetrics(teamId: string, sprintId: string) {
    const members = await this.getMembersBySprint(teamId, sprintId);
    const sprint = await this.getSprint(teamId, sprintId);

    const summary = members
      .filter((member) => member.rating !== 'Arquitecto')
      .map((member) => ({
        name: member.name,
        total1: member.total1,
        total2: member.total2,
        total3: member.total3,
        totalFinal: `${member.total_final}% (${member.rating})`,
        comments: member.comments ?? '—',
      }));

    return {
      startDate: sprint?.start_date ? this.formatDate(sprint.start_date) : '',
      endDate: sprint?.end_date ? this.formatDate(sprint.end_date) : '',
      summary,
    };
  }

  private formatDate(dateValue: string): string {
    const dateOnly = dateValue.slice(0, 10);
    return new Date(`${dateOnly}T00:00:00.000Z`).toLocaleDateString('es-ES', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
  }

  async getSprintEvaluationStatus(teamId: string, specificSprintId?: string) {
    const sprints = await this.getSprintsByTeam(teamId);
    const activeSprint = specificSprintId
      ? sprints.find((s) => s.code === specificSprintId)
      : (sprints.find((s) => s.status === 'in_progress') ??
        sprints
          .filter((s) => s.sprint_closed !== true)
          .sort((a, b) => a.sprint_number - b.sprint_number)[0]);

    const maxSprintNum = sprints.reduce(
      (max, sprint) => Math.max(max, this.getSprintNumero(sprint.code)),
      0,
    );
    const sprintNumber = activeSprint
      ? this.getSprintNumero(activeSprint.code)
      : maxSprintNum + 1;
    if (!activeSprint && sprintNumber > MAX_SPRINT_DISPLAY_NUMBER) {
      return {
        sprintId: null,
        sprintNumber: null,
        teamMembers: [],
        dates: { startDate: '', endDate: '' },
        datesSaved: false,
        sprintClosed: false,
      };
    }

    const sprintId = activeSprint?.code ?? `sprint-${sprintNumber}`;
    const rawEvaluatedMembers = activeSprint
      ? await this.getMembersBySprint(teamId, activeSprint.id)
      : [];
    const dates = { startDate: '', endDate: '' };
    if (activeSprint) {
      dates.startDate = activeSprint.start_date
        ? activeSprint.start_date.split('T')[0]
        : '';
      dates.endDate = activeSprint.end_date
        ? activeSprint.end_date.split('T')[0]
        : '';
    } else {
      const hoy = new Date();
      const diaSemana = hoy.getDay();
      const lunes = new Date(hoy);
      lunes.setDate(hoy.getDate() - (diaSemana === 0 ? 6 : diaSemana - 1));
      const viernes = new Date(lunes);
      viernes.setDate(lunes.getDate() + 4);
      dates.startDate = lunes.toISOString().split('T')[0];
      dates.endDate = viernes.toISOString().split('T')[0];
    }

    const evaluatedIds = new Set(
      rawEvaluatedMembers.map(({ employeeId }) => employeeId),
    );
    const members = await this.getEffectiveMembers(
      teamId,
      dates.startDate,
      dates.endDate,
    );
    const teamMembers = members
      .filter(
        (person) =>
          person.evaluable && !evaluatedIds.has(person.employeeId ?? ''),
      )
      .map(({ name, role, onVacation, replacementStartSprintId }) => ({
        name,
        role,
        onVacation,
        replacementStartSprintId: replacementStartSprintId ?? null,
      }));

    return {
      sprintId,
      sprintNumber,
      teamMembers,
      dates,
      datesSaved: !!activeSprint,
      sprintClosed: activeSprint ? activeSprint.sprint_closed === true : false,
    };
  }

  async saveEvaluation(
    data: SaveEvaluationRequest,
    expectedSprintId: string | null,
  ) {
    const engineerName = data.engineer.split(' – ')[0];
    const displayNumber = this.getSprintNumero(data.sprintId);
    if (
      !Number.isInteger(displayNumber) ||
      displayNumber < 1 ||
      displayNumber > MAX_SPRINT_DISPLAY_NUMBER
    ) {
      throw new BadRequestException(
        `El número de sprint debe ser un entero entre 1 y ${MAX_SPRINT_DISPLAY_NUMBER}`,
      );
    }
    const { data: result, error } = await this.supabaseClient
      .getV2Client()
      .rpc('save_sprint_evaluation', {
        p_payload: {
          teamCode: data.teamId,
          sprintId: data.sprintId,
          sprintNumber: displayNumber,
          expectedSprintId,
          startDate: data.startDate,
          endDate: data.endDate,
          employeeName: engineerName,
          employeeId: data.employeeId,
          evaluatorEmail: data.evaluatorEmail,
          metrics: data.metrics ?? {},
          finalScore: data.finalScore,
          ratingLabel: data.ratingLabel,
          comments: data.comments ?? null,
        },
      });
    if (error) throw sprintExceptionFromSupabase(error) ?? error;
    const nextState = await this.getSprintEvaluationStatus(data.teamId);
    return {
      ok: true,
      sprintClosed: result?.sprintClosed === true,
      evaluatedMembers: result?.evaluatedMembers ?? 0,
      expectedMembers: result?.expectedMembers ?? 0,
      nextState,
    };
  }
}
