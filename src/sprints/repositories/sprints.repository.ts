import {
  readCoverageWarnings,
  readSprintPeople,
} from '../../coverages/coverage-reads';
import {
  sprintErrorException,
  sprintExceptionFromSupabase,
} from '../sprint-error-codes';
import { sprintErrorMessage } from '../sprint-error-message';
import { translateStoryLoadError } from '../load/story-load.repository';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  InternalServerErrorException,
} from '@nestjs/common';
import { SupabaseClient } from '../../supabase/supabase.client';
import {
  mapDashboard,
  mapSprint,
  mapTeamInitiative,
} from '../mappers/sprint.mapper';
import type { SprintStatus } from '../interfaces/sprint.interface';
import { MAX_SPRINT_DISPLAY_NUMBER } from '../sprint-number';

@Injectable()
export class SprintsRepository {
  constructor(private readonly supabaseClient: SupabaseClient) {}

  async findByTeam(teamId: string, status?: SprintStatus) {
    const resolvedTeamId = await this.resolveTeamId(teamId);
    if (!resolvedTeamId) return [];
    let query = this.supabaseClient
      .getV2Client()
      .from('sprints')
      .select('*')
      .eq('team_id', resolvedTeamId)
      .order('created_at', { ascending: false });
    if (status) query = query.eq('status', status);
    const { data, error } = await query;
    if (error) this.fail('sprints', error);
    return (data ?? []).map((row) => mapSprint(row));
  }

  async nextDisplayNumber(teamId: string): Promise<number | null> {
    const resolvedTeamId = await this.resolveTeamId(teamId);
    if (!resolvedTeamId) return 1;
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('sprints')
      .select('display_number')
      .eq('team_id', resolvedTeamId)
      .order('display_number', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) this.fail('número de sprint', error);
    const nextNumber = (data?.display_number ?? 0) + 1;
    return nextNumber <= MAX_SPRINT_DISPLAY_NUMBER ? nextNumber : null;
  }

  async hasDisplayNumber(
    teamId: string,
    displayNumber: number,
  ): Promise<boolean> {
    const resolvedTeamId = await this.resolveTeamId(teamId);
    if (!resolvedTeamId) return false;
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('sprints')
      .select('display_number')
      .eq('team_id', resolvedTeamId)
      .eq('display_number', displayNumber)
      .maybeSingle();
    if (error) this.fail('número de sprint', error);
    return data !== null;
  }

  async findById(teamId: string, sprintId: string) {
    const resolvedTeamId = await this.resolveTeamId(teamId);
    if (!resolvedTeamId) return null;
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('sprints')
      .select('*')
      .eq('id', sprintId)
      .eq('team_id', resolvedTeamId)
      .maybeSingle();
    if (error) this.fail('sprint', error);
    return data ? mapSprint(data) : null;
  }

  /** Initiatives are team-level records and may remain active across sprints. */
  async findActiveInitiatives(teamId: string) {
    const resolvedTeamId = await this.resolveTeamId(teamId);
    if (!resolvedTeamId) return [];
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('team_initiatives')
      .select('*')
      .eq('team_id', resolvedTeamId)
      .not('status', 'in', '(completed,cancelled)')
      .order('created_at', { ascending: false });
    if (error) this.fail('team initiatives', error);
    return (data ?? []).map((row) => mapTeamInitiative(row));
  }

  async findTeamInitiatives(
    teamId: string,
  ): Promise<Record<string, unknown>[]> {
    const resolvedTeamId = await this.resolveTeamId(teamId);
    if (!resolvedTeamId) return [];
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('team_initiatives')
      .select('*')
      .eq('team_id', resolvedTeamId)
      .order('created_at', { ascending: false });
    if (error) this.fail('team initiatives', error);
    return (data ?? []).map((row) => mapTeamInitiative(row));
  }

  /** Returns long-lived team initiatives whose execution window overlaps a period. */
  async findInitiativesForPeriod(
    teamId: string,
    startDate: string,
    endDate: string,
  ) {
    const resolvedTeamId = await this.resolveTeamId(teamId);
    if (!resolvedTeamId) return [];
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('team_initiatives')
      .select('*')
      .eq('team_id', resolvedTeamId)
      .lte('start_date', endDate)
      .order('start_date', { ascending: true });
    if (error) this.fail('team initiatives', error);
    return (data ?? [])
      .filter((row) => {
        const effectiveEnd = row.actual_end_date ?? row.planned_end_date;
        return effectiveEnd === null || String(effectiveEnd) >= startDate;
      })
      .map((row) => mapTeamInitiative(row));
  }

  async updateTeamInitiative(
    teamId: string,
    initiativeId: string,
    input: Record<string, unknown>,
  ) {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .rpc('update_team_initiative', {
        p_team_id: teamId,
        p_initiative_id: initiativeId,
        p_payload: input,
      });
    if (error) this.fail('team initiative', error);
    return data ? mapTeamInitiative(data) : null;
  }

  async cancelTeamInitiative(
    teamId: string,
    initiativeId: string,
  ): Promise<void> {
    const { error } = await this.supabaseClient
      .getV2Client()
      .rpc('cancel_team_initiative', {
        p_team_id: teamId,
        p_initiative_id: initiativeId,
      });
    if (error) this.fail('iniciativa del equipo', error);
  }

  async findAssignableEmployees(teamId: string, from: string, to: string) {
    const people = await readSprintPeople(
      this.supabaseClient.getV2Client(),
      teamId,
      from,
      to,
      true,
    );
    return people.map(({ id, name, kind, coverageUntil, onVacation }) => ({
      id,
      name,
      kind,
      coverageUntil,
      onVacation,
    }));
  }

  findCoverageWarnings(teamId: string, sprintId: string | null) {
    return readCoverageWarnings(
      this.supabaseClient.getV2Client(),
      [teamId],
      sprintId,
    );
  }

  async findDashboard(teamId: string, sprintId: string) {
    const resolvedTeamId = await this.resolveTeamId(teamId);
    if (!resolvedTeamId) return null;
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('sprint_dashboard')
      .select('*')
      .eq('team_id', resolvedTeamId)
      .eq('sprint_id', sprintId)
      .maybeSingle();
    if (error) this.fail('sprint dashboard', error);
    return data ? mapDashboard(data) : null;
  }

  async findNextPlannedSprint(
    teamId: string,
    projectId: string | null,
    sprintNumber: number,
  ): Promise<{ id: string; name: string; sprintNumber: number } | null> {
    // La RPC compara con =: NULL no coincide con ningún proyecto.
    if (projectId === null) return null;
    const resolvedTeamId = await this.resolveTeamId(teamId);
    if (!resolvedTeamId) return null;
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('sprints')
      .select('id, name, sprint_number')
      .eq('team_id', resolvedTeamId)
      .eq('project_id', projectId)
      .eq('status', 'planned')
      .gt('sprint_number', sprintNumber)
      .order('sprint_number', { ascending: true })
      .limit(1)
      .maybeSingle();
    if (error) this.fail('next planned sprint', error);
    return data
      ? { id: data.id, name: data.name, sprintNumber: data.sprint_number }
      : null;
  }

  async findTransfersOut(
    sprintId: string,
  ): Promise<
    { storyId: string; targetSprintId: string; targetSprintName: string }[]
  > {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('sprint_user_story_transfers')
      .select(
        'story_id, target_sprint_id, target:sprints!sprint_user_story_transfers_target_sprint_id_fkey(name)',
      )
      .eq('source_sprint_id', sprintId)
      .returns<
        {
          story_id: string;
          target_sprint_id: string;
          target: { name: string };
        }[]
      >();
    if (error) this.fail('sprint transfers', error);
    return (data ?? []).map((row) => ({
      storyId: row.story_id,
      targetSprintId: row.target_sprint_id,
      targetSprintName: row.target.name,
    }));
  }

  async findTransfersIn(sprintId: string): Promise<
    {
      storyId: string;
      sourceSprintId: string;
      sourceSprintName: string;
      movedAt: string;
    }[]
  > {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('sprint_user_story_transfers')
      .select(
        'story_id, source_sprint_id, moved_at, source:sprints!sprint_user_story_transfers_source_sprint_id_fkey(name)',
      )
      .eq('target_sprint_id', sprintId)
      .returns<
        {
          story_id: string;
          source_sprint_id: string;
          source: { name: string };
          moved_at: string;
        }[]
      >();
    if (error) this.fail('sprint transfers', error);
    return (data ?? []).map((row) => ({
      storyId: row.story_id,
      sourceSprintId: row.source_sprint_id,
      sourceSprintName: row.source.name,
      movedAt: row.moved_at,
    }));
  }

  async nextSprintNumber(teamId: string) {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .rpc('next_sprint_number', { p_team_id: teamId });
    if (error) this.fail('sprint number', error);
    return Number(data);
  }

  async hasInProgressSprint(teamId: string, exceptId?: string) {
    let query = this.supabaseClient
      .getV2Client()
      .from('sprints')
      .select('id')
      .eq('team_id', teamId)
      .eq('status', 'in_progress');
    if (exceptId) query = query.neq('id', exceptId);
    const { data, error } = await query.limit(1);
    if (error) this.fail('active sprint', error);
    return Boolean(data?.length);
  }

  async hasPreviousUnclosedSprint(teamId: string, sprintNumber: number) {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('sprints')
      .select('id')
      .eq('team_id', teamId)
      .lt('sprint_number', sprintNumber)
      .in('status', ['planned', 'in_progress'])
      .limit(1);
    if (error) this.fail('previous sprint', error);
    return Boolean(data?.length);
  }

  async create(input: Record<string, unknown>) {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('sprints')
      .insert(input)
      .select('*')
      .single();
    if (error) this.fail('sprint', error);
    return mapSprint(data);
  }

  async createWithStoryLoad(
    teamId: string,
    payload: Record<string, unknown>,
    rows: Record<string, unknown>[],
    confirmationId: string,
    employeeId: string,
  ) {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .rpc('create_sprint_with_story_load', {
        p_team_id: teamId,
        p_payload: payload,
        p_stories: rows,
        p_confirmation_id: confirmationId,
        p_employee_id: employeeId,
      });
    if (error) {
      this.assertDisplayNumberAvailable(error);
      translateStoryLoadError(error);
    }
    return {
      sprint: mapSprint(data.sprint),
      created: data.created as Array<{ id: string; code: string }>,
    };
  }

  async createWithStories(
    teamId: string,
    input: Record<string, unknown>,
    userStoryCount: number,
  ) {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .rpc('create_sprint_with_stories', {
        p_team_id: teamId,
        p_payload: input,
        p_story_count: userStoryCount,
      });
    if (error) this.fail('sprint', error);
    return mapSprint(data);
  }

  async update(
    teamId: string,
    sprintId: string,
    input: Record<string, unknown>,
    expectedStatus?: SprintStatus,
  ) {
    let query = this.supabaseClient
      .getV2Client()
      .from('sprints')
      .update(input)
      .eq('id', sprintId)
      .eq('team_id', teamId);
    // La configuración solo se guarda si el estado validado sigue vigente.
    if (expectedStatus) query = query.eq('status', expectedStatus);
    const { data, error } = await query.select('*').maybeSingle();
    if (error) this.fail('sprint', error);
    return data ? mapSprint(data) : null;
  }

  async deletePlanned(teamId: string, sprintId: string): Promise<void> {
    const { error } = await this.supabaseClient
      .getV2Client()
      .rpc('delete_planned_sprint', {
        p_team_id: teamId,
        p_sprint_id: sprintId,
      });
    if (error?.code === 'P0002')
      throw new NotFoundException('Sprint no encontrado');
    if (error && ['P0001', '23503'].includes(error.code)) {
      throw new ConflictException(sprintErrorMessage(error.message));
    }
    if (error) this.fail('eliminación del sprint', error);
  }

  async startTransactional(teamId: string, sprintId: string) {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .rpc('start_sprint', {
        p_team_id: teamId,
        p_sprint_id: sprintId,
      });
    const codedError = sprintExceptionFromSupabase(error);
    if (codedError) throw codedError;
    // Respaldo eliminable cuando la nube tenga la migración 20261118.
    if (
      error?.code === 'P0001' &&
      ['Sprint not found', 'Sprint no encontrado'].includes(error.message ?? '')
    ) {
      throw new NotFoundException('Sprint not found');
    }
    if (error) this.fail('sprint start', error);
    return data ? mapSprint(data) : null;
  }

  async completeTransactional(teamId: string, sprintId: string) {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .rpc('complete_sprint', {
        p_team_id: teamId,
        p_sprint_id: sprintId,
      });
    if (error) this.fail('sprint completion', error);
    return data ? mapSprint(data) : null;
  }

  private fail(
    resource: string,
    error: { code?: string; details?: string; message?: string },
  ): never {
    const codedError = sprintExceptionFromSupabase(error);
    if (codedError) throw codedError;
    // Respaldo eliminable cuando la nube tenga la migración 20261118.
    if (error.code === '23505') {
      this.assertDisplayNumberAvailable(error);
      throw new ConflictException(`Conflict while saving ${resource}`);
    }
    if (['23503', '23514', 'P0001'].includes(error.code ?? '')) {
      throw new BadRequestException(sprintErrorMessage(error.message));
    }
    throw new InternalServerErrorException(
      `Could not access ${resource}: ${sprintErrorMessage(error.message) || 'unknown error'}`,
    );
  }

  private assertDisplayNumberAvailable(error: {
    code?: string;
    details?: string;
    message?: string;
  }) {
    if (
      error.code !== '23505' ||
      !error.message?.includes('"sprints_team_display_number_key"')
    )
      return;
    const number = /\(team_id,\s*display_number\)=\([^,]+,\s*(\d+)\)/.exec(
      error.details ?? '',
    )?.[1];
    throw sprintErrorException(
      'SPRINT_NUMBER_TAKEN',
      number
        ? `Ya existe Sprint-${number} en este equipo`
        : 'El número de sprint ya existe en este equipo',
    );
  }

  private async resolveTeamId(teamId: string): Promise<string | null> {
    if (
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        teamId,
      )
    ) {
      return teamId;
    }
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('teams')
      .select('id')
      .ilike('code', teamId)
      .is('deleted_at', null)
      .maybeSingle();
    if (error) this.fail('team', error);
    return data?.id ?? null;
  }
}
