import type { AuthenticatedUser } from '../auth/interfaces/auth-user.interface';
import { PerformanceService } from './performance.service';
import { SupabaseDataService } from '../supabase/supabase-data.service';
import { Test } from '@nestjs/testing';

const admin = { role: 'Admin' } as AuthenticatedUser;

describe('PerformanceService configuration', () => {
  it('maps the normalized v2 configuration to the existing endpoint contract', async () => {
    const dataService = {
      getPerformanceConfig: jest.fn().mockResolvedValue({
        questions: [
          { key: 'technicalKnowledge', label: 'Technical knowledge?' },
        ],
        answers: {
          technicalKnowledge: [{ value: 7.7, description: 'High' }],
        },
      }),
    };
    const service = new PerformanceService(
      dataService as unknown as SupabaseDataService,
    );

    await expect(service.getConfig()).resolves.toEqual({
      questions: [
        { key: 'technicalKnowledge', label: '1. Technical knowledge?' },
      ],
      answers: {
        technicalKnowledge: [{ value: 7.7, description: 'High' }],
      },
    });
  });

  it('returns the complete team evaluation context', async () => {
    const dataService = {
      getTeam: jest.fn().mockResolvedValue({ id: 'gb-web', name: 'GB Web' }),
      getPerformanceContextMembers: jest
        .fn()
        .mockResolvedValue([
          { id: 'employee-1', evaluable: true, evaluations: [] },
        ]),
      getPerformanceConfig: jest
        .fn()
        .mockResolvedValue({ questions: [], answers: {} }),
      getActiveEnablement: jest.fn().mockResolvedValue({ id: 'cycle-1' }),
      getPerformanceHistory: jest
        .fn()
        .mockResolvedValue([{ id: 'evaluation-1' }]),
    };
    const service = new PerformanceService(
      dataService as unknown as SupabaseDataService,
    );

    await expect(service.getContext('gb-web', admin)).resolves.toMatchObject({
      team: { id: 'gb-web' },
      members: [{ id: 'employee-1', evaluable: true, evaluations: [] }],
      activeEnablement: { id: 'cycle-1' },
      history: [{ id: 'evaluation-1' }],
    });
  });
});

it('cuenta las evaluaciones pendientes con la elegibilidad del equipo', async () => {
  const team = { id: 'alfa', name: 'Alfa' };
  const dataService = {
    getTeams: jest.fn().mockResolvedValue([team]),
    getPerformanceEnablements: jest.fn().mockResolvedValue([]),
    getEvaluationMembers: jest.fn().mockResolvedValue([
      {
        employeeId: 'arquitecto',
        name: 'Arquitecto en otro equipo',
        role: 'Arquitecto',
        evaluable: true,
      },
      {
        employeeId: 'qa',
        name: 'Ingeniero de QA',
        role: 'Ingeniero de QA',
        evaluable: true,
      },
      { name: 'SM designado', role: 'Scrum Master', evaluable: false },
      { name: 'Arquitecto designado', role: 'Arquitecto', evaluable: false },
    ]),
    getPerformanceHistory: jest.fn().mockResolvedValue([]),
  };
  const service = new PerformanceService(
    dataService as unknown as SupabaseDataService,
  );
  await expect(service.getAdminOverview(admin)).resolves.toMatchObject({
    teamSummaries: [{ team, totalMembers: 2, pendingEvaluations: 2 }],
  });
});

describe('Resumen del Admin por ciclo', () => {
  const closed = {
    id: 'cerrado',
    teamId: 'alfa',
    status: 'Completado',
    enabledAt: '2026-11-01',
    evaluatedCount: 6,
    totalExpected: 7,
    pendingEmployeeIds: [],
  };
  const active = {
    ...closed,
    id: 'vigente',
    cycleStatus: 'in_progress',
    status: 'En proceso',
    enabledAt: '2026-12-01',
  };
  const dataService = {
    getTeams: jest.fn().mockResolvedValue([{ id: 'alfa' }]),
    getPerformanceEnablements: jest.fn(),
    getEvaluationMembers: jest.fn(),
    getPerformanceHistory: jest.fn(),
  };
  let service: PerformanceService;

  beforeEach(async () => {
    jest.clearAllMocks();
    const module = await Test.createTestingModule({
      providers: [
        PerformanceService,
        { provide: SupabaseDataService, useValue: dataService },
      ],
    }).compile();
    service = module.get(PerformanceService);
  });

  it.each([
    ['el último pendiente salió', 'salió', 2, 2],
    ['el último pendiente pasó a líder', 'líder', 2, 2],
    ['hay un pendiente real', 'pendiente', 2, 3],
    ['todavía no hay evaluaciones', 'pendiente', 0, 2],
  ] as const)(
    '%s',
    async (_case, membership, evaluatedCount, totalExpected) => {
      dataService.getPerformanceEnablements.mockResolvedValue([
        {
          ...active,
          evaluatedCount,
          totalExpected,
          pendingEmployeeIds: Array.from(
            { length: totalExpected - evaluatedCount },
            (_, index) => `pending-${index}`,
          ),
        },
        { ...closed, cycleStatus: 'completed' },
      ]);
      dataService.getEvaluationMembers.mockResolvedValue([
        { employeeId: 'uuid-a', name: 'Nombre actual', evaluable: true },
        ...(membership === 'salió'
          ? []
          : [
              {
                employeeId: 'uuid-b',
                name: 'Mismo nombre',
                evaluable: membership === 'pendiente',
              },
            ]),
      ]);
      dataService.getPerformanceHistory.mockResolvedValue([
        {
          countsTowardCycle: true,
          cycleId: closed.id,
          employeeId: 'uuid-b',
          engineerName: 'Mismo nombre',
          date: '2026-12-10',
        },
        {
          countsTowardCycle: false,
          cycleId: active.id,
          employeeId: 'uuid-b',
          engineerName: 'Opcional',
          date: '2026-12-06',
        },
        ...Array.from({ length: evaluatedCount }, () => ({
          countsTowardCycle: true,
          cycleId: active.id,
          employeeId: 'uuid-a',
          engineerName: 'Mismo nombre',
          date: '2026-11-30',
        })),
      ]);

      const counts = { id: active.id, evaluatedCount, totalExpected };
      const overview = await service.getAdminOverview(admin);
      expect(overview.enablements).toMatchObject([
        counts,
        { id: closed.id, evaluatedCount: 6, totalExpected: 7 },
      ]);
      expect(overview.teamSummaries).toMatchObject([
        {
          enablement: counts,
          pendingEvaluations: totalExpected - evaluatedCount,
        },
      ]);
      expect(dataService.getEvaluationMembers).toHaveBeenCalledTimes(1);
      expect(dataService.getPerformanceHistory).toHaveBeenCalledTimes(1);
    },
  );

  it('conserva los conteos guardados cuando el ciclo está cerrado', async () => {
    dataService.getPerformanceEnablements.mockResolvedValue([
      { ...closed, cycleStatus: 'completed' },
    ]);
    dataService.getEvaluationMembers.mockResolvedValue([]);
    dataService.getPerformanceHistory.mockResolvedValue([]);

    const overview = await service.getAdminOverview(admin);
    expect(overview.enablements).toEqual([closed]);
    expect(overview.teamSummaries[0].enablement).toEqual(closed);
  });
});
