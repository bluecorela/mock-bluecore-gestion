import { RotationHistoryService } from './rotation-history.service';
import { SupabaseDataService } from '../supabase/supabase-data.service';
import type { AuthenticatedUser } from '../auth/interfaces/auth-user.interface';

describe('RotationHistoryService', () => {
  it.each([
    ['Admin', [], null],
    ['Arquitecto', [{ id: 'team-led' }], ['team-led']],
    ['Arquitecto', [], []],
  ])(
    'acota las coberturas del historial para %s al alcance %j',
    async (role, ledTeams, scope) => {
      const dataService = {
        findLedTeams: jest.fn().mockResolvedValue(ledTeams),
        getRotationHistory: jest.fn().mockResolvedValue([
          {
            id: 'event-id',
            date: '2026-08-07T12:00:00.000Z',
            type: 'rotacion',
          },
        ]),
      } as unknown as SupabaseDataService;
      const service = new RotationHistoryService(dataService);

      const result = await service.findAll({
        role,
        employeeId: 'employee',
      } as AuthenticatedUser);

      expect(result[0].date).toBeInstanceOf(Date);
      expect(dataService.getRotationHistory).toHaveBeenCalledWith(scope);
      expect(dataService.findLedTeams).toHaveBeenCalledTimes(
        role === 'Admin' ? 0 : 1,
      );
    },
  );
});
