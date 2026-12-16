import { Injectable } from '@nestjs/common';
import { SupabaseClient } from '../supabase.client';
import type { Team } from '../interfaces/supabase-interface';
import type { CreateTeamDto } from '../../teams/dto/create-team.dto';

@Injectable()
export class TeamDirectoryRepository {
  constructor(private readonly supabaseClient: SupabaseClient) {}

  async getTeams(onlyWithEvaluations = false): Promise<Team[]> {
    const database = this.supabaseClient.getV2Client();
    if (onlyWithEvaluations) {
      const { data: metrics, error: metricsError } = await database
        .from('sprint_member_metrics')
        .select('sprint_id');
      if (metricsError) throw metricsError;
      const sprintIds = [
        ...new Set((metrics ?? []).map((metric) => metric.sprint_id)),
      ];
      if (!sprintIds.length) return [];
      const { data: sprints, error: sprintsError } = await database
        .from('sprints')
        .select('team_id')
        .in('id', sprintIds);
      if (sprintsError) throw sprintsError;
      const teamIds = [
        ...new Set((sprints ?? []).map((sprint) => sprint.team_id)),
      ];
      if (!teamIds.length) return [];
      const { data, error } = await database
        .from('teams')
        .select('id,code,name')
        .in('id', teamIds)
        .is('deleted_at', null)
        .order('name', { ascending: true });
      if (error) throw error;
      return (data ?? []).map((team) => ({ id: team.code, uuid: team.id, name: team.name }));
    }

    const query = database
      .from('teams')
      .select('id,code,name')
      .is('deleted_at', null);
    const { data, error } = await query.order('name', { ascending: true });
    if (error) throw error;
    return (data ?? []).map((team) => ({ id: team.code, uuid: team.id, name: team.name }));
  }

  async getTeam(teamId: string): Promise<Team | null> {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('teams')
      .select('code,name')
      .eq('code', teamId.toLowerCase())
      .is('deleted_at', null)
      .maybeSingle();
    if (error) throw error;
    return data ? { id: data.code, name: data.name } : null;
  }

  async findTeamByName(name: string): Promise<Team | null> {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .from('teams')
      .select('code,name')
      .ilike('name', name)
      .is('deleted_at', null)
      .maybeSingle();
    if (error) throw error;
    return data && data.name.toLowerCase() === name.toLowerCase()
      ? { id: data.code, name: data.name }
      : null;
  }

  async createTeam(
    input: CreateTeamDto,
  ): Promise<{ id: string; name: string }> {
    const { data, error } = await this.supabaseClient
      .getV2Client()
      .rpc('create_team_with_project', {
        p_name: input.name,
        p_project_id: input.projectId ?? null,
        p_project_name: input.projectName ?? null,
        p_client_id: input.clientId ?? null,
        p_client_name: input.clientName ?? null,
      });
    if (error) throw error;
    const result: unknown = data;
    if (
      typeof result !== 'object' ||
      result === null ||
      !('code' in result) ||
      typeof result.code !== 'string' ||
      !('name' in result) ||
      typeof result.name !== 'string'
    ) {
      throw new Error('La RPC devolvió una respuesta de equipo inválida');
    }
    return { id: result.code, name: result.name };
  }
}
