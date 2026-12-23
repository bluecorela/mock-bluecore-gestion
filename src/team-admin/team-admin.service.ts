import { Injectable, InternalServerErrorException } from '@nestjs/common';
import { roleNames } from '../organization/role-names';
import { SupabaseClient } from '../supabase/supabase.client';
import type {
  AdminTeamDto,
  AdminTeamSummaryDto,
  RemoveMemberResultDto,
  SetTeamStatusResultDto,
  TeamStatus,
} from './team-admin.dto';
import { teamExceptionFromSupabase } from './team-error-codes';

type AdminTeamRow = Omit<AdminTeamDto, 'members'> & {
  members: (AdminTeamDto['members'][number] & { roleCode: string | null })[];
};

@Injectable()
export class TeamAdminService {
  constructor(private readonly supabase: SupabaseClient) {}

  async list(status: TeamStatus): Promise<AdminTeamDto[]> {
    const teams = await this.call<AdminTeamRow[]>('get_team_admin_list', {
      p_status: status,
    });
    return teams.map((team) => ({
      ...team,
      members: team.members.map(({ roleCode, ...member }) => ({
        ...member,
        role:
          roleCode && Object.hasOwn(roleNames, roleCode)
            ? roleNames[roleCode]
            : member.role,
      })),
    }));
  }

  rename(teamId: string, name: string): Promise<AdminTeamSummaryDto> {
    return this.call('rename_team', { p_team_id: teamId, p_name: name });
  }

  setStatus(
    teamId: string,
    status: TeamStatus,
    createdBy?: string,
  ): Promise<SetTeamStatusResultDto> {
    return this.call('set_team_status', {
      p_team_id: teamId,
      p_status: status,
      p_created_by: createdBy ?? null,
    });
  }

  removeMember(
    teamId: string,
    employeeId: string,
    createdBy?: string,
    expectedRemainingTeamIds?: string[],
  ): Promise<RemoveMemberResultDto> {
    return this.call('remove_team_member', {
      p_team_id: teamId,
      p_employee_id: employeeId,
      p_created_by: createdBy ?? null,
      ...(expectedRemainingTeamIds !== undefined && {
        p_expected_remaining_team_ids: expectedRemainingTeamIds,
      }),
    });
  }

  private async call<T>(
    rpc: string,
    args: Record<string, string | string[] | null>,
  ): Promise<T> {
    const { data, error } = await this.supabase.getV2Client().rpc(rpc, args);
    if (error || data == null) {
      throw (
        teamExceptionFromSupabase(error) ??
        new InternalServerErrorException('No se pudo gestionar el equipo')
      );
    }
    return data as T;
  }
}
