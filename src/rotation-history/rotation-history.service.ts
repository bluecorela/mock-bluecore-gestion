import { Injectable } from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/interfaces/auth-user.interface';
import { SupabaseDataService } from '../supabase/supabase-data.service';

@Injectable()
export class RotationHistoryService {
  constructor(private readonly supabaseDataService: SupabaseDataService) {}

  findTeamsForUser(user: AuthenticatedUser) {
    return this.supabaseDataService.findLegacyTeamsForUser(user);
  }

  async findAll(user: AuthenticatedUser) {
    const coverageTeamIds =
      user.role === 'Admin'
        ? null
        : (await this.supabaseDataService.findLedTeams(user.employeeId)).map(
            ({ id }) => id,
          );
    const history =
      await this.supabaseDataService.getRotationHistory(coverageTeamIds);

    return history.map((item) => ({
      ...item,
      date: item.date ? new Date(item.date) : null,
    }));
  }
}
