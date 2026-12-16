import { OrganizationRepository } from '../organization/repositories/organization.repository';
import { Test } from '@nestjs/testing';
import { SupabaseDataService } from './supabase-data.service';
import { SupabaseClient } from './supabase.client';
import { TeamDirectoryRepository } from './repositories/team-directory.repository';
import { NavigationRepository } from './repositories/navigation.repository';
import type { Sprint } from './interfaces/supabase-interface';

describe('SupabaseDataService: evaluación por número visible', () => {
  const rpc = jest.fn();
  const teamQuery = {
    select: jest.fn().mockReturnThis(),
    eq: jest.fn().mockReturnThis(),
    is: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    maybeSingle: jest.fn().mockResolvedValue({
      data: { id: 'uuid-equipo', code: 'equipo' },
      error: null,
    }),
  };
  const sprintQuery = {
    select: jest.fn().mockReturnThis(),
    eq: jest.fn().mockReturnThis(),
    maybeSingle: jest.fn().mockResolvedValue({
      data: { id: 'uuid-sprint-1', sprint_number: 1, name: 'Sprint-5' },
      error: null,
    }),
  };
  const evaluation = {
    teamId: 'equipo',
    employeeId: 'uuid-empleado',
    sprintId: 'Sprint-5',
    startDate: '2026-12-01',
    endDate: '2026-12-15',
    engineer: 'Ana',
    metrics: {},
    finalScore: 90,
    ratingLabel: 'Bueno',
    evaluatorEmail: 'lider@example.com',
  };
  let service: SupabaseDataService;

  beforeEach(async () => {
    jest.clearAllMocks();
    const module = await Test.createTestingModule({
      providers: [
        SupabaseDataService,
        { provide: OrganizationRepository, useValue: {} },
        { provide: TeamDirectoryRepository, useValue: {} },
        { provide: NavigationRepository, useValue: {} },
        {
          provide: SupabaseClient,
          useValue: {
            getV2Client: () => ({
              rpc,
              from: (table: string) =>
                table === 'teams' ? teamQuery : sprintQuery,
            }),
          },
        },
      ],
    }).compile();
    service = module.get(SupabaseDataService);
  });

  it('busca el sprint por su N visible antes de validar las fechas', async () => {
    await expect(
      service.getSprint('equipo', 'Sprint-5'),
    ).resolves.toMatchObject({ id: 'uuid-sprint-1', code: 'Sprint-5' });
    expect(sprintQuery.eq.mock.calls).toEqual([
      ['team_id', 'uuid-equipo'],
      ['display_number', 5],
    ]);
  });

  it('pasa la N visible y traduce una colisión de la RPC a HTTP 409', async () => {
    const message = 'Ya existe Sprint-5 en este equipo. Recarga los datos';
    rpc.mockResolvedValue({
      error: { code: 'P0001', details: 'SPRINT_NUMBER_TAKEN', message },
    });
    await expect(
      service.saveEvaluation(evaluation, null),
    ).rejects.toMatchObject({
      response: { statusCode: 409, code: 'SPRINT_NUMBER_TAKEN', message },
    });
    expect(rpc).toHaveBeenCalledWith('save_sprint_evaluation', {
      p_payload: expect.objectContaining({
        sprintId: 'Sprint-5',
        sprintNumber: 5,
        expectedSprintId: null,
      }),
    });
  });

  it('pasa el UUID validado y traduce un cambio de sprint a HTTP 409', async () => {
    rpc.mockResolvedValue({
      error: { code: 'P0001', details: 'SPRINT_CHANGED' },
    });
    await expect(
      service.saveEvaluation(evaluation, 'uuid-sprint-1'),
    ).rejects.toMatchObject({
      response: {
        statusCode: 409,
        code: 'SPRINT_CHANGED',
        message: 'El sprint cambió; recarga e inténtalo de nuevo',
      },
    });
    expect(rpc).toHaveBeenCalledWith('save_sprint_evaluation', {
      p_payload: expect.objectContaining({
        sprintNumber: 5,
        expectedSprintId: 'uuid-sprint-1',
      }),
    });
  });

  it('rechaza la N fuera del límite antes de llamar a la RPC', async () => {
    await expect(
      service.saveEvaluation(
        { ...evaluation, sprintId: 'Sprint-100000' },
        null,
      ),
    ).rejects.toMatchObject({ response: { statusCode: 400 } });
    expect(rpc).not.toHaveBeenCalled();
  });

  describe('estado de evaluación', () => {
    const firstSprint: Sprint = {
      id: 'uuid-sprint-1',
      code: 'Sprint-20',
      sprint_number: 1,
      team_id: 'equipo',
      start_date: '2026-12-01',
      end_date: '2026-12-15',
      sprint_closed: false,
      status: 'planned',
    };
    const secondSprint: Sprint = {
      ...firstSprint,
      id: 'uuid-sprint-2',
      code: 'Sprint-10',
      sprint_number: 2,
    };

    beforeEach(() => {
      jest.spyOn(service, 'getMembersBySprint').mockResolvedValue([]);
      jest.spyOn(service, 'getEmployeeByTeam').mockResolvedValue([]);
    });

    afterEach(() => jest.restoreAllMocks());

    it('prioriza el sprint en curso sobre los planificados', async () => {
      jest
        .spyOn(service, 'getSprintsByTeam')
        .mockResolvedValue([
          firstSprint,
          { ...secondSprint, code: 'Sprint-99999', status: 'in_progress' },
        ]);

      await expect(
        service.getSprintEvaluationStatus('equipo'),
      ).resolves.toMatchObject({
        sprintId: 'Sprint-99999',
        sprintNumber: 99999,
        datesSaved: true,
      });
      expect(service.getMembersBySprint).toHaveBeenCalledWith(
        'equipo',
        secondSprint.id,
      );
    });

    it('sin sprint en curso elige por el número interno', async () => {
      jest
        .spyOn(service, 'getSprintsByTeam')
        .mockResolvedValue([secondSprint, firstSprint]);

      await expect(
        service.getSprintEvaluationStatus('equipo'),
      ).resolves.toMatchObject({
        sprintId: 'Sprint-20',
        sprintNumber: 20,
      });
    });

    it.each([
      ['Sprint-99998', 'sprint-99999', 99999],
      ['Sprint-99999', null, null],
    ])(
      'limita la sugerencia después de %s',
      async (code, sprintId, sprintNumber) => {
        jest
          .spyOn(service, 'getSprintsByTeam')
          .mockResolvedValue([
            { ...firstSprint, code, status: 'completed', sprint_closed: true },
          ]);

        await expect(
          service.getSprintEvaluationStatus('equipo'),
        ).resolves.toMatchObject({
          sprintId,
          sprintNumber,
          teamMembers: [],
          datesSaved: false,
          sprintClosed: false,
        });
        expect(service.getMembersBySprint).not.toHaveBeenCalled();
      },
    );
  });
});

describe('SupabaseDataService: alta de equipo', () => {
  it('usa la RPC de alta y conserva el código como id público', async () => {
    const rpc = jest.fn().mockResolvedValue({
      data: { teamId: 'uuid-equipo', code: 'equipo-2', name: 'Equipo' },
      error: null,
    });
    const module = await Test.createTestingModule({
      providers: [
        SupabaseDataService,
        TeamDirectoryRepository,
        { provide: OrganizationRepository, useValue: {} },
        { provide: NavigationRepository, useValue: {} },
        { provide: SupabaseClient, useValue: { getV2Client: () => ({ rpc }) } },
      ],
    }).compile();

    await expect(
      module.get(SupabaseDataService).createTeam({
        name: 'Equipo',
        projectName: 'Proyecto',
        clientName: 'Cliente',
      }),
    ).resolves.toEqual({ id: 'equipo-2', name: 'Equipo' });
    expect(rpc).toHaveBeenCalledWith('create_team_with_project', {
      p_name: 'Equipo',
      p_project_id: null,
      p_project_name: 'Proyecto',
      p_client_id: null,
      p_client_name: 'Cliente',
    });
  });
});

describe('SupabaseDataService: escritura de roles', () => {
  let service: SupabaseDataService;
  const rpc = jest.fn();

  beforeEach(async () => {
    jest.resetAllMocks();
    const module = await Test.createTestingModule({
      providers: [
        SupabaseDataService,
        { provide: OrganizationRepository, useValue: {} },
        {
          provide: SupabaseClient,
          useValue: { getV2Client: jest.fn(() => ({ rpc })) },
        },
        { provide: TeamDirectoryRepository, useValue: {} },
        { provide: NavigationRepository, useValue: {} },
      ],
    }).compile();
    service = module.get(SupabaseDataService);
    rpc.mockResolvedValue({ data: 'empleado-id', error: null });
    jest.spyOn(service, 'getPersonnelById').mockResolvedValue(null);
  });

  it.each([
    ['alta', 'create_employee_with_assignments'],
    ['actualización directa', 'update_employee_with_assignments'],
    ['edición con liderazgo', 'change_employee_role_with_leadership'],
  ])('traduce TEAM_INACTIVE al hacer %s', async (operation, rpcName) => {
    const message = 'El equipo Equipo está inactivo';
    rpc.mockResolvedValue({
      error: { code: 'P0001', details: 'TEAM_INACTIVE', message },
    });
    const teamId = 'equipo';
    const result =
      operation === 'alta'
        ? service.createPersonnel({
            name: 'Ana',
            email: 'ana@example.com',
            role: 'Ingeniero de QA',
            teamId,
            status: 'activo',
          })
        : operation === 'actualización directa'
          ? service.updatePersonnel('empleado-id', { teamId })
          : service.changePersonnelRole('empleado-id', { teamId });
    await expect(result).rejects.toMatchObject({
      status: 409,
      response: { code: 'TEAM_INACTIVE', message, statusCode: 409 },
    });
    expect(rpc).toHaveBeenCalledWith(
      rpcName,
      expect.objectContaining({
        p_payload: expect.objectContaining({ teamCode: teamId }),
      }),
    );
  });

  it('devuelve 409 con el mensaje de la RPC al editar el liderazgo de un usuario', async () => {
    const message = 'Cambió el liderazgo del equipo. Reintenta la operación.';
    rpc.mockResolvedValue({ data: null, error: { code: '40001', message } });
    await expect(
      service.changePersonnelRole('empleado-id', { role: 'Arquitecto' }),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: '40001', statusCode: 409, message },
    });
  });

  it('conserva los códigos originales de liderazgo en la edición', async () => {
    rpc.mockResolvedValue({
      error: {
        code: 'P0001',
        details: 'LEADER_CHANGED',
        message: 'El líder cambió',
      },
    });
    await expect(
      service.changePersonnelRole('empleado-id', { role: 'Arquitecto' }),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'LEADER_CHANGED', statusCode: 409 },
    });
  });

  it.each(['Pasante', 'Creador de Bienestar'])(
    'rechaza el rol histórico %s en las escrituras públicas',
    async (role) => {
      await expect(
        service.updatePersonnel('empleado-id', { role }),
      ).rejects.toThrow(`Unsupported personnel role: ${role}`);
      await expect(
        service.createPersonnel({
          name: 'Ana',
          email: 'ana@example.com',
          role,
        }),
      ).rejects.toThrow(`Unsupported personnel role: ${role}`);
      expect(rpc).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['Pasante', 'INTERN'],
    ['Creador de Bienestar', 'WELLBEING_CREATOR'],
  ])(
    'restaura %s con el código %s solo con la opción interna',
    async (role, roleCode) => {
      await service.updatePersonnel(
        'empleado-id',
        { role },
        { allowHistoricalRoles: true },
      );

      expect(rpc).toHaveBeenCalledWith('update_employee_with_assignments', {
        p_payload: { employeeId: 'empleado-id', roleCode },
      });
      expect(service.getPersonnelById).toHaveBeenCalledWith('empleado-id');
    },
  );

  it('envía la versión exacta y solo los campos a restaurar a la RPC', async () => {
    const version = '2026-12-16T12:00:00.123456+00:00';
    await service.restorePersonnelProfile({
      employeeId: 'empleado-id',
      version,
      restoreProfile: {
        roleCode: 'INTERN',
        expectedCurrentRoleCode: 'ARCHITECT',
      },
    });

    expect(rpc).toHaveBeenCalledWith('change_employee_role_with_leadership', {
      p_payload: {
        employeeId: 'empleado-id',
        roleCode: 'INTERN',
        allowHistoricalRoles: true,
        expectedCurrentRoleCode: 'ARCHITECT',
        expectedVersion: version,
      },
    });
  });

  it('entrega la designación confirmada aunque falle la lectura posterior', async () => {
    const designation = {
      teamId: 'equipo-id',
      teamName: 'Beta',
      role: 'Arquitecto',
      action: 'designated',
    } as const;
    const authProfile = {
      email: 'nueva@example.com',
      name: 'Ana',
      status: 'activo',
    };
    rpc.mockResolvedValue({
      data: {
        employeeId: 'empleado-id',
        designation,
        version: '2026-12-16T12:00:00.123456+00:00',
        authProfile,
        restoreProfile: { email: 'anterior@example.com' },
      },
      error: null,
    });
    jest
      .spyOn(service, 'getPersonnelById')
      .mockRejectedValue(new Error('Lectura no disponible'));

    await expect(
      service.changePersonnelRole('empleado-id', {
        role: 'Arquitecto',
        email: 'Nueva@example.com',
      }),
    ).resolves.toEqual({
      personnel: null,
      designation,
      authProfile,
      compensation: {
        employeeId: 'empleado-id',
        version: '2026-12-16T12:00:00.123456+00:00',
        restoreProfile: { email: 'anterior@example.com' },
      },
    });
    expect(service.getPersonnelById).toHaveBeenCalledWith('empleado-id');
  });

  it('compensa solo los datos de acceso si debe conservar el rol', async () => {
    const version = '2026-12-16T12:00:00.123456+00:00';
    await service.restorePersonnelProfile(
      {
        employeeId: 'empleado-id',
        version,
        restoreProfile: {
          roleCode: 'ADMIN',
          expectedCurrentRoleCode: 'ARCHITECT',
          email: 'anterior@example.com',
          fullName: 'Ana',
          status: 'active',
          terminatedAt: null,
        },
      },
      false,
    );

    expect(rpc).toHaveBeenCalledWith('change_employee_role_with_leadership', {
      p_payload: {
        employeeId: 'empleado-id',
        expectedVersion: version,
        allowHistoricalRoles: true,
        email: 'anterior@example.com',
        fullName: 'Ana',
        status: 'active',
        terminatedAt: null,
      },
    });
  });

  it('conserva el código de un rol vigente sin opciones', async () => {
    await service.updatePersonnel('empleado-id', { role: 'Ingeniero de QA' });

    expect(rpc).toHaveBeenCalledWith('update_employee_with_assignments', {
      p_payload: { employeeId: 'empleado-id', roleCode: 'QA_ENGINEER' },
    });
  });
});

describe('SupabaseDataService: identidad del empleado', () => {
  it.each(['px4vN55npYtPR3YnEERp', null])(
    'conserva el id público y expone el UUID con employee_code=%s',
    async (employeeCode) => {
      const employeeId = '11111111-1111-4111-8111-111111111111';
      const employee = {
        id: employeeId,
        employee_code: employeeCode,
        full_name: 'Ana',
        email: 'ana@example.com',
        status: 'active',
      };
      const from = jest.fn((table: string) => {
        const result = {
          data: table === 'employees' ? [employee] : [],
          error: null,
        };
        const query = {
          select: jest.fn().mockReturnThis(),
          is: jest.fn().mockReturnThis(),
          order: jest.fn().mockReturnThis(),
          in: jest.fn().mockReturnThis(),
          eq: jest.fn().mockReturnThis(),
          then: (resolve: (value: typeof result) => unknown) =>
            Promise.resolve(result).then(resolve),
        };
        return query;
      });
      const module = await Test.createTestingModule({
        providers: [
          SupabaseDataService,
          { provide: OrganizationRepository, useValue: {} },
          {
            provide: SupabaseClient,
            useValue: { getV2Client: () => ({ from }) },
          },
          { provide: TeamDirectoryRepository, useValue: {} },
          { provide: NavigationRepository, useValue: {} },
        ],
      }).compile();
      await expect(
        module.get(SupabaseDataService).getPersonnel(),
      ).resolves.toEqual([
        expect.objectContaining({ id: employeeCode ?? employeeId, employeeId }),
      ]);
    },
  );
});
