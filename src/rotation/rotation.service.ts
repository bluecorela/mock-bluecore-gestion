import { Injectable } from '@nestjs/common';
import { RotatePersonnelDto } from './dto/rotation.dto';
import { SupabaseDataService } from '../supabase/supabase-data.service';

import { teamExceptionFromSupabase } from '../team-admin/team-error-codes';

@Injectable()
export class RotationService {
  constructor(private readonly supabaseDataService: SupabaseDataService) {}

  async getContext() {
    const [teams, personnel, vacationingPersonnel, history] = await Promise.all(
      [
        this.supabaseDataService.getTeams(),
        this.supabaseDataService.getPersonnel(),
        this.supabaseDataService.getVacationingPersonnel(),
        this.supabaseDataService.getRotationHistory(null),
      ],
    );
    const vacationPool = personnel.filter(
      (person) =>
        person.teamIds?.some(
          (teamId) => teamId.toLowerCase() === 'pool-de-vacaciones',
        ) ||
        person.teamId?.toLowerCase() === 'pool-de-vacaciones' ||
        person.team?.path?.toLowerCase().includes('pool-de-vacaciones'),
    );
    return {
      teams,
      vacationPool,
      vacationingPersonnel,
      history,
    };
  }

  async rotatePersonnel(data: RotatePersonnelDto, createdBy?: string) {
    const result = await this.move({
      personnelId: data.personnelId,
      sourceTeamId: data.sourceTeamId,
      destinationTeamId: data.destinationTeamId,
      createdBy,
    });
    return { message: 'Rotación exitosa', ...result };
  }

  private async move(
    input: Parameters<SupabaseDataService['manageEmployeeMovement']>[0],
  ) {
    try {
      return await this.supabaseDataService.manageEmployeeMovement(input);
    } catch (error) {
      throw teamExceptionFromSupabase(error) ?? error;
    }
  }
}
