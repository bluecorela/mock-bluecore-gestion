import { readSprintPeople } from '../../coverages/coverage-reads';
import {
  sprintErrorException,
  sprintExceptionFromSupabase,
} from '../sprint-error-codes';
import { sprintErrorMessage } from '../sprint-error-message';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type {
  AssigneeCandidate,
  AssigneeIdentity,
  AssigneeTeam,
} from './story-assignee';
import type { StoryLoadItemDto } from './story-load.dto';
import type { LoadStory } from './story-load.planner';
import { SupabaseClient } from '../../supabase/supabase.client';

const sprintJoin = 'sprints!sprint_user_stories_sprint_id_fkey!inner';
const storyColumns =
  'id, code, status, name, story_points, description, estimated_work_days, assigned_employee_id, external_source, external_key, sprint_id, assignee:employees!sprint_user_stories_assigned_employee_id_fkey(id,full_name,email)';
const storyLookupColumns = `${storyColumns}, ${sprintJoin}(id, name, team_id, status, start_date, end_date)`;

interface StoryCodeMatch {
  id: string;
  code: string;
  status: string;
  name: string;
  story_points: number;
  description: string | null;
  estimated_work_days: number | null;
  assigned_employee_id: string | null;
  assignee?: EmployeeRow | null;
  external_source: StoryLoadItemDto['externalSource'] | null;
  external_key: string | null;
  sprint_id: string;
  sprints: {
    id: string;
    name: string;
    team_id: string;
    status: string;
    start_date: string;
    end_date: string;
  };
}
export interface OpenStoryMatch extends StoryCodeMatch {
  sprints: StoryCodeMatch['sprints'] & { teams: { name: string } };
}

export function mapLoadStory(story: StoryCodeMatch): LoadStory {
  return {
    id: story.id,
    code: story.code,
    status: story.status,
    name: story.name,
    storyPoints: Number(story.story_points),
    description: story.description,
    estimatedWorkDays:
      story.estimated_work_days == null
        ? null
        : Number(story.estimated_work_days),
    assignedEmployeeId: story.assigned_employee_id,
    assignedEmployee: story.assignee
      ? employeeIdentity(story.assignee)
      : undefined,
    externalSource: story.external_source ?? null,
    externalKey: story.external_key ?? null,
    sprint: {
      id: story.sprint_id,
      name: story.sprints.name,
      teamId: story.sprints.team_id,
      status: story.sprints.status,
    },
  };
}

interface EmployeeRow {
  id: string;
  full_name: string | null;
  email: string | null;
}
interface MembershipRow {
  employees: EmployeeRow;
  teams: AssigneeTeam;
}

const employeeColumns = 'id,full_name,email';
const employeeIdentity = ({
  id,
  full_name,
  email,
}: EmployeeRow): AssigneeIdentity => ({
  id,
  name: full_name,
  email: email?.trim().toLowerCase() || null,
});

export interface StoryLoadResult {
  created: Array<{ id: string; code: string }>;
  updated: Array<{ id: string; code: string }>;
}

@Injectable()
export class StoryLoadRepository {
  constructor(private readonly supabaseClient: SupabaseClient) {}

  async findStoriesByCodes(codes: string[]): Promise<StoryCodeMatch[]> {
    return this.findStoriesByKeys('code', codes);
  }

  async findStoriesByReferences(
    teamId: string,
    source: NonNullable<StoryLoadItemDto['externalSource']>,
    keys: string[],
  ): Promise<StoryCodeMatch[]> {
    return this.findStoriesByKeys('external_key', keys, { teamId, source });
  }

  private async findStoriesByKeys(
    column: 'code' | 'external_key',
    keys: string[],
    reference?: { teamId: string; source: string },
  ): Promise<StoryCodeMatch[]> {
    const matches: StoryCodeMatch[] = [];
    // Bound the encoded query length for references with long or non-ASCII keys.
    const pageSize = 10;
    for (let offset = 0; offset < keys.length; offset += pageSize) {
      const literals = keys
        .slice(offset, offset + pageSize)
        .map((key) => JSON.stringify(key));
      let query = this.supabaseClient
        .getV2Client()
        .from('sprint_user_stories')
        .select(storyLookupColumns)
        .filter(column, 'in', `(${literals.join(',')})`);
      if (reference)
        query = query
          .eq('sprints.team_id', reference.teamId)
          .eq('external_source', reference.source);
      const { data, error } = await query;
      if (error) translateStoryLoadError(error);
      matches.push(...((data ?? []) as unknown as StoryCodeMatch[]));
    }
    return matches;
  }

  async findAssigneeMembers(
    teamId: string,
    from: string,
    to: string,
  ): Promise<AssigneeIdentity[]> {
    const people = await readSprintPeople(
      this.supabaseClient.getV2Client(),
      teamId,
      from,
      to,
      true,
    );
    return people.map(({ id, name, email, onVacation }) => ({
      id,
      name,
      email: email?.trim().toLowerCase() || null,
      onVacation,
    }));
  }

  async findAssigneeDirectory(): Promise<AssigneeCandidate[]> {
    const database = this.supabaseClient.getV2Client();
    const [employees, memberships, leaders, teams] = await Promise.all([
      this.pages<EmployeeRow>(() =>
        database
          .from('employees')
          .select(employeeColumns)
          .eq('status', 'active')
          .is('deleted_at', null)
          .order('id'),
      ),
      this.findMemberships(),
      this.pages<{ employee_id: string; team_id: string; role_code: string }>(
        () =>
          database
            .from('current_team_leadership')
            .select('employee_id,team_id,role_code')
            .order('started_at', { ascending: false })
            .order('id'),
      ),
      this.pages<AssigneeTeam>(() =>
        database
          .from('teams')
          .select('id,code,name')
          .eq('status', 'active')
          .is('deleted_at', null)
          .order('id'),
      ),
    ]);
    const people = new Map(
      employees.map((employee) => [
        employee.id,
        { ...employeeIdentity(employee), teams: [] as AssigneeTeam[] },
      ]),
    );
    const teamsById = new Map(teams.map((team) => [team.id, team]));
    const addTeam = (employeeId: string, team: AssigneeTeam) => {
      const person = people.get(employeeId);
      if (person && !person.teams.some(({ id }) => id === team.id))
        person.teams.push(team);
    };
    for (const membership of memberships)
      addTeam(membership.employees.id, membership.teams);
    const seenRoles = new Set<string>();
    for (const leader of leaders) {
      const team = teamsById.get(leader.team_id);
      const key = `${leader.team_id}:${leader.role_code}`;
      if (team && !seenRoles.has(key)) {
        seenRoles.add(key);
        addTeam(leader.employee_id, team);
      }
    }
    return [...people.values()].map((person) => ({
      ...person,
      teams: person.teams.sort(
        (a, b) =>
          a.name.localeCompare(b.name, 'es') || a.id.localeCompare(b.id),
      ),
    }));
  }

  private findMemberships(teamId?: string) {
    const today = new Date().toISOString().slice(0, 10);
    return this.pages<MembershipRow>(() => {
      let query = this.supabaseClient
        .getV2Client()
        .from('team_memberships')
        .select(
          `employees!team_memberships_employee_id_fkey!inner(${employeeColumns}),teams!team_memberships_team_id_fkey!inner(id,code,name)`,
        )
        .eq('is_active', true)
        .lte('started_at', today)
        .or(`ended_at.is.null,ended_at.gte.${today}`)
        .eq('employees.status', 'active')
        .is('employees.deleted_at', null)
        .eq('teams.status', 'active')
        .is('teams.deleted_at', null)
        .order('id');
      if (teamId) query = query.eq('team_id', teamId);
      return query;
    });
  }

  private async pages<T>(
    build: () => {
      range(
        from: number,
        to: number,
      ): PromiseLike<{
        data: unknown;
        error: { code?: string; details?: string; message?: string } | null;
      }>;
    },
  ): Promise<T[]> {
    const rows: T[] = [];
    const pageSize = 500;
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await build().range(
        offset,
        offset + pageSize - 1,
      );
      if (error) translateStoryLoadError(error);
      const page = (data ?? []) as T[];
      rows.push(...page);
      if (page.length < pageSize) return rows;
    }
  }

  async findOpenStoriesByCode(
    code: string,
    teamIds: string[] | null,
  ): Promise<OpenStoryMatch[]> {
    if (teamIds?.length === 0) return [];
    let query = this.supabaseClient
      .getV2Client()
      .from('sprint_user_stories')
      .select(
        `${storyColumns}, ${sprintJoin}(id, name, team_id, status, start_date, end_date, teams!sprints_team_id_fkey(name))`,
      )
      .eq('code', code)
      .in('sprints.status', ['planned', 'in_progress']);
    if (teamIds !== null) query = query.in('sprints.team_id', teamIds);
    const { data, error } = await query;
    if (error) translateStoryLoadError(error);
    return (data ?? []) as unknown as OpenStoryMatch[];
  }

  async updateStoryById(
    teamId: string,
    sprintId: string,
    storyId: string,
    payload: Record<string, unknown>,
    confirmationId: string,
    employeeId: string,
  ): Promise<unknown> {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .rpc('update_story_by_id', {
        p_team_id: teamId,
        p_sprint_id: sprintId,
        p_story_id: storyId,
        p_payload: payload,
        p_confirmation_id: confirmationId,
        p_employee_id: employeeId,
      });
    if (error) translateStoryLoadError(error);
    return data;
  }

  async apply(
    teamId: string,
    sprintId: string,
    rows: Record<string, unknown>[],
    confirmationId: string,
    employeeId: string,
  ): Promise<StoryLoadResult> {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .rpc('apply_sprint_story_load', {
        p_team_id: teamId,
        p_sprint_id: sprintId,
        p_stories: rows,
        p_confirmation_id: confirmationId,
        p_employee_id: employeeId,
      });
    if (error) translateStoryLoadError(error);
    return data as StoryLoadResult;
  }
}

export function translateStoryLoadError(error: {
  code?: string;
  details?: string;
  message?: string;
}): never {
  // El responsable pudo salir del equipo entre la revalidación de la API y la RPC.
  if (
    error.code === 'P0001' &&
    (['ASSIGNEE_NOT_IN_TEAM', 'ASSIGNEE_ON_VACATION'].includes(
      error.details ?? '',
    ) ||
      error.message?.startsWith('No se puede actualizar una HU finalizada ('))
  )
    throw sprintErrorException('LOAD_PREVIEW_CHANGED');
  if (error.code === '40001')
    throw new ConflictException({
      code: '40001',
      message:
        'La operación entró en conflicto con otro cambio. Reintenta la operación.',
      statusCode: 409,
    });
  const codedError = sprintExceptionFromSupabase(error);
  if (codedError) throw codedError;
  // Respaldo eliminable cuando la nube tenga la migración 20261118.
  if (error.code === 'P0001') {
    if (
      error.message === 'Esta confirmación ya se usó' ||
      error.message ===
        'La carga cambió desde la vista previa; genera la vista previa de nuevo'
    )
      throw new ConflictException(sprintErrorMessage(error.message));
    if (error.message === 'Sprint no encontrado')
      throw new NotFoundException(sprintErrorMessage(error.message));
    throw new BadRequestException(sprintErrorMessage(error.message));
  }
  if (['22P02', '22003', '23502', '23503', '23514'].includes(error.code ?? ''))
    throw new BadRequestException('Los datos de la carga no son válidos');
  if (['40P01', '55P03'].includes(error.code ?? ''))
    throw new ConflictException(
      'Hay otra operación en curso sobre este sprint; inténtalo de nuevo',
    );
  if (error.code === '23505')
    throw new ConflictException('Conflicto al guardar la carga');
  new Logger(StoryLoadRepository.name).error(
    'Error de acceso a la carga de historias',
    error,
  );
  throw new InternalServerErrorException('No se pudo guardar la carga');
}
