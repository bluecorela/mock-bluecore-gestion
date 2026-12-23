import { GoneException } from '@nestjs/common';
import { RotationController } from './rotation.controller';
import { RotationService } from './rotation.service';
import { SupabaseDataService } from '../supabase/supabase-data.service';

describe('RotationService', () => {
  let service: RotationService;
  let dataService: { manageEmployeeMovement: jest.Mock };

  beforeEach(() => {
    dataService = {
      manageEmployeeMovement: jest
        .fn()
        .mockResolvedValue({ ok: true, movementId: 'movement-id' }),
    };
    service = new RotationService(
      dataService as unknown as SupabaseDataService,
    );
  });

  it('uses the transactional v2 operation to rotate an employee', async () => {
    await service.rotatePersonnel(
      {
        personnelId: 'employee-code',
        sourceTeamId: 'gb-web',
        destinationTeamId: 'gb-movil',
      },
      'auth-user-id',
    );

    expect(dataService.manageEmployeeMovement).toHaveBeenCalledWith({
      personnelId: 'employee-code',
      sourceTeamId: 'gb-web',
      destinationTeamId: 'gb-movil',
      createdBy: 'auth-user-id',
    });
  });

  it.each([
    'MEMBER_HAS_ACTIVE_STORIES',
    'PERSON_IS_LEADER',
    'MEMBER_ON_VACATION',
    'TEAM_INACTIVE',
    'SAME_TEAM',
  ])('traduce %s al contrato de rotación', async (code) => {
    dataService.manageEmployeeMovement.mockRejectedValueOnce({
      code: 'P0001',
      details: code,
      message: 'Motivo',
    });
    await expect(
      service.rotatePersonnel({
        personnelId: 'employee-code',
        sourceTeamId: 'alfa',
        destinationTeamId: 'beta',
      }),
    ).rejects.toMatchObject({
      response: { code, message: 'Motivo', statusCode: 409 },
    });
  });

  it('includes a multi-team employee in the vacation pool context', async () => {
    const multiTeamEmployee = {
      id: 'replacement-code',
      name: 'Replacement',
      role: 'Ingeniero de Software',
      email: null,
      teamId: 'delivery-team',
      teamIds: ['delivery-team', 'pool-de-vacaciones'],
      status: 'activo' as const,
      onVacation: false,
      replacementStartSprintId: null,
    };
    Object.assign(dataService, {
      getTeams: jest.fn().mockResolvedValue([]),
      getPersonnel: jest.fn().mockResolvedValue([multiTeamEmployee]),
      getVacationingPersonnel: jest
        .fn()
        .mockResolvedValue([{ id: 'holder', onVacation: true }]),
      getRotationHistory: jest.fn().mockResolvedValue([]),
    });

    await expect(service.getContext()).resolves.toMatchObject({
      vacationPool: [multiTeamEmployee],
      vacationingPersonnel: [{ id: 'holder', onVacation: true }],
    });
  });

  it.each(['onVacation', 'reintegrate'] as const)(
    'retira %s con 410',
    (action) => {
      const controller = new RotationController(service);
      expect(() => controller[action]()).toThrow(GoneException);
      expect(dataService.manageEmployeeMovement).not.toHaveBeenCalled();
    },
  );
});
