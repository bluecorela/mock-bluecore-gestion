import { ForbiddenException } from '@nestjs/common';
import { SupabaseDataService } from './supabase-data.service';
import { SupabaseClient } from './supabase.client';
import { TeamDirectoryRepository } from './repositories/team-directory.repository';
import { NavigationRepository } from './repositories/navigation.repository';
import { OrganizationRepository } from '../organization/repositories/organization.repository';
import { AuthenticatedUser } from '../auth/interfaces/auth-user.interface';
import { AuthGuard } from '../auth/auth.guard';
import { Test } from '@nestjs/testing';
import { OtoController } from '../oto/oto.controller';
import { OtoService } from '../oto/oto.service';
import { PerformanceController } from '../performance/performance.controller';
import { PerformanceService } from '../performance/performance.service';

describe('Autorización heredada', () => {
  it('niega un equipo inactivo a un integrante y deja al Admin consultar el historial', async () => {
    const query = {
      select: () => query,
      eq: jest.fn(() => query),
      is: () => query,
      maybeSingle: async () => ({ data: null, error: null }),
    };
    const isEmployeeInTeam = jest.fn().mockResolvedValue(true);
    const service = new SupabaseDataService(
      {
        getV2Client: () => ({ from: () => query }),
      } as unknown as SupabaseClient,
      {} as TeamDirectoryRepository,
      {} as NavigationRepository,
      { isEmployeeInTeam } as unknown as OrganizationRepository,
    );
    const member = {
      employeeId: 'id',
      role: 'Arquitecto',
    } as AuthenticatedUser;
    await expect(
      service.assertLegacyTeamAccess('code', member),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(query.eq).toHaveBeenCalledWith('status', 'active');
    expect(isEmployeeInTeam).not.toHaveBeenCalled();
    await expect(
      service.assertLegacyTeamAccess('code', { ...member, role: 'Admin' }),
    ).resolves.toBeUndefined();
  });

  it('propaga errores de resolución sin conceder acceso', async () => {
    const query = {
      select: () => query,
      eq: () => query,
      is: () => query,
      maybeSingle: async () => ({ data: null, error: new Error('database') }),
    };
    const service = new SupabaseDataService(
      {
        getV2Client: () => ({ from: () => query }),
      } as unknown as SupabaseClient,
      {} as TeamDirectoryRepository,
      {} as NavigationRepository,
      {} as OrganizationRepository,
    );
    await expect(
      service.assertLegacyTeamAccess('code', {
        employeeId: 'id',
      } as AuthenticatedUser),
    ).rejects.toThrow('database');
  });
});

describe('Escrituras de evaluaciones en equipos inactivos', () => {
  const team = {
    id: 'uuid-equipo',
    code: 'equipo',
    name: 'Equipo',
    status: 'inactive',
  };
  function readQuery(data: object | null) {
    return {
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      is: jest.fn().mockReturnThis(),
      in: jest.fn().mockReturnThis(),
      order: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      not: jest.fn().mockReturnThis(),
      maybeSingle: jest.fn().mockResolvedValue({ data, error: null }),
    };
  }
  const from = jest.fn((table: string) => {
    if (table === 'teams') return readQuery(team);
    if (table === 'performance_cycles') {
      return readQuery({ id: 'ciclo', status: 'enabled', enabled_by: null });
    }
    throw new Error(`Consulta inesperada: ${table}`);
  });
  const rpc = jest.fn();
  const isEmployeeInTeam = jest.fn();
  const admin: AuthenticatedUser = {
    role: 'Admin',
    name: 'Evaluador',
  } as AuthenticatedUser;
  const evaluation = {
    teamId: team.code,
    evaluatorName: admin.name!,
    engineerName: 'Colaborador',
    period: 'Diciembre',
  };
  const inactive = {
    status: 409,
    response: { code: 'TEAM_INACTIVE', statusCode: 409 },
  };
  const otoEvaluation = {
    ...evaluation,
    reflectionQuestions: {},
    softSkills: {},
    finalSummary: {},
    summary: {
      totalAssignedTasks: 0,
      assignedDeliveredPercentage: 0,
      deliveredReturnedPercentage: 0,
      codeQualityPercentage: 0,
      averageFinalTotal: 0,
    },
  };
  const performanceEvaluation = {
    ...evaluation,
    answers: {},
    achievements: '',
    additionalObservations: '',
    growthPotential: '',
    feedbackConfirmed: true,
  };
  let oto: OtoController;
  let performance: PerformanceController;

  beforeEach(async () => {
    jest.clearAllMocks();
    isEmployeeInTeam.mockResolvedValue(true);
    const module = await Test.createTestingModule({
      controllers: [OtoController, PerformanceController],
      providers: [
        OtoService,
        PerformanceService,
        SupabaseDataService,
        {
          provide: SupabaseClient,
          useValue: { getV2Client: () => ({ from, rpc }) },
        },
        { provide: OrganizationRepository, useValue: { isEmployeeInTeam } },
        { provide: TeamDirectoryRepository, useValue: {} },
        { provide: NavigationRepository, useValue: {} },
      ],
    })
      .overrideGuard(AuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    oto = module.get(OtoController);
    performance = module.get(PerformanceController);
  });

  it.each(['Admin', 'Arquitecto'] as const)(
    'rechaza guardar One to One y Performance con rol %s',
    async (role) => {
      const user = { ...admin, role, employeeId: 'uuid-evaluador' };
      await expect(oto.save(otoEvaluation, user)).rejects.toMatchObject(
        inactive,
      );
      await expect(
        performance.save(performanceEvaluation, user),
      ).rejects.toMatchObject(inactive);
      if (role === 'Admin') expect(isEmployeeInTeam).not.toHaveBeenCalled();
      else {
        expect(isEmployeeInTeam).toHaveBeenCalledTimes(2);
        expect(isEmployeeInTeam).toHaveBeenCalledWith(user.employeeId, team.id);
      }
      expect(from.mock.calls).toEqual([['teams'], ['teams']]);
      expect(rpc).not.toHaveBeenCalled();
    },
  );

  it('responde 403 sin el nombre del equipo si no hay membresía vigente', async () => {
    isEmployeeInTeam.mockResolvedValue(false);
    const user = { ...admin, role: 'Arquitecto', employeeId: 'uuid-ajeno' };
    for (const result of [
      oto.save(otoEvaluation, user),
      performance.save(performanceEvaluation, user),
    ]) {
      await expect(result).rejects.toMatchObject({
        status: 403,
        response: { message: 'No tiene acceso a este equipo' },
      });
    }
    expect(isEmployeeInTeam).toHaveBeenCalledWith(user.employeeId, team.id);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('rechaza habilitar antes de consultar si ya existe un ciclo activo', async () => {
    await expect(
      performance.enable({ teamId: team.code }, admin),
    ).rejects.toMatchObject(inactive);
    expect(from.mock.calls).toEqual([['teams']]);
  });

  it('permite al Admin consultar el ciclo existente del equipo inactivo', async () => {
    await expect(
      performance.getActiveEnablement(team.code, admin),
    ).resolves.toMatchObject({ id: 'ciclo', teamId: team.code });
  });

  it.each(['sesión One to One', 'ciclo', 'evaluación Performance'] as const)(
    'devuelve 409 con TEAM_INACTIVE si Supabase rechaza el alta de %s',
    async (kind) => {
      const error = {
        code: 'P0001',
        details: 'TEAM_INACTIVE',
        message: 'El equipo Equipo está inactivo',
      };
      const insert = jest.fn(() => ({
        select: () => ({ single: async () => ({ data: null, error }) }),
      }));
      const originalFrom = from.getMockImplementation()!;
      from.mockImplementation((table) => {
        switch (table) {
          case 'teams':
            return readQuery({ ...team, status: 'active' });
          case 'employees':
            return {
              ...readQuery(null),
              ilike: (_column: string, name: string) =>
                readQuery({ id: name, full_name: name }),
            };
          case 'evaluation_templates':
          case 'evaluation_template_versions':
            return readQuery({ id: table });
          case 'one_to_one_sessions':
            return { ...readQuery(null), insert };
          case 'performance_cycles':
            return {
              ...readQuery(kind === 'ciclo' ? null : { id: 'ciclo' }),
              insert,
            };
          case 'team_memberships': {
            const query = readQuery(null);
            query.eq
              .mockReturnValueOnce(query)
              .mockResolvedValueOnce({ data: [] });
            return query;
          }
          case 'roles': {
            const query = readQuery(null);
            query.in.mockResolvedValueOnce({ data: [] });
            return query;
          }
          default:
            return originalFrom(table);
        }
      });
      rpc.mockResolvedValueOnce({ data: null, error });
      try {
        const result =
          kind === 'sesión One to One'
            ? oto.save({ ...otoEvaluation, evaluationNumber: 1 }, admin)
            : kind === 'ciclo'
              ? performance.enable({ teamId: team.code }, admin)
              : performance.save(
                  { ...performanceEvaluation, evaluationNumber: 1 },
                  admin,
                );
        await expect(result).rejects.toMatchObject({
          ...inactive,
          response: { ...inactive.response, message: error.message },
        });
        if (kind === 'evaluación Performance') {
          expect(rpc).toHaveBeenCalledWith('save_performance_evaluation', {
            p_payload: expect.objectContaining({ teamId: team.id }),
          });
        } else {
          expect(insert).toHaveBeenCalledWith(
            expect.objectContaining({ team_id: team.id }),
          );
        }
      } finally {
        from.mockImplementation(originalFrom);
      }
    },
  );
});
