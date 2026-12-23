import { readSprintPeople } from '../../coverages/coverage-reads';
import { sprintExceptionFromSupabase } from '../sprint-error-codes';
import { sprintErrorMessage } from '../sprint-error-message';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
} from '@nestjs/common';
import { SupabaseClient } from '../../supabase/supabase.client';
import { mapSprintBug, mapSprintItem } from '../mappers/sprint-item.mapper';

export type SprintItemTable =
  | 'sprint_initiatives'
  | 'sprint_user_stories'
  | 'sprint_bugs'
  | 'sprint_risks';

const responsibleJoins = {
  sprint_initiatives: '',
  sprint_user_stories: ',assignee:employees!assigned_employee_id(full_name)',
  sprint_bugs: ',responsible:employees!responsible_employee_id(full_name)',
  sprint_risks: ',responsible:employees!responsible_employee_id(full_name)',
};

function itemColumns(table: SprintItemTable, includeStory = false) {
  const story = includeStory
    ? ',story:sprint_user_stories!sprint_bugs_story_id_fkey(code,name)'
    : '';
  return `*${responsibleJoins[table]}${story}`;
}

function mapResponsibleItem(
  table: SprintItemTable,
  row: unknown,
  includeStory = false,
  initiativeDate?: string,
) {
  const mapped = includeStory
    ? mapSprintBug(row)
    : mapSprintItem(row, initiativeDate);
  if (table === 'sprint_user_stories') {
    const assignee = mapped.assignee as
      | { full_name: string }
      | null
      | undefined;
    delete mapped.assignee;
    mapped.assignedEmployeeName = assignee?.full_name ?? null;
  }
  if (table === 'sprint_bugs' || table === 'sprint_risks') {
    const responsible = mapped.responsible as
      | { full_name: string }
      | null
      | undefined;
    delete mapped.responsible;
    const manualName = table === 'sprint_risks' ? mapped.responsibleName : null;
    mapped.responsibleEmployeeName = responsible?.full_name ?? null;
    if (table === 'sprint_risks')
      mapped.resolvedResponsibleName =
        manualName || responsible?.full_name || null;
  }
  return mapped;
}

@Injectable()
export class SprintItemsRepository {
  constructor(private readonly supabaseClient: SupabaseClient) {}

  async nextCode(table: SprintItemTable, prefix: string): Promise<string> {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .rpc('next_sprint_item_code', {
        p_table: table,
        p_prefix: prefix,
      });
    if (error) this.fail(`${table} code`, error);
    return String(data);
  }

  async findAll(
    table: SprintItemTable,
    sprintId: string,
    initiativeDate?: string,
  ) {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from(table)
      .select(itemColumns(table, table === 'sprint_bugs'))
      .eq('sprint_id', sprintId)
      .order('created_at');
    if (error) this.fail(table, error);
    return (data ?? []).map((row) =>
      mapResponsibleItem(table, row, table === 'sprint_bugs', initiativeDate),
    );
  }

  async countBySprint(table: SprintItemTable, sprintId: string) {
    const { count, error } = await this.supabaseClient
      .getV2Client()
      .from(table)
      .select('*', { count: 'exact', head: true })
      .eq('sprint_id', sprintId);
    if (error) this.fail(table, error);
    return count ?? 0;
  }

  async create(table: SprintItemTable, input: Record<string, unknown>) {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from(table)
      .insert(input)
      .select(itemColumns(table))
      .single();
    if (error) this.fail(table, error);
    return mapResponsibleItem(table, data);
  }

  async createInitiative(
    teamId: string,
    sprintId: string,
    input: Record<string, unknown>,
  ) {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .rpc('create_sprint_initiative', {
        p_team_id: teamId,
        p_sprint_id: sprintId,
        p_payload: input,
      });
    if (error) this.fail('sprint initiative', error);
    return mapSprintItem(data);
  }

  async updateInitiative(
    teamId: string,
    sprintId: string,
    itemId: string,
    input: Record<string, unknown>,
  ) {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .rpc('update_sprint_initiative', {
        p_team_id: teamId,
        p_sprint_id: sprintId,
        p_item_id: itemId,
        p_payload: input,
      });
    if (error) this.fail('sprint initiative', error);
    return data ? mapSprintItem(data) : null;
  }

  async update(
    table: SprintItemTable,
    sprintId: string,
    itemId: string,
    input: Record<string, unknown>,
  ) {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from(table)
      .update(input)
      .eq('id', itemId)
      .eq('sprint_id', sprintId)
      .select(itemColumns(table))
      .maybeSingle();
    if (error) this.fail(table, error);
    return data ? mapResponsibleItem(table, data) : null;
  }

  async remove(table: SprintItemTable, sprintId: string, itemId: string) {
    const { error, count } = await this.supabaseClient
      .getV2Client()
      .from(table)
      .delete({ count: 'exact' })
      .eq('id', itemId)
      .eq('sprint_id', sprintId);
    if (error?.code === '23503' && table === 'sprint_user_stories') {
      throw new BadRequestException(
        'No se puede eliminar la HU porque tiene bugs asociados',
      );
    }
    if (error) this.fail(table, error);
    return count === 1;
  }

  async deleteInitiative(
    teamId: string,
    sprintId: string,
    itemId: string,
  ): Promise<boolean> {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .rpc('delete_sprint_initiative', {
        p_team_id: teamId,
        p_sprint_id: sprintId,
        p_item_id: itemId,
      });
    if (error) this.fail('iniciativa del sprint', error);
    return data as boolean;
  }

  async moveStory(
    teamId: string,
    sourceSprintId: string,
    storyId: string,
    targetSprintId: string,
  ) {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .rpc('move_sprint_story', {
        p_team_id: teamId,
        p_source_sprint_id: sourceSprintId,
        p_story_id: storyId,
        p_target_sprint_id: targetSprintId,
      });
    if (error) this.fail('sprint user story', error);
    if (!data) return null;
    const item = mapResponsibleItem('sprint_user_stories', data);
    if (typeof item.assignedEmployeeId === 'string') {
      const employee = await this.supabaseClient
        .getV2Client()
        .from('employees')
        .select('full_name')
        .eq('id', item.assignedEmployeeId)
        .maybeSingle();
      if (employee.error) this.fail('responsable de la HU', employee.error);
      item.assignedEmployeeName = employee.data?.full_name ?? null;
    }
    return item;
  }

  async findStoryAssignee(
    teamId: string,
    from: string,
    to: string,
    id: string,
  ) {
    const people = await readSprintPeople(
      this.supabaseClient.getV2Client(),
      teamId,
      from,
      to,
      true,
    );
    return people.find((person) => person.id === id);
  }

  private fail(
    resource: string,
    error: { code?: string; details?: string; message?: string },
  ): never {
    const codedError = sprintExceptionFromSupabase(error);
    if (codedError) throw codedError;
    if (error.code === '40001') {
      throw new ConflictException({
        code: '40001',
        message: 'Cambió el acceso al equipo. Reintenta la operación.',
        statusCode: 409,
      });
    }
    // Respaldo eliminable cuando la nube tenga la migración 20261118.
    if (error.code === '23505') {
      throw new ConflictException(
        ['sprint_user_stories', 'sprint user story'].includes(resource)
          ? 'El código de la HU ya existe en otro sprint; vuelve a intentarlo'
          : `Conflict while saving ${resource}`,
      );
    }
    if (['23503', '23514', 'P0001'].includes(error.code ?? '')) {
      throw new BadRequestException(sprintErrorMessage(error.message));
    }
    throw new InternalServerErrorException(
      `Could not access ${resource}: ${sprintErrorMessage(error.message) || 'unknown error'}`,
    );
  }
}
