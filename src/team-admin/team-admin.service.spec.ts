import { Test } from '@nestjs/testing';
import { SupabaseClient } from '../supabase/supabase.client';
import { TeamAdminService } from './team-admin.service';

describe('TeamAdminService', () => {
  const rpc = jest.fn();
  let service: TeamAdminService;

  beforeEach(async () => {
    rpc.mockReset();
    const module = await Test.createTestingModule({
      providers: [
        TeamAdminService,
        { provide: SupabaseClient, useValue: { getV2Client: () => ({ rpc }) } },
      ],
    }).compile();
    service = module.get(TeamAdminService);
  });

  const team = { id: 'uuid', code: 'code', name: 'Equipo', status: 'inactive' };
  const member = {
    id: 'persona',
    name: 'Ana',
    role: 'Arquitecto',
    isMember: false,
    leaderRole: 'Arquitecto',
    onVacation: false,
    covering: false,
  };

  it('lista el estado pedido y conserva la forma de los integrantes', async () => {
    const list = [{ ...team, isPool: false, members: [member] }];
    rpc.mockResolvedValue({
      data: [
        { ...team, isPool: false, members: [{ ...member, roleCode: null }] },
      ],
      error: null,
    });
    await expect(service.list('inactive')).resolves.toEqual(list);
    expect(rpc).toHaveBeenCalledWith('get_team_admin_list', {
      p_status: 'inactive',
    });
  });

  it.each([
    ['SOFTWARE_ENGINEER', 'Software Engineer', 'Ingeniero de Software'],
    ['QA_ENGINEER', 'QA Engineer', 'Ingeniero de QA'],
    ['ARCHITECT', 'Architect', 'Arquitecto'],
    ['SCRUM_MASTER', 'Scrum Master', 'Scrum Master'],
    ['INTERN', 'Intern', 'Pasante'],
    ['ADMIN', 'Administrator', 'Admin'],
    ['CUSTOM', 'Rol personalizado', 'Rol personalizado'],
    [null, null, null],
  ])(
    'devuelve el nombre de rol para %s sin exponer el código',
    async (roleCode, role, expected) => {
      rpc.mockResolvedValue({
        data: [
          {
            ...team,
            isPool: false,
            members: [{ ...member, role, roleCode }],
          },
        ],
        error: null,
      });
      await expect(service.list('inactive')).resolves.toEqual([
        { ...team, isPool: false, members: [{ ...member, role: expected }] },
      ]);
    },
  );

  it('renombra por UUID y conserva el código', async () => {
    rpc.mockResolvedValue({ data: team, error: null });
    await expect(service.rename('uuid', 'Equipo')).resolves.toEqual(team);
    expect(rpc).toHaveBeenCalledWith('rename_team', {
      p_team_id: 'uuid',
      p_name: 'Equipo',
    });
  });

  it.each(['admin-auth', undefined])(
    'envía el actor %s y devuelve quién pasó al Pool',
    async (createdBy) => {
      const result = {
        ...team,
        movedToPool: [{ id: member.id, name: member.name }],
      };
      rpc.mockResolvedValue({ data: result, error: null });
      await expect(
        service.setStatus('uuid', 'inactive', createdBy),
      ).resolves.toEqual(result);
      expect(rpc).toHaveBeenCalledWith('set_team_status', {
        p_team_id: 'uuid',
        p_status: 'inactive',
        p_created_by: createdBy ?? null,
      });
    },
  );

  it('devuelve el resultado de la baja y envía el actor de auditoría', async () => {
    rpc.mockResolvedValue({
      data: { employeeId: 'persona', movedToPool: true },
      error: null,
    });
    await expect(
      service.removeMember('uuid', 'persona', 'admin'),
    ).resolves.toEqual({
      employeeId: 'persona',
      movedToPool: true,
    });
    expect(rpc).toHaveBeenCalledWith('remove_team_member', {
      p_team_id: 'uuid',
      p_employee_id: 'persona',
      p_created_by: 'admin',
    });
  });

  it.each([{ remainingTeamIds: [] }, { remainingTeamIds: ['otro-equipo'] }])(
    'envía los equipos esperados en la baja ($remainingTeamIds)',
    async ({ remainingTeamIds }) => {
      rpc.mockResolvedValue({
        data: null,
        error: {
          code: 'P0001',
          details: 'MEMBERSHIP_CHANGED',
          message: 'Los otros equipos activos de la persona cambiaron.',
        },
      });
      await expect(
        service.removeMember('uuid', 'persona', 'admin', remainingTeamIds),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'MEMBERSHIP_CHANGED', statusCode: 409 },
      });
      expect(rpc).toHaveBeenCalledWith('remove_team_member', {
        p_team_id: 'uuid',
        p_employee_id: 'persona',
        p_created_by: 'admin',
        p_expected_remaining_team_ids: remainingTeamIds,
      });
    },
  );

  it.each([
    ['TEAM_NOT_FOUND', 404],
    ['TEAM_NAME_TAKEN', 409],
    ['TEAM_IS_POOL', 409],
    ['TEAM_HAS_OPEN_SPRINT', 409],
    ['TEAM_HAS_MEMBERS', 409],
    ['TEAM_INACTIVE', 409],
    ['MEMBER_HAS_ACTIVE_STORIES', 409],
    ['MEMBER_ON_VACATION', 409],
    ['PERSON_IS_LEADER', 409],
  ])('traduce %s según el contrato', async (code, statusCode) => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: 'P0001', details: code, message: 'Motivo' },
    });
    await expect(service.setStatus('uuid', 'inactive')).rejects.toMatchObject({
      status: statusCode,
      response: { code, message: 'Motivo', statusCode },
    });
  });

  it('traduce un cambio concurrente al desactivar a 409 con el mensaje de la RPC', async () => {
    const message = 'Cambió el acceso al equipo. Reintenta la desactivación.';
    rpc.mockResolvedValue({ data: null, error: { code: '40001', message } });
    await expect(service.setStatus('uuid', 'inactive')).rejects.toMatchObject({
      status: 409,
      response: { code: '40001', statusCode: 409, message },
    });
  });

  it('oculta detalles internos de la base', async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: 'XX000', message: 'interno' },
    });
    await expect(service.list('active')).rejects.toMatchObject({
      status: 500,
      message: 'No se pudo gestionar el equipo',
    });
  });
});
