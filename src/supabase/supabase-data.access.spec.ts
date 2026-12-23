import { ForbiddenException, ValidationPipe } from '@nestjs/common';
import { panamaDate } from '../coverages/panama-date';
import { SupabaseDataService } from './supabase-data.service';
import { SupabaseClient } from './supabase.client';
import { TeamDirectoryRepository } from './repositories/team-directory.repository';
import { NavigationRepository } from './repositories/navigation.repository';
import { OrganizationRepository } from '../organization/repositories/organization.repository';
import { AuthenticatedUser } from '../auth/interfaces/auth-user.interface';
import { AuthGuard } from '../auth/auth.guard';
import { Test } from '@nestjs/testing';
import { CreateOtoEvaluationDto } from '../oto/dto/create-oto-evaluation.dto';
import { OtoController } from '../oto/oto.controller';
import { OtoService } from '../oto/oto.service';
import { CoverageEvaluationsController } from '../performance/coverage-evaluations.controller';
import { OrganizationService } from '../organization/services/organization.service';
import { PerformanceController } from '../performance/performance.controller';
import { PerformanceService } from '../performance/performance.service';
import {
  CreateCoverageEvaluationDto,
  CreatePerformanceEvaluationDto,
  EnablePerformanceDto,
} from '../performance/dto/performance-evaluation.dto';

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
      or: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      not: jest.fn().mockReturnThis(),
      then: (resolve: (value: unknown) => unknown) =>
        Promise.resolve({ data, error: null }).then(resolve),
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
  const progress = (
    ids: string[],
    evaluatedCount = 0,
    coverageEvaluationIds: string[] = [],
  ) => ({
    data: {
      pendingEmployeeIds: ids,
      evaluatedCount,
      totalExpected: evaluatedCount + ids.length,
      coverageEvaluationIds,
    },
    error: null,
  });
  const isEmployeeInTeam = jest.fn();
  const findTeamLeaders = jest.fn();
  const findActiveTeamMemberIds = jest.fn();
  let dataService: SupabaseDataService;
  const admin: AuthenticatedUser = {
    role: 'Admin',
    employeeId: 'admin',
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
    cycleId: 'ciclo',
    answers: {},
    achievements: '',
    additionalObservations: '',
    growthPotential: '',
    feedbackConfirmed: true,
  };
  let oto: OtoController;
  let performance: PerformanceController;
  let coverage: CoverageEvaluationsController;

  beforeEach(async () => {
    jest.clearAllMocks();
    rpc.mockImplementation(async (name) => {
      if (name === 'performance_reference_cycles') {
        return {
          data: [{ id: 'ciclo', status: 'enabled', team_id: team.id }],
          error: null,
        };
      }
      return progress([]);
    });
    isEmployeeInTeam.mockResolvedValue(true);
    findTeamLeaders.mockResolvedValue({
      architect: { id: 'uuid-evaluador' },
      scrumMaster: { id: 'uuid-sm' },
    });
    findActiveTeamMemberIds.mockResolvedValue(['Colaborador']);
    const module = await Test.createTestingModule({
      controllers: [
        OtoController,
        PerformanceController,
        CoverageEvaluationsController,
      ],
      providers: [
        OrganizationService,
        OtoService,
        PerformanceService,
        SupabaseDataService,
        {
          provide: SupabaseClient,
          useValue: { getV2Client: () => ({ from, rpc }) },
        },
        {
          provide: OrganizationRepository,
          useValue: {
            isEmployeeInTeam,
            findTeamLeaders,
            findActiveTeamMemberIds,
          },
        },
        {
          provide: TeamDirectoryRepository,
          useValue: { getTeam: async (id: string) => ({ id, name: id }) },
        },
        { provide: NavigationRepository, useValue: {} },
      ],
    })
      .overrideGuard(AuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    dataService = module.get(SupabaseDataService);
    oto = module.get(OtoController);
    performance = module.get(PerformanceController);
    coverage = module.get(CoverageEvaluationsController);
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
      expect(isEmployeeInTeam).not.toHaveBeenCalled();
      if (role === 'Admin') expect(findTeamLeaders).not.toHaveBeenCalled();
      else {
        expect(findTeamLeaders).toHaveBeenCalledTimes(2);
        expect(findTeamLeaders).toHaveBeenCalledWith(team.id);
      }
      expect(from.mock.calls).toEqual([['teams'], ['teams']]);
      expect(rpc).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['Arquitecto', 'arquitecto-integrante'],
    ['Scrum Master', 'sm-integrante'],
    ['Scrum Master', 'uuid-sm'],
  ])(
    'responde 403 a %s (%s) aunque tenga acceso de lectura al equipo',
    async (role, employeeId) => {
      const user = { ...admin, role, employeeId };
      const originalFrom = from.getMockImplementation()!;
      from.mockImplementation((table) =>
        table === 'teams'
          ? readQuery({ ...team, status: 'active' })
          : originalFrom(table),
      );
      try {
        for (const call of [
          () => oto.getContext(team.code, user),
          () => oto.getHistory(team.code, user),
          () => oto.save(otoEvaluation, user),
          () => performance.getContext(team.code, user),
          () => performance.getHistory(team.code, user),
          () => performance.getEnablements(team.code, user),
          () => performance.getActiveEnablement(team.code, user),
          () => performance.save(performanceEvaluation, user),
        ]) {
          await expect(call()).rejects.toMatchObject({
            status: 403,
            response: { message: 'No tiene acceso a este equipo' },
          });
        }
      } finally {
        from.mockImplementation(originalFrom);
      }
      expect(findTeamLeaders).toHaveBeenCalledWith(team.id);
      expect(isEmployeeInTeam).not.toHaveBeenCalled();
      expect(rpc).not.toHaveBeenCalled();
    },
  );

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
              ...readQuery([
                {
                  id: 'Colaborador',
                  full_name: 'Colaborador',
                  status: 'active',
                },
              ]),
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
              ...readQuery(
                kind === 'ciclo'
                  ? null
                  : {
                      id: 'ciclo',
                      completed_evaluations: 0,
                      updated_at: '2026-12-16T12:00:00.123456+00:00',
                    },
              ),
              update: () => readQuery({ id: 'ciclo' }),
              insert,
            };
          case 'employee_roles':
            return readQuery([
              { employee_id: 'Colaborador', role_id: 'engineer' },
            ]);
          case 'roles':
            return readQuery([{ id: 'engineer', code: 'SOFTWARE_ENGINEER' }]);
          case 'team_memberships':
          case 'current_absences':
          case 'performance_evaluations':
            return readQuery([]);
          default:
            return originalFrom(table);
        }
      });
      rpc.mockImplementation(async (name) =>
        name === 'performance_reference_cycles'
          ? {
              data:
                kind === 'ciclo' ? [] : [{ id: 'ciclo', status: 'enabled' }],
              error: null,
            }
          : { data: null, error },
      );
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
        } else if (kind === 'ciclo') {
          expect(rpc).toHaveBeenCalledWith(
            'enable_performance_cycle',
            expect.objectContaining({ p_team_id: team.id }),
          );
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
  describe('Elegibilidad de integrantes activos', () => {
    const roles = [
      ['ana', 'ARCHITECT'],
      ['otro-arquitecto', 'ARCHITECT'],
      ['sm', 'SCRUM_MASTER'],
      ['otro-sm', 'SCRUM_MASTER'],
      ['admin', 'ADMIN'],
      ['ingeniera', 'SOFTWARE_ENGINEER'],
      ['estudiante', 'SOFTWARE_ENGINEER'],
      ['qa', 'QA_ENGINEER'],
    ] as const;
    const eligible = ['otro-arquitecto', 'ingeniera', 'estudiante', 'qa'];
    const cycleVersion = '2026-12-16T12:00:00.123456+00:00';
    const insertSession = jest.fn();
    let evaluations: {
      employee_id: string;
      counts_toward_cycle: boolean;
      evaluation_number?: number;
      evaluator_id?: string;
    }[];
    let cycle: {
      id: string;
      status: string;
      completed_evaluations: number;
      expected_evaluations: number;
      updated_at: string;
    };
    let restore: ReturnType<typeof from.getMockImplementation>;

    beforeEach(() => {
      restore = from.getMockImplementation();
      const employees = roles.map(([id]) => ({
        id,
        full_name: id,
        status: 'active',
      }));
      findActiveTeamMemberIds.mockResolvedValue(
        roles.map(([id]) => id).filter((id) => id !== 'sm'),
      );
      findTeamLeaders.mockResolvedValue({
        architect: { id: 'ana' },
        scrumMaster: { id: 'sm' },
      });
      evaluations = [
        { employee_id: 'sm', counts_toward_cycle: true, evaluation_number: 1 },
      ];
      cycle = {
        id: 'ciclo',
        status: 'in_progress',
        completed_evaluations: 1,
        expected_evaluations: 6,
        updated_at: cycleVersion,
      };
      insertSession.mockReset().mockReturnValue({
        select: () => ({
          single: async () => ({ data: { id: 'sesión' }, error: null }),
        }),
      });
      rpc.mockImplementation(async (name) => {
        if (name === 'performance_reference_cycles')
          return { data: [cycle], error: null };
        if (name === 'performance_cycle_progress') {
          const counted = evaluations.filter((row) => row.counts_toward_cycle);
          return progress(
            eligible.filter(
              (id) => !counted.some((row) => row.employee_id === id),
            ),
            counted.length,
          );
        }
        if (name === 'enable_performance_cycle')
          return { data: cycle, error: null };
        return { data: 'evaluación', error: null };
      });
      from.mockImplementation((table) => {
        switch (table) {
          case 'teams':
            return {
              ...readQuery([{ ...team, status: 'active' }]),
              maybeSingle: readQuery({ ...team, status: 'active' }).maybeSingle,
            };
          case 'employees':
            return {
              ...readQuery(employees),
              ilike: (_column: string, name: string) =>
                readQuery({ id: name, full_name: name }),
            };
          case 'employee_roles':
            return readQuery(
              roles.map(([employee_id, role_id]) => ({ employee_id, role_id })),
            );
          case 'roles':
            return readQuery(
              [...new Set(roles.map(([, role]) => role))].map((code) => ({
                id: code,
                code,
              })),
            );
          case 'team_memberships':
            return readQuery(
              employees.map(({ id }) => ({
                employee_id: id,
                team_id: team.id,
              })),
            );
          case 'current_absences':
            return readQuery([{ employee_id: 'ingeniera' }]);
          case 'team_projects':
            return readQuery([]);
          case 'performance_evaluations':
            return readQuery(evaluations);
          case 'evaluation_templates':
          case 'evaluation_template_versions':
            return readQuery({ id: table });
          case 'one_to_one_sessions':
            return { ...readQuery([]), insert: insertSession };
          default:
            throw new Error(`Consulta inesperada: ${table}`);
        }
      });
    });
    afterEach(() => {
      from.mockImplementation(restore!);
      rpc.mockReset();
    });

    it('clasifica a los integrantes y agrega líderes sin membresía directa', async () => {
      const members = await dataService.getEvaluationMembers(team.code);
      expect(
        members.filter((member) => member.evaluable).map((member) => member.id),
      ).toEqual(eligible);
      expect(
        members
          .filter((member) => !member.evaluable)
          .map((member) => member.id),
      ).toEqual(['ana', 'sm', 'otro-sm', 'admin']);
      expect(members.filter((member) => member.optional)).toMatchObject([
        { id: 'ana', leaderRole: 'ARCHITECT', evaluable: false },
        { id: 'sm', leaderRole: 'SCRUM_MASTER', evaluable: false },
        { id: 'otro-sm', leaderRole: 'SCRUM_MASTER', evaluable: false },
      ]);
      expect(members).toContainEqual(
        expect.objectContaining({
          id: 'ingeniera',
          onVacation: true,
          evaluable: true,
        }),
      );
      expect(members).toContainEqual(
        expect.objectContaining({
          id: 'estudiante',
          role: 'Ingeniero de Software',
          evaluable: true,
        }),
      );
    });

    const actors = [
      ['admin', 'Admin', [400, 201, 201, 201, 201, 201]],
      ['ana', 'Arquitecto', [400, 400, 201, 403, 201, 403]],
      ['otro-arquitecto', 'Arquitecto', [403, 403, 403, 403, 403, 403]],
      ['sm', 'Scrum Master', [403, 403, 403, 403, 403, 403]],
      ['ingeniera', 'Ingeniero de Software', [403, 403, 403, 403, 403, 403]],
    ] as const;
    const targets = [
      'admin',
      'ana',
      'otro-arquitecto',
      'sm',
      'ingeniera',
      'otro-sm',
    ];
    it.each(actors)(
      'valida la matriz de evaluados para %s en los dos módulos',
      async (employeeId, role, statuses) => {
        const user = { ...admin, employeeId, role };
        evaluations = [];
        for (const [index, engineerName] of targets.entries()) {
          const status = statuses[index];
          rpc.mockClear();
          insertSession.mockClear();
          const performanceResult = performance.save(
            { ...performanceEvaluation, engineerName, evaluationNumber: 1 },
            user,
          );
          const otoResult = () =>
            oto.save(
              { ...otoEvaluation, engineerName, evaluationNumber: 1 },
              user,
            );
          if (status === 201) {
            const counts = eligible.includes(engineerName);
            await expect(performanceResult).resolves.toMatchObject({
              ok: true,
            });
            await expect(otoResult()).resolves.toMatchObject({ ok: true });
            expect(rpc).toHaveBeenCalledWith('save_performance_evaluation', {
              p_payload: expect.objectContaining({
                employeeId: engineerName,
                evaluatorId: employeeId,
                countsTowardCycle: counts,
              }),
            });
            expect(insertSession).toHaveBeenCalledWith(
              expect.objectContaining({
                employee_id: engineerName,
                evaluator_id: employeeId,
                counts_toward_cycle: counts,
              }),
            );
          } else {
            await expect(performanceResult).rejects.toMatchObject({ status });
            await expect(otoResult()).rejects.toMatchObject({ status });
            expect(rpc).not.toHaveBeenCalledWith(
              'save_performance_evaluation',
              expect.anything(),
            );
            expect(insertSession).not.toHaveBeenCalled();
          }
        }
      },
    );

    function saveFor(engineerName: string) {
      return performance.save(
        { ...performanceEvaluation, engineerName, evaluationNumber: 1 },
        admin,
      );
    }

    it.each([
      ['otro-arquitecto', true],
      ['sm', false],
    ])(
      'numera el One to One de %s solo dentro de su tipo',
      async (engineerName, counts) => {
        const base = from.getMockImplementation()!;
        const sessions = {
          ...readQuery({ evaluation_number: 3 }),
          insert: insertSession,
        };
        from.mockImplementation((table) =>
          table === 'one_to_one_sessions' ? sessions : base(table),
        );
        await expect(
          oto.save(
            { ...otoEvaluation, engineerName, evaluationNumber: undefined },
            admin,
          ),
        ).resolves.toMatchObject({ evaluationNumber: 4 });
        expect(sessions.eq).toHaveBeenCalledWith('counts_toward_cycle', counts);
      },
    );

    it.each([
      ['sm', false],
      ['otro-arquitecto', true],
    ])(
      'avisa cuando cambia el tipo para %s antes de validar el resumen',
      async (engineerName, onDemand) => {
        const body: CreateOtoEvaluationDto = await new ValidationPipe({
          whitelist: true,
          forbidNonWhitelisted: true,
          transform: true,
        }).transform(
          {
            ...otoEvaluation,
            engineerName,
            onDemand,
            summary: onDemand ? undefined : 'Resumen inválido',
          },
          {
            type: 'body',
            metatype: CreateOtoEvaluationDto,
          },
        );
        await expect(oto.save(body, admin)).rejects.toMatchObject({
          status: 409,
          response: {
            code: 'EVALUATION_KIND_CHANGED',
            message: expect.stringMatching(
              /cambió.*no se guardó nada.*se actualizaron los datos/i,
            ),
          },
        });
        expect(insertSession).not.toHaveBeenCalled();
      },
    );

    it.each([null, 'false', 0])(
      'rechaza onDemand no booleano (%j)',
      async (onDemand) => {
        await expect(
          new ValidationPipe({ whitelist: true, transform: true }).transform(
            {
              ...otoEvaluation,
              onDemand,
            },
            { type: 'body', metatype: CreateOtoEvaluationDto },
          ),
        ).rejects.toMatchObject({ status: 400 });
        expect(insertSession).not.toHaveBeenCalled();
      },
    );

    it('mantiene el 403 del Arquitecto si el integrante pasó a ser líder', async () => {
      const architect = { ...admin, employeeId: 'ana', role: 'Arquitecto' };
      const body = { ...otoEvaluation, engineerName: 'sm', onDemand: false };
      await expect(oto.save(body, architect)).rejects.toMatchObject({
        status: 403,
      });
      expect(insertSession).not.toHaveBeenCalled();
    });

    it.each([
      [[2, 3, 4], 2, 4],
      [[1, 3, 4], 1, 4],
      [[1, 2, 3], 1, 3],
      [[3], 3, 3],
    ])(
      'guarda los extremos reales del bloque %j',
      async (numbers, first, last) => {
        const sprints = {
          ...readQuery(
            numbers.map((sprint_number) => ({
              id: `sprint-${sprint_number}`,
              sprint_number,
            })),
          ),
          gte: jest.fn().mockReturnThis(),
          lte: jest.fn().mockReturnThis(),
        };
        const base = from.getMockImplementation()!;
        from.mockImplementation((table) =>
          table === 'sprints' ? sprints : base(table),
        );
        const period = `Sprint ${first} al Sprint ${last}`;
        const body = {
          ...otoEvaluation,
          engineerName: 'otro-arquitecto',
          onDemand: false,
          period,
          evaluationNumber: 1,
        };
        if (first !== last) {
          await expect(
            oto.save(
              { ...body, period: `Sprint ${last} al Sprint ${last}` },
              admin,
            ),
          ).rejects.toMatchObject({ status: 400 });
          expect(insertSession).not.toHaveBeenCalled();
        }
        await expect(oto.save(body, admin)).resolves.toMatchObject({
          ok: true,
        });
        expect(sprints.eq).toHaveBeenCalledWith('team_id', team.id);
        expect(sprints.gte).toHaveBeenCalledWith('sprint_number', 1);
        expect(sprints.lte).toHaveBeenCalledWith('sprint_number', 4);
        expect(insertSession).toHaveBeenCalledWith(
          expect.objectContaining({
            period,
            sprint_from_id: `sprint-${first}`,
            sprint_to_id: `sprint-${last}`,
          }),
        );
      },
    );

    it('guarda en el mismo ciclo abierto que usa el contexto', async () => {
      await expect(
        dataService.getActiveEnablement(team.code),
      ).resolves.toMatchObject({
        id: cycle.id,
      });
      await expect(saveFor('otro-arquitecto')).resolves.toMatchObject({
        ok: true,
      });
      expect(rpc).toHaveBeenCalledWith('save_performance_evaluation', {
        p_payload: expect.objectContaining({ cycleId: cycle.id }),
      });
    });

    it('permite una evaluación requerida después de una opcional y evita la colisión de número', async () => {
      evaluations = [
        {
          employee_id: 'otro-arquitecto',
          evaluator_id: 'otro-evaluador',
          counts_toward_cycle: false,
          evaluation_number: 1,
        },
      ];
      await expect(saveFor('otro-arquitecto')).resolves.toMatchObject({
        evaluationNumber: 2,
      });
      expect(rpc).toHaveBeenCalledWith('save_performance_evaluation', {
        p_payload: expect.objectContaining({
          countsTowardCycle: true,
          evaluationNumber: 2,
        }),
      });
    });

    it('mantiene el 409 para un integrante ya evaluado', async () => {
      evaluations.push({
        employee_id: 'otro-arquitecto',
        counts_toward_cycle: true,
      });
      await expect(saveFor('otro-arquitecto')).rejects.toMatchObject({
        status: 409,
        message: 'El integrante ya fue evaluado en este ciclo',
      });
      expect(rpc).not.toHaveBeenCalledWith(
        'save_performance_evaluation',
        expect.anything(),
      );
    });

    it('una opcional solo da 409 si la registró el mismo evaluador', async () => {
      evaluations.push({
        employee_id: 'sm',
        counts_toward_cycle: false,
        evaluator_id: 'otro-admin',
        evaluation_number: 1,
      });
      await expect(saveFor('sm')).resolves.toMatchObject({
        evaluationNumber: 2,
      });
      evaluations.push({
        employee_id: 'sm',
        counts_toward_cycle: false,
        evaluator_id: admin.employeeId!,
        evaluation_number: 2,
      });
      rpc.mockClear();
      await expect(saveFor('sm')).rejects.toMatchObject({
        status: 409,
        message:
          'Ya registraste una evaluación opcional para esta persona en este ciclo',
      });
      expect(rpc).not.toHaveBeenCalledWith(
        'save_performance_evaluation',
        expect.anything(),
      );
    });

    it('mapea el conflicto de unicidad de la RPC a 409', async () => {
      const original = rpc.getMockImplementation()!;
      rpc.mockImplementation((name, args) =>
        name === 'save_performance_evaluation'
          ? Promise.resolve({ data: null, error: { code: '23505' } })
          : original(name, args),
      );
      await expect(saveFor('otro-arquitecto')).rejects.toMatchObject({
        status: 409,
      });
    });

    it('envía a la RPC la versión íntegra del ciclo para validar bajo bloqueo', async () => {
      await expect(saveFor('otro-arquitecto')).resolves.toMatchObject({
        ok: true,
      });
      expect(rpc).toHaveBeenCalledWith('save_performance_evaluation', {
        p_payload: expect.objectContaining({ cycleVersion }),
      });
    });

    it('devuelve la misma habilitación hasta que se confirme explícitamente', async () => {
      evaluations = eligible.map((employee_id) => ({
        employee_id,
        counts_toward_cycle: true,
      }));
      await expect(
        performance.enable({ teamId: team.code }, admin),
      ).resolves.toMatchObject({
        id: cycle.id,
        pendingEmployeeIds: [],
      });
      await expect(
        performance.enable({ teamId: team.code }, admin),
      ).resolves.toMatchObject({ id: cycle.id });
      expect(rpc).not.toHaveBeenCalledWith(
        'enable_performance_cycle',
        expect.anything(),
      );
      await performance.enable(
        { teamId: team.code, confirmNew: true, cycleId: cycle.id },
        admin,
      );
      expect(rpc).toHaveBeenCalledWith('enable_performance_cycle', {
        p_team_id: team.id,
        p_admin_id: admin.employeeId,
        p_reference_id: cycle.id,
        p_confirm_new: true,
      });
    });

    it('permite evaluar un líder en el ciclo de referencia cerrado y rechaza una requerida', async () => {
      cycle.status = 'completed';
      await expect(saveFor('otro-sm')).resolves.toMatchObject({ ok: true });
      await expect(saveFor('ingeniera')).rejects.toMatchObject({ status: 409 });
      expect(rpc).toHaveBeenCalledWith('save_performance_evaluation', {
        p_payload: expect.objectContaining({
          cycleId: cycle.id,
          countsTowardCycle: false,
        }),
      });
    });
  });
  describe('Evaluaciones del Pool y de coberturas', () => {
    const pool = {
      id: 'uuid-pool',
      code: 'pool-de-vacaciones',
      name: 'Pool',
      status: 'active',
    };
    const destination = { ...team, status: 'active' };
    const architect = { ...admin, employeeId: 'architect', role: 'Arquitecto' };
    const otherArchitect = { ...architect, employeeId: 'other-architect' };
    const today = panamaDate();
    const replacement = 'abcdefab-1234-4abc-8abc-abcdefabcdef';
    const otherTeam = { id: 'otro', code: 'otro-equipo', name: 'Otro equipo' };
    const cycle = {
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      created_at: '2026-01-01T12:00:00Z',
      period_start: '2026-01-01',
      period_end: today,
      status: 'enabled',
      completed_evaluations: 0,
      expected_evaluations: 1,
    };
    const period = {
      id: 'ended-coverage',
      employee_id: replacement,
      team_id: destination.id,
      cancelled_at: null,
      start_date: '2026-01-02',
      end_date: '2026-01-15',
      team: { code: destination.code, name: destination.name },
    };
    const evaluationRow = {
      id: 'mine',
      team_id: destination.id,
      cycle_id: cycle.id,
      employee_id: replacement,
      evaluator_id: architect.employeeId,
      counts_toward_cycle: false,
      evaluation_number: 1,
      metadata: { coverageId: period.id, coverageTeamId: destination.id },
      evaluated_at: '2026-12-20T15:00:00Z',
      evaluator: { full_name: 'Arquitecto destino' },
      team: {
        id: destination.id,
        code: destination.code,
        name: destination.name,
      },
    };
    const input = {
      employeeId: replacement,
      cycleId: cycle.id,
      period: 'Diciembre',
      answers: { pregunta: { score: 5 } },
      evaluationNumber: 1,
      achievements: 'Logros',
      additionalObservations: 'Observaciones',
      growthPotential: 'Potencial',
      feedbackConfirmed: true,
    };
    const regularInput = {
      ...input,
      cycleId: 'pool-cycle',
      teamId: pool.code,
      engineerName: replacement,
      evaluatorName: 'Ignorado',
    };
    const insert = jest.fn();
    let coverages: (
      | typeof period
      | (Omit<typeof period, 'cancelled_at'> & { cancelled_at: string })
    )[];
    type Row = Omit<typeof evaluationRow, 'metadata'> & {
      metadata: {
        coverageId?: string;
        coverageTeamId?: string;
        generalPoolAfterClose?: boolean;
        leaderEvaluation?: boolean;
      };
    };
    let evaluationRows: Row[];
    let sessionRows: Row[];
    let cycles: (typeof cycle & { team_id: string })[];
    let readStories: jest.Mock;

    function readRows<T extends object>(rows: T[]) {
      let selection = rows;
      const query = {
        ...readQuery(rows),
        eq: jest.fn((key: string, value: unknown) => {
          selection = selection.filter((row) => {
            const field = (row as Record<string, unknown>)[key];
            return key === 'employee_id' && typeof value === 'string'
              ? field === value.toLowerCase()
              : field === value;
          });
          return query;
        }),
        or: jest.fn((filter: string) => {
          selection = selection.filter((row) => {
            const evaluation = row as unknown as Row;
            if (filter.startsWith('metadata->>coverageId.not.is.null')) {
              return (
                !!evaluation.metadata.coverageId ||
                evaluation.counts_toward_cycle
              );
            }
            if (!evaluation.metadata.coverageId)
              return evaluation.counts_toward_cycle;
            const owner = filter.match(/evaluator_id\.eq\.([^,)]+)/)?.[1];
            return evaluation.evaluator_id === owner;
          });
          return query;
        }),
        not: jest.fn((key: string) => {
          if (key === 'metadata->>coverageId') {
            selection = selection.filter(
              (row) =>
                !!(row as { metadata?: { coverageId?: string } }).metadata
                  ?.coverageId,
            );
          }
          return query;
        }),
        is: jest.fn((key: string, value: unknown) => {
          selection = selection.filter(
            (row) => (row as Record<string, unknown>)[key] === value,
          );
          return query;
        }),
        in: jest.fn((key: string, values: unknown[]) => {
          selection = selection.filter((row) =>
            values.includes((row as Record<string, unknown>)[key]),
          );
          return query;
        }),
        lte: jest.fn((key: string, value: string) => {
          selection = selection.filter(
            (row) => (row as Record<string, string>)[key] <= value,
          );
          return query;
        }),
        gte: jest.fn((key: string, value: string) => {
          selection = selection.filter(
            (row) => (row as Record<string, string>)[key] >= value,
          );
          return query;
        }),
        returns: jest.fn(() => query),
        then: (resolve: (value: unknown) => unknown) =>
          Promise.resolve({ data: selection, error: null }).then(resolve),
        maybeSingle: jest.fn(async () => ({
          data: selection[0] ?? null,
          error: null,
        })),
      };
      return query;
    }

    beforeEach(() => {
      coverages = [
        period,
        { ...period, employee_id: 'other-team', team_id: 'otro' },
        {
          ...period,
          employee_id: 'before-cycle',
          start_date: '2025-11-01',
          end_date: '2025-11-15',
        },
        { ...period, employee_id: 'cancelled', cancelled_at: today },
        {
          ...period,
          employee_id: 'future',
          start_date: '2099-01-01',
          end_date: '2099-01-15',
        },
      ];
      cycles = [
        { ...cycle, id: 'pool-cycle', team_id: pool.id },
        { ...cycle, team_id: destination.id },
        {
          ...cycle,
          id: 'previous',
          team_id: destination.id,
          status: 'completed',
        },
      ];
      evaluationRows = [];
      sessionRows = [];
      findTeamLeaders.mockImplementation(async (id) =>
        id === destination.id
          ? {
              architect: {
                id: architect.employeeId,
                fullName: 'Arquitecto destino',
              },
              scrumMaster: { id: 'sm' },
            }
          : { architect: null, scrumMaster: null },
      );
      findActiveTeamMemberIds.mockImplementation(async (id) =>
        id === pool.id ? [replacement, 'pool-sm'] : ['engineer'],
      );
      insert.mockReturnValue({
        select: () => ({
          single: async () => ({ data: { id: 'session' }, error: null }),
        }),
      });
      readStories = jest.fn(() => {
        const query = readQuery([
          {
            id: 'hu',
            code: 'HU-1',
            name: 'HU terminada',
            status: 'completed',
            story_points: 3,
            sprint: { id: 'sprint', name: 'Sprint-1', sprint_number: 1 },
          },
        ]);
        return {
          ...query,
          lte: jest.fn().mockReturnThis(),
          gte: jest.fn().mockReturnThis(),
          neq: jest.fn().mockReturnThis(),
          returns: jest.fn().mockReturnThis(),
        };
      });
      from.mockImplementation((table) => {
        switch (table) {
          case 'teams':
            return readRows(
              [destination, pool, { ...otherTeam, status: 'active' }].map(
                (row) => ({ ...row, deleted_at: null }),
              ),
            );
          case 'team_coverage_assignments':
            return readRows(coverages);
          case 'performance_cycles':
            return readRows(cycles);
          case 'performance_evaluations':
            return readRows(
              evaluationRows.map((row) => ({
                ...row,
                coverage_id: row.metadata.coverageId ?? null,
                coverage_team_id: row.metadata.coverageTeamId ?? null,
                general_pool_after_close:
                  row.metadata.generalPoolAfterClose ?? null,
                leader_evaluation: row.metadata.leaderEvaluation ?? null,
              })),
            );
          case 'one_to_one_sessions':
            return { ...readRows(sessionRows), insert };
          case 'sprint_user_stories':
            return readStories();
          case 'evaluation_templates':
          case 'evaluation_template_versions':
            return readQuery({ id: table });
          case 'employee_roles':
            return readQuery([
              { employee_id: 'covering-sm', role_id: 'SCRUM_MASTER' },
              { employee_id: 'pool-sm', role_id: 'SCRUM_MASTER' },
              { employee_id: replacement, role_id: 'SOFTWARE_ENGINEER' },
            ]);
          case 'roles':
            return readQuery([
              { id: 'SCRUM_MASTER', code: 'SCRUM_MASTER' },
              { id: 'SOFTWARE_ENGINEER', code: 'SOFTWARE_ENGINEER' },
            ]);
          case 'performance_answers':
            return readRows([
              { evaluation_id: 'mine', question_key: 'pregunta', score: 5 },
              { evaluation_id: 'other', question_key: 'pregunta', score: 1 },
            ]);
          case 'team_memberships':
          case 'current_absences':
          case 'sprints':
            return readQuery([]);
          case 'employees':
            return readRows(
              [
                replacement,
                'architect',
                'other-architect',
                'sm',
                'engineer',
                'covering-sm',
                'pool-sm',
                'before-cycle',
              ].map((id) => ({
                id,
                full_name: id,
                status: 'active',
                deleted_at: null,
              })),
            );
          default:
            throw new Error(`Consulta inesperada: ${table}`);
        }
      });
      jest
        .spyOn(dataService, 'getPerformanceConfig')
        .mockResolvedValue({ questions: [], answers: {} });
      jest
        .spyOn(dataService, 'getOtoConfig')
        .mockResolvedValue({ sections: [] });
      rpc.mockImplementation(async (name, args) => {
        if (name === 'performance_reference_cycles') {
          return {
            data: cycles.filter((row) => row.team_id === args.p_team_id),
            error: null,
          };
        }
        if (name === 'performance_cycle_progress') {
          const credit = evaluationRows
            .filter(
              (row) =>
                row.team_id === destination.id && row.metadata.coverageId,
            )
            .map((row) => row.id);
          return args.p_team_id === pool.id
            ? progress(
                credit.length ? [] : [replacement],
                credit.length ? 1 : 0,
                credit,
              )
            : progress(['engineer']);
        }
        if (name === 'enable_performance_cycle') {
          const reference = cycles.find(
            (row) => row.team_id === args.p_team_id,
          );
          const current =
            args.p_reference_id === reference?.id
              ? { ...reference, id: 'un-ciclo-más' }
              : reference;
          return { data: current, error: null };
        }
        return { data: 'nueva-evaluación', error: null };
      });
    });

    afterEach(() => {
      jest.restoreAllMocks();
      from.mockImplementation((table) => {
        if (table === 'teams') return readQuery(team);
        if (table === 'performance_cycles') {
          return readQuery({
            id: 'ciclo',
            status: 'enabled',
            enabled_by: null,
          });
        }
        throw new Error(`Consulta inesperada: ${table}`);
      });
      rpc.mockReset();
    });

    it('vincula los tres POST al ciclo visto en el formulario o la confirmación', async () => {
      const cycleId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
      const query = { teamId: destination.id };
      const stale = {
        status: 409,
        message: 'El ciclo de Desempeño ya no es el ciclo de referencia',
      };
      await expect(
        performance.save({ ...regularInput, cycleId }, admin),
      ).rejects.toMatchObject(stale);
      await expect(
        coverage.save(query, { ...input, cycleId }, architect),
      ).rejects.toMatchObject(stale);
      expect(rpc).not.toHaveBeenCalledWith(
        'save_performance_evaluation',
        expect.anything(),
      );
      await expect(
        performance.enable(
          {
            teamId: destination.code,
            confirmNew: true,
            cycleId,
          },
          admin,
        ),
      ).resolves.toMatchObject({ id: cycle.id });
      expect(rpc).toHaveBeenCalledWith(
        'enable_performance_cycle',
        expect.objectContaining({
          p_reference_id: cycleId,
        }),
      );
    });

    it('exige cycleId en ambos guardados y en la confirmación de una habilitación', async () => {
      const pipe = new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      });
      const { employeeId, cycleId, ...answers } = input;
      const requests = [
        [CreateCoverageEvaluationDto, { ...answers, employeeId }],
        [
          CreatePerformanceEvaluationDto,
          {
            ...answers,
            teamId: pool.code,
            engineerName: replacement,
            evaluatorName: admin.name,
          },
        ],
        [EnablePerformanceDto, { teamId: destination.code, confirmNew: true }],
      ] as const;
      for (const [metatype, body] of requests) {
        const metadata = { type: 'body', metatype } as const;
        await expect(pipe.transform(body, metadata)).rejects.toMatchObject({
          status: 400,
          response: { message: [expect.stringContaining('cycleId')] },
        });
        await expect(
          pipe.transform({ ...body, cycleId }, metadata),
        ).resolves.toMatchObject({ cycleId });
      }
      await expect(
        pipe.transform(
          { teamId: destination.code },
          { type: 'body', metatype: EnablePerformanceDto },
        ),
      ).resolves.toMatchObject({ teamId: destination.code });
    });

    it('cuenta la opcional de un exlíder sin mostrarla al Arquitecto', async () => {
      evaluationRows = [
        {
          ...evaluationRow,
          evaluator_id: admin.employeeId!,
          evaluator: { full_name: 'Admin' },
          metadata: {},
        },
      ];
      const query = { teamId: destination.id };
      await expect(
        coverage.getContext(query, architect),
      ).resolves.toMatchObject({
        members: [{ evaluatedInCycle: true, evaluations: [] }],
        history: [],
      });
      await expect(coverage.getContext(query, admin)).resolves.toMatchObject({
        members: [
          { evaluatedInCycle: true, evaluations: [{ evaluatorName: 'Admin' }] },
        ],
      });
    });

    it('conserva el crédito y reserva al Admin el resumen de cobertura de un ex-SM', async () => {
      evaluationRows = [
        {
          ...evaluationRow,
          evaluator_id: admin.employeeId!,
          evaluator: { full_name: 'Admin' },
          metadata: { ...evaluationRow.metadata, leaderEvaluation: true },
        },
      ];
      const query = { teamId: destination.id };
      await expect(
        coverage.getContext(query, architect),
      ).resolves.toMatchObject({
        members: [{ evaluatedInCycle: true, evaluations: [] }],
        history: [],
      });
      const evaluations = [
        { date: evaluationRow.evaluated_at, evaluatorName: 'Admin' },
      ];
      await expect(coverage.getContext(query, admin)).resolves.toMatchObject({
        members: [{ evaluatedInCycle: true, evaluations }],
        history: [{ id: evaluationRow.id }],
      });
      await expect(
        performance.getContext(pool.code, admin),
      ).resolves.toMatchObject({
        pendingEmployeeIds: [],
        coverageEvaluations: [{ id: evaluationRow.id }],
      });

      findActiveTeamMemberIds.mockResolvedValue([replacement, 'engineer']);
      for (const viewer of [architect, admin]) {
        const context = await performance.getContext(destination.code, viewer);
        expect(context.members).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              employeeId: replacement,
              evaluations:
                viewer === admin
                  ? [expect.objectContaining(evaluations[0])]
                  : [],
            }),
          ]),
        );
      }
    });

    it('muestra al integrante fijo el resumen de cobertura sin las respuestas ajenas', async () => {
      evaluationRows = [
        {
          ...evaluationRow,
          id: 'other',
          evaluator_id: admin.employeeId!,
          evaluator: { full_name: 'Admin' },
        },
      ];
      findActiveTeamMemberIds.mockResolvedValue([replacement, 'engineer']);
      const context = await performance.getContext(destination.code, architect);
      expect(context.members).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            employeeId: replacement,
            evaluations: [
              {
                date: evaluationRow.evaluated_at,
                evaluatorName: 'Admin',
                team: evaluationRow.team,
                own: false,
              },
            ],
          }),
          expect.objectContaining({ employeeId: 'engineer', evaluations: [] }),
        ]),
      );
      expect(context.history).toEqual([]);
    });

    it('carga completas las filas resumidas visibles con el equipo de cada una', async () => {
      evaluationRows = [
        evaluationRow,
        {
          ...evaluationRow,
          id: 'other',
          team_id: otherTeam.id,
          team: otherTeam,
          cycle_id: 'other-team-cycle',
          metadata: {
            coverageId: 'other-coverage',
            coverageTeamId: otherTeam.id,
          },
        },
        {
          ...evaluationRow,
          id: 'pool-general',
          team_id: pool.id,
          team: { id: pool.id, code: pool.code, name: pool.name },
          cycle_id: 'pool-cycle',
          evaluator_id: admin.employeeId!,
          metadata: { generalPoolAfterClose: true },
        },
      ];
      const query = { teamId: destination.id };
      const ownHistory = [
        {
          id: 'mine',
          teamId: destination.code,
          answers: { pregunta: { score: 5 } },
        },
        {
          id: 'other',
          teamId: otherTeam.code,
          answers: { pregunta: { score: 1 } },
        },
      ];
      await expect(
        coverage.getContext(query, architect),
      ).resolves.toMatchObject({
        history: ownHistory,
      });
      await expect(coverage.getContext(query, admin)).resolves.toMatchObject({
        history: [...ownHistory, { id: 'pool-general', teamId: pool.code }],
      });
    });

    it('lista las coberturas y las HU completas, y limita las respuestas según el evaluador', async () => {
      evaluationRows = [
        evaluationRow,
        {
          ...evaluationRow,
          id: 'other',
          evaluator_id: otherArchitect.employeeId,
          evaluator: { full_name: 'Otro Arquitecto' },
        },
        {
          ...evaluationRow,
          id: 'required',
          team_id: pool.id,
          team: { id: pool.id, code: pool.code, name: pool.name },
          cycle_id: 'pool-cycle',
          evaluator_id: admin.employeeId!,
          evaluator: { full_name: 'Admin' },
          counts_toward_cycle: false,
          metadata: { generalPoolAfterClose: true },
        },
        {
          ...evaluationRow,
          id: 'outside',
          team_id: otherTeam.id,
          team: otherTeam,
          cycle_id: 'other-team-cycle',
          evaluator_id: otherArchitect.employeeId,
          evaluator: { full_name: 'Otro Arquitecto' },
        },
      ];
      const query = { teamId: destination.id };
      const context = await coverage.getContext(query, architect);
      expect(context.members).toMatchObject([
        {
          employeeId: replacement,
          optional: true,
          evaluable: false,
          leaderRole: null,
          evaluatedInCycle: true,
        },
      ]);
      expect(context.members[0].evaluations).toEqual([
        {
          date: evaluationRow.evaluated_at,
          evaluatorName: 'Arquitecto destino',
          team: evaluationRow.team,
          own: true,
        },
        {
          date: evaluationRow.evaluated_at,
          evaluatorName: 'Otro Arquitecto',
          team: evaluationRow.team,
          own: false,
        },
        {
          date: evaluationRow.evaluated_at,
          evaluatorName: 'Admin',
          team: { id: pool.id, code: pool.code, name: pool.name },
          own: false,
        },
        {
          date: evaluationRow.evaluated_at,
          evaluatorName: 'Otro Arquitecto',
          team: otherTeam,
          own: false,
        },
      ]);
      expect(context.coverages).toMatchObject([
        {
          id: period.id,
          architect: { employeeId: architect.employeeId },
          assignedStories: 1,
          completedStories: 1,
          assignedPoints: 3,
          completedPoints: 3,
        },
      ]);
      expect(readStories.mock.results[0].value.select).toHaveBeenCalledWith(
        expect.stringContaining(
          'sprints!sprint_user_stories_sprint_id_fkey!inner',
        ),
      );
      expect(context.history.map((row) => row.id)).toEqual(['mine']);
      expect(JSON.stringify(context.members)).not.toContain('answers');
      const adminContext = await coverage.getContext(query, admin);
      expect(adminContext.history.map((row) => row.id)).toEqual([
        'mine',
        'other',
        'required',
        'outside',
      ]);

      const poolContext = await performance.getContext(pool.code, admin);
      expect(poolContext).toMatchObject({
        isPool: true,
        members: [
          { employeeId: replacement, evaluable: true },
          { employeeId: 'pool-sm', optional: true },
        ],
      });
      expect(poolContext.history.map((row) => row.id)).toEqual(['required']);
      expect(poolContext.coverageEvaluations.map((row) => row.id)).toEqual([
        'mine',
        'other',
      ]);
      expect(poolContext.pendingEmployeeIds).toEqual([]);
      expect(poolContext.coverages).toContainEqual(
        expect.objectContaining({ id: period.id }),
      );

      evaluationRows = evaluationRows.slice(2);
      const outsideOnly = await coverage.getContext(query, architect);
      expect(outsideOnly.members[0]).toMatchObject({ evaluatedInCycle: false });
      expect(outsideOnly.members[0].evaluations).toHaveLength(2);

      evaluationRows = [
        evaluationRow,
        {
          ...evaluationRow,
          id: 'other',
          evaluator_id: otherArchitect.employeeId,
          counts_toward_cycle: true,
        },
      ];
      // Ya no cubre ni pertenece al equipo: su evaluador la sigue leyendo.
      coverages = [];
      findActiveTeamMemberIds.mockResolvedValue([]);
      const teamHistory = await performance.getHistory(
        destination.code,
        architect,
      );
      expect(teamHistory).toMatchObject([
        { id: 'mine', answers: { pregunta: { score: 5 } } },
      ]);
      const teamContext = await performance.getContext(
        destination.code,
        architect,
      );
      expect(teamContext.history).toEqual(teamHistory);
    });

    it('guarda en destino y permite la general del Pool antes y después de cerrar', async () => {
      const query = { teamId: destination.id };
      await expect(
        coverage.save(query, input, architect),
      ).resolves.toMatchObject({ ok: true });
      expect(rpc).toHaveBeenCalledWith('save_performance_evaluation', {
        p_payload: expect.objectContaining({
          cycleId: cycle.id,
          teamId: destination.id,
          coverageId: period.id,
          employeeId: replacement,
          evaluatorId: architect.employeeId,
          countsTowardCycle: false,
        }),
      });
      evaluationRows = [evaluationRow];
      await expect(coverage.save(query, input, admin)).rejects.toMatchObject({
        status: 409,
      });
      await expect(
        performance.save(regularInput, admin),
      ).resolves.toMatchObject({ evaluationNumber: 1 });
      expect(rpc).toHaveBeenCalledWith('save_performance_evaluation', {
        p_payload: expect.objectContaining({
          cycleId: 'pool-cycle',
          countsTowardCycle: true,
          generalPoolEvaluation: true,
        }),
      });
      cycles[0].status = 'completed';
      await expect(
        performance.save(regularInput, admin),
      ).resolves.toMatchObject({ evaluationNumber: 1 });
      expect(rpc).toHaveBeenCalledWith('save_performance_evaluation', {
        p_payload: expect.objectContaining({
          cycleId: 'pool-cycle',
          countsTowardCycle: false,
          generalPoolEvaluation: true,
        }),
      });
    });

    it('permite la general del Pool tras una opcional de SM y bloquea otra general', async () => {
      const optional = {
        ...evaluationRow,
        team_id: pool.id,
        cycle_id: 'pool-cycle',
        evaluator_id: admin.employeeId!,
        metadata: {},
      };
      evaluationRows = [optional];
      await expect(
        performance.save(regularInput, admin),
      ).resolves.toMatchObject({
        evaluationNumber: 2,
      });
      evaluationRows.push({ ...optional, counts_toward_cycle: true });
      await expect(performance.save(regularInput, admin)).rejects.toMatchObject(
        {
          status: 409,
        },
      );
      cycles[0].status = 'completed';
      evaluationRows[1] = {
        ...optional,
        metadata: { generalPoolAfterClose: true },
      };
      await expect(performance.save(regularInput, admin)).rejects.toMatchObject(
        {
          status: 409,
        },
      );
    });

    it('rechaza la escritura sin cobertura elegible, sin ciclo o fuera del equipo', async () => {
      const query = { teamId: destination.id };
      for (const employeeId of [
        'other-team',
        'before-cycle',
        'cancelled',
        'future',
      ]) {
        await expect(
          coverage.save(query, { ...input, employeeId }, architect),
        ).rejects.toMatchObject({ status: 403 });
      }
      await expect(
        coverage.getContext(query, otherArchitect),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        coverage.save(query, input, otherArchitect),
      ).rejects.toMatchObject({ status: 403 });
      cycles = [];
      await expect(
        coverage.getContext(query, architect),
      ).resolves.toMatchObject({
        activeEnablement: null,
        members: [],
        history: [],
      });
      await expect(
        coverage.save(query, input, architect),
      ).rejects.toMatchObject({ status: 409 });
      expect(rpc).not.toHaveBeenCalledWith(
        'save_performance_evaluation',
        expect.anything(),
      );
    });

    it('admite el primer ciclo, las extensiones y el plazo después del cierre', async () => {
      const query = { teamId: destination.id };
      cycles = [{ ...cycle, team_id: destination.id, status: 'completed' }];
      coverages = [
        period,
        {
          ...period,
          id: 'extendida',
          employee_id: 'before-cycle',
          end_date: '2099-01-02',
        },
      ];
      await expect(
        coverage.getContext(query, architect),
      ).resolves.toMatchObject({
        activeEnablement: { id: cycle.id },
        coverages: [
          { id: period.id },
          { id: 'extendida', endDate: '2099-01-02' },
        ],
      });
      expect(readStories.mock.results[1].value.lte).toHaveBeenCalledWith(
        'sprint.start_date',
        '2099-01-02',
      );
      await expect(coverage.save(query, input, admin)).resolves.toMatchObject({
        ok: true,
      });
      cycles.unshift({
        ...cycle,
        id: 'next',
        team_id: destination.id,
        period_start: today,
      });
      await expect(
        coverage.save(query, { ...input, cycleId: 'next' }, architect),
      ).resolves.toMatchObject({ ok: true });
      expect(rpc).toHaveBeenCalledWith('save_performance_evaluation', {
        p_payload: expect.objectContaining({
          cycleId: 'next',
          teamId: destination.id,
          countsTowardCycle: false,
        }),
      });
    });

    it('aplica V4 si el SM ya fue evaluado como opcional en el ciclo del destino', async () => {
      const query = { teamId: destination.id };
      coverages = [{ ...period, employee_id: 'covering-sm' }];
      evaluationRows = [
        { ...evaluationRow, employee_id: 'covering-sm', metadata: {} },
      ];
      const context = await coverage.getContext(query, admin);
      expect(context.members).toMatchObject([{ evaluatedInCycle: true }]);
      expect(context.history).toMatchObject([
        { id: 'mine', employeeId: 'covering-sm', teamId: destination.code },
      ]);
      await expect(
        coverage.save(query, { ...input, employeeId: 'covering-sm' }, admin),
      ).rejects.toMatchObject({ status: 409 });
    });

    it('usa el día de Panamá para el límite heredado de C1 al consultar y guardar', async () => {
      cycles[2] = {
        ...cycles[2],
        period_start: '2026-01-16',
        created_at: '2026-01-16T01:00:00Z',
      };
      const query = { teamId: destination.id };
      const context = await coverage.getContext(query, architect);
      expect(context.coverages).toMatchObject([{ id: period.id }]);
      await expect(
        coverage.save(query, input, architect),
      ).resolves.toMatchObject({ ok: true });
    });

    it('guarda una cobertura con el UUID canónico al recibir mayúsculas', async () => {
      await expect(
        coverage.save(
          { teamId: destination.id },
          { ...input, employeeId: replacement.toUpperCase() },
          architect,
        ),
      ).resolves.toMatchObject({ ok: true });
      expect(rpc).toHaveBeenCalledWith('save_performance_evaluation', {
        p_payload: expect.objectContaining({ employeeId: replacement }),
      });
    });

    it('muestra al SM que cubre solo al Admin y omite al reemplazo que ya es fijo', async () => {
      const query = { teamId: destination.id };
      coverages = [
        period,
        { ...period, id: 'sm-coverage', employee_id: 'covering-sm' },
      ];
      findActiveTeamMemberIds.mockImplementation(async (id) =>
        id === pool.id ? [replacement, 'pool-sm'] : [replacement],
      );
      await expect(
        coverage.getContext(query, architect),
      ).resolves.toMatchObject({ members: [] });
      await expect(coverage.getContext(query, admin)).resolves.toMatchObject({
        members: [
          {
            employeeId: 'covering-sm',
            leaderRole: 'SCRUM_MASTER',
            optional: true,
          },
        ],
      });
      await expect(
        coverage.save(
          query,
          { ...input, employeeId: 'covering-sm' },
          architect,
        ),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        coverage.save(query, { ...input, employeeId: 'covering-sm' }, admin),
      ).resolves.toMatchObject({ ok: true });
      await expect(
        performance.getContext(pool.code, admin),
      ).resolves.toMatchObject({
        members: [
          { employeeId: replacement, evaluable: true },
          { employeeId: 'pool-sm', optional: true, evaluable: false },
        ],
        pendingEmployeeIds: [replacement],
      });
    });

    it('reserva las coberturas anteriores del Pool para el Admin y conserva evaluador y equipo', async () => {
      const previousId = 'febc62c9-ee29-4eb6-a30f-f8aca1eadbb3';
      const startedAt = '2026-10-01T05:00:00+00:00';
      const closedAt = '2026-12-01T05:00:00+00:00';
      cycles.push({
        ...cycle,
        id: previousId,
        team_id: pool.id,
        status: 'completed',
      });
      const earlier = {
        ...evaluationRow,
        id: 'anterior',
        employee_id: 'before-cycle',
        evaluated_at: closedAt,
      };
      evaluationRows = [earlier, evaluationRow];
      const base = rpc.getMockImplementation()!;
      rpc.mockImplementation(async (name, args) => {
        if (name === 'pool_coverage_evaluation_cycles') {
          const assignment = {
            pool_cycle_started_at: startedAt,
            pool_cycle_closed_at: closedAt,
          };
          return {
            data: [
              {
                ...assignment,
                evaluation_id: earlier.id,
                pool_cycle_id: previousId,
              },
              {
                ...assignment,
                evaluation_id: evaluationRow.id,
                pool_cycle_id: 'pool-cycle',
              },
            ],
            error: null,
          };
        }
        if (
          name === 'performance_cycle_progress' &&
          args.p_team_id === pool.id
        ) {
          return progress([], 1, [evaluationRow.id]);
        }
        return base(name, args);
      });
      await expect(
        performance.getContext(pool.code, architect),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        performance.getContext(destination.code, architect),
      ).resolves.toMatchObject({
        previousCoverageEvaluations: [],
      });
      expect(rpc).not.toHaveBeenCalledWith(
        'pool_coverage_evaluation_cycles',
        expect.anything(),
      );
      await expect(
        performance.getContext(pool.code, admin),
      ).resolves.toMatchObject({
        coverageEvaluations: [{ id: evaluationRow.id }],
        previousCoverageEvaluations: [
          {
            id: earlier.id,
            cycleId: earlier.cycle_id,
            employeeId: earlier.employee_id,
            evaluatorName: 'architect',
            coverageTeam: {
              id: destination.id,
              code: destination.code,
              name: destination.name,
            },
            poolCycleId: previousId,
            poolCycleStartedAt: startedAt,
            poolCycleClosedAt: closedAt,
          },
        ],
      });
    });

    it('muestra el crédito del destino y el pendiente real aunque el Pool no tenga ciclo', async () => {
      cycles = cycles.filter((row) => row.team_id !== pool.id);
      await expect(
        performance.getContext(pool.code, admin),
      ).resolves.toMatchObject({
        activeEnablement: null,
        pendingEmployeeIds: [replacement],
        coverageEvaluations: [],
        previousCoverageEvaluations: [],
      });
      evaluationRows = [evaluationRow];
      await expect(
        performance.getContext(pool.code, admin),
      ).resolves.toMatchObject({
        activeEnablement: null,
        pendingEmployeeIds: [],
        coverageEvaluations: [{ id: evaluationRow.id }],
      });
      await expect(performance.save(regularInput, admin)).rejects.toMatchObject(
        { status: 409 },
      );
    });

    it('oculta al Arquitecto su propia evaluación opcional y la del SM en ambos módulos', async () => {
      const rows = [
        {
          ...evaluationRow,
          id: 'architect-eval',
          employee_id: architect.employeeId,
        },
        { ...evaluationRow, id: 'sm-eval', employee_id: 'sm' },
        {
          ...evaluationRow,
          id: 'required-eval',
          employee_id: 'engineer',
          counts_toward_cycle: true,
        },
      ].map((row) => ({ ...row, metadata: {}, team_id: destination.id }));
      evaluationRows = rows;
      sessionRows = rows;
      for (const controller of [performance, oto]) {
        const history = await controller.getHistory(
          destination.code,
          architect,
        );
        expect(history).toMatchObject([
          { id: 'required-eval', countsTowardCycle: true },
        ]);
        const context = await controller.getContext(
          destination.code,
          architect,
        );
        expect(context.history).toEqual(history);
        const adminHistory = await controller.getHistory(
          destination.code,
          admin,
        );
        expect(adminHistory.map((row) => row.countsTowardCycle)).toEqual([
          false,
          false,
          true,
        ]);
      }
    });

    it('registra One to One del Pool a demanda sin sprints ni métricas', async () => {
      await expect(
        oto.save(
          {
            ...otoEvaluation,
            teamId: pool.code,
            engineerName: replacement,
            period: 'Del 1 al 15 de diciembre',
            evaluationNumber: 1,
            summary: undefined,
          },
          admin,
        ),
      ).resolves.toMatchObject({ sessionId: 'session' });
      expect(insert).toHaveBeenCalledWith(
        expect.objectContaining({
          team_id: pool.id,
          employee_id: replacement,
          counts_toward_cycle: true,
          sprint_from_id: null,
          sprint_to_id: null,
          summary: {},
        }),
      );
      expect(from).not.toHaveBeenCalledWith('sprints');
    });
  });
});
