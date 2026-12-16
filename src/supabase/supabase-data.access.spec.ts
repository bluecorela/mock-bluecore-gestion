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
  const isEmployeeInTeam = jest.fn();
  const findTeamLeaders = jest.fn();
  const findActiveTeamMemberIds = jest.fn();
  let dataService: SupabaseDataService;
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
    findTeamLeaders.mockResolvedValue({
      architect: { id: 'uuid-evaluador' },
      scrumMaster: { id: 'uuid-sm' },
    });
    findActiveTeamMemberIds.mockResolvedValue(['Colaborador']);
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
        {
          provide: OrganizationRepository,
          useValue: {
            isEmployeeInTeam,
            findTeamLeaders,
            findActiveTeamMemberIds,
          },
        },
        { provide: TeamDirectoryRepository, useValue: {} },
        { provide: NavigationRepository, useValue: {} },
      ],
    })
      .overrideGuard(AuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    dataService = module.get(SupabaseDataService);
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
          case 'team_memberships':
          case 'employee_roles':
          case 'employee_absences':
          case 'performance_evaluations':
            return readQuery([]);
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
  describe('Elegibilidad de integrantes activos', () => {
    const roles = [
      ['ana', 'ARCHITECT'],
      ['otro-arquitecto', 'ARCHITECT'],
      ['sm', 'SCRUM_MASTER'],
      ['otro-sm', 'SCRUM_MASTER'],
      ['admin', 'ADMIN'],
      ['ingeniera', 'SOFTWARE_ENGINEER'],
    ] as const;
    const eligible = ['otro-arquitecto', 'otro-sm', 'ingeniera'];
    const cycleVersion = '2026-12-16T12:00:00.123456+00:00';
    const updated = jest.fn();
    const insertCycle = jest.fn();
    const insertSession = jest.fn();
    let evaluations: { employee_id: string }[];
    let cycle: {
      id: string;
      status: string;
      completed_evaluations: number;
      expected_evaluations: number;
      updated_at: string;
    };
    let cycleQuery: ReturnType<typeof readQuery>;
    let updateQuery: ReturnType<typeof readQuery>;
    let restore: ReturnType<typeof from.getMockImplementation>;

    beforeEach(() => {
      restore = from.getMockImplementation();
      const employees = roles.map(([id]) => ({
        id,
        full_name: id,
        status: 'active',
      }));
      findActiveTeamMemberIds.mockResolvedValue(roles.map(([id]) => id));
      findTeamLeaders.mockResolvedValue({
        architect: { id: 'ana' },
        scrumMaster: { id: 'sm' },
      });
      evaluations = [{ employee_id: 'sm' }];
      cycle = {
        id: 'ciclo',
        status: 'in_progress',
        completed_evaluations: 1,
        expected_evaluations: 6,
        updated_at: cycleVersion,
      };
      cycleQuery = readQuery(cycle);
      updateQuery = readQuery({ id: cycle.id });
      updated.mockReset().mockReturnValue(updateQuery);
      insertCycle.mockReset().mockImplementation((fields: object) => ({
        select: () => ({
          single: async () => ({
            data: { id: 'ciclo-nuevo', ...fields },
            error: null,
          }),
        }),
      }));
      insertSession.mockReset().mockReturnValue({
        select: () => ({
          single: async () => ({ data: { id: 'sesión' }, error: null }),
        }),
      });
      rpc.mockResolvedValue({ data: 'evaluación', error: null });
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
          case 'employee_absences':
          case 'team_projects':
            return readQuery([]);
          case 'performance_cycles':
            return {
              ...cycleQuery,
              update: updated,
              insert: insertCycle,
            };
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

    it('marca evaluable a quien es integrante aunque tenga rol global de liderazgo', async () => {
      const members = await dataService.getEvaluationMembers(team.code);
      expect(
        members.filter((member) => member.evaluable).map((member) => member.id),
      ).toEqual(eligible);
      expect(
        members
          .filter((member) => !member.evaluable)
          .map((member) => member.id),
      ).toEqual(['ana', 'sm', 'admin']);
    });

    it.each(['ana', 'sm', 'admin', 'ajeno'])(
      'rechaza evaluar a %s con 400 en los dos módulos',
      async (engineerName) => {
        await expect(
          performance.save({ ...performanceEvaluation, engineerName }, admin),
        ).rejects.toMatchObject({ status: 400 });
        await expect(
          oto.save({ ...otoEvaluation, engineerName }, admin),
        ).rejects.toMatchObject({ status: 400 });
        expect(rpc).not.toHaveBeenCalled();
        expect(insertSession).not.toHaveBeenCalled();
      },
    );

    it('incluye al Arquitecto integrante y al SM integrante en el ciclo abierto y en One to One', async () => {
      await expect(
        performance.save(
          {
            ...performanceEvaluation,
            engineerName: 'otro-arquitecto',
            evaluationNumber: 1,
          },
          admin,
        ),
      ).resolves.toMatchObject({ ok: true });
      expect(updated).toHaveBeenCalledWith({
        expected_evaluations: 4,
        updated_at: expect.any(String),
      });
      expect(updated.mock.invocationCallOrder[0]).toBeLessThan(
        rpc.mock.invocationCallOrder[0],
      );
      expect(rpc).toHaveBeenCalledWith('save_performance_evaluation', {
        p_payload: expect.objectContaining({
          cycleId: 'ciclo',
          employeeId: 'otro-arquitecto',
        }),
      });
      await expect(
        oto.save(
          {
            ...otoEvaluation,
            engineerName: 'otro-sm',
            evaluationNumber: 1,
          },
          admin,
        ),
      ).resolves.toMatchObject({ ok: true });
      expect(insertSession).toHaveBeenCalledWith(
        expect.objectContaining({ employee_id: 'otro-sm' }),
      );
    });

    function saveFor(engineerName: string) {
      return performance.save(
        { ...performanceEvaluation, engineerName, evaluationNumber: 1 },
        admin,
      );
    }

    it('guarda en el mismo ciclo abierto que usa el contexto', async () => {
      const otherCycle = { ...cycle, id: 'ciclo-con-periodo-posterior' };
      cycleQuery.order.mockImplementation((column: string) =>
        column === 'created_at' ? cycleQuery : readQuery(otherCycle),
      );

      await expect(
        dataService.getActiveEnablement(team.code),
      ).resolves.toMatchObject({
        id: cycle.id,
      });
      await expect(saveFor('otro-arquitecto')).resolves.toMatchObject({
        ok: true,
      });
      expect(cycleQuery.order.mock.calls).toEqual([
        ['created_at', { ascending: false }],
        ['created_at', { ascending: false }],
      ]);
      expect(rpc).toHaveBeenCalledWith('save_performance_evaluation', {
        p_payload: expect.objectContaining({ cycleId: cycle.id }),
      });
    });

    it('cuenta las filas duplicadas y completa al guardar el último pendiente', async () => {
      evaluations.push({ employee_id: 'sm' }, { employee_id: 'otro-sm' });
      cycle.completed_evaluations = evaluations.length;
      // Simula el conteo de filas y el cierre que realiza la RPC.
      rpc.mockImplementation(
        (
          _name: string,
          { p_payload }: { p_payload: { employeeId: string } },
        ) => {
          evaluations.push({ employee_id: p_payload.employeeId });
          cycle.completed_evaluations = evaluations.length;
          cycle.status =
            cycle.completed_evaluations >=
            updated.mock.lastCall?.[0].expected_evaluations
              ? 'completed'
              : 'in_progress';
          return Promise.resolve({ data: 'evaluación', error: null });
        },
      );

      await expect(saveFor('otro-arquitecto')).resolves.toMatchObject({
        ok: true,
      });
      expect(updated).toHaveBeenLastCalledWith(
        expect.objectContaining({ expected_evaluations: 5 }),
      );
      expect(cycle).toMatchObject({
        status: 'in_progress',
        completed_evaluations: 4,
      });
      await expect(saveFor('ingeniera')).resolves.toMatchObject({ ok: true });
      expect(updated).toHaveBeenLastCalledWith(
        expect.objectContaining({ expected_evaluations: 5 }),
      );
      expect(cycle).toMatchObject({
        status: 'completed',
        completed_evaluations: 5,
      });
    });

    it('mantiene el 409 para un integrante ya evaluado', async () => {
      evaluations.push({ employee_id: 'otro-arquitecto' });
      await expect(saveFor('otro-arquitecto')).rejects.toMatchObject({
        status: 409,
        message: 'El integrante ya fue evaluado en este ciclo',
      });
      expect(updated).not.toHaveBeenCalled();
      expect(rpc).not.toHaveBeenCalled();
    });

    it('detecta un cambio de updated_at en el mismo milisegundo antes de llamar a la RPC', async () => {
      const currentVersion = '2026-12-16T12:00:00.123457+00:00';
      const now = jest
        .spyOn(Date, 'now')
        .mockReturnValue(Date.parse(cycleVersion));
      updateQuery.maybeSingle.mockImplementation(async () => ({
        data: updateQuery.eq.mock.calls.every(
          ([column, value]) =>
            column !== 'updated_at' || value === currentVersion,
        )
          ? { id: cycle.id }
          : null,
        error: null,
      }));
      try {
        await expect(saveFor('otro-arquitecto')).rejects.toMatchObject({
          status: 409,
          message:
            'El ciclo cambió mientras se guardaba la evaluación. Vuelve a intentarlo.',
        });
      } finally {
        now.mockRestore();
      }
      expect(cycleQuery.maybeSingle.mock.invocationCallOrder[0]).toBeLessThan(
        findActiveTeamMemberIds.mock.invocationCallOrder[0],
      );
      expect(updateQuery.eq).toHaveBeenCalledWith('updated_at', cycleVersion);
      expect(updated).toHaveBeenCalledWith({
        expected_evaluations: 4,
        updated_at: '2026-12-16T12:00:00.124Z',
      });
      expect(rpc).not.toHaveBeenCalled();
    });

    it('cierra el ciclo sin pendientes y crea otro desde el endpoint de habilitación', async () => {
      evaluations.push(
        { employee_id: 'sm' },
        ...eligible.map((employee_id) => ({ employee_id })),
      );
      cycle.completed_evaluations = evaluations.length;
      await expect(
        performance.enable({ teamId: team.code }, admin),
      ).resolves.toMatchObject({ id: 'ciclo-nuevo', totalExpected: 3 });
      const closedAt = updated.mock.lastCall?.[0].completed_at as string;
      expect(updated).toHaveBeenCalledWith({
        status: 'completed',
        completed_evaluations: 5,
        expected_evaluations: 5,
        completed_at: expect.any(String),
        period_end: closedAt.slice(0, 10),
        updated_at: closedAt,
      });
      expect(updateQuery.eq).toHaveBeenCalledWith('updated_at', cycleVersion);
      expect(updateQuery.maybeSingle.mock.invocationCallOrder[0]).toBeLessThan(
        insertCycle.mock.invocationCallOrder[0],
      );
      expect(rpc).not.toHaveBeenCalled();
    });

    it.each([true, false])(
      'devuelve el ciclo existente cuando no procede cerrarlo (con evaluaciones: %s)',
      async (withEvaluations) => {
        if (!withEvaluations) {
          evaluations = [];
          cycle.completed_evaluations = 0;
          cycle.status = 'enabled';
          findActiveTeamMemberIds.mockResolvedValue([]);
        }
        await expect(
          performance.enable({ teamId: team.code }, admin),
        ).resolves.toMatchObject({
          id: cycle.id,
          evaluatedCount: evaluations.length,
        });
        expect(updated).not.toHaveBeenCalled();
        expect(insertCycle).not.toHaveBeenCalled();
      },
    );
  });
});
