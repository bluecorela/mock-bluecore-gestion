import type { AuthenticatedUser } from '../../auth/interfaces/auth-user.interface';
import { OperationsService } from '../../operations/operations.service';
import { PersonnelController } from '../../personnel/personnel.controller';
import { PersonnelService } from '../../personnel/personnel.service';
import { RotationHistoryController } from '../../rotation-history/rotation-history.controller';
import { RotationHistoryService } from '../../rotation-history/rotation-history.service';
import { SprintItemsController } from '../../sprints/controllers/sprint-items.controller';
import { SprintsController } from '../../sprints/controllers/sprints.controller';
import { TeamInitiativesController } from '../../sprints/controllers/team-initiatives.controller';
import type { SprintItemsService } from '../../sprints/services/sprint-items.service';
import type { SprintsService } from '../../sprints/services/sprints.service';
import { NavigationRepository } from '../../supabase/repositories/navigation.repository';
import { TeamDirectoryRepository } from '../../supabase/repositories/team-directory.repository';
import { SupabaseDataService } from '../../supabase/supabase-data.service';
import type { SupabaseClient } from '../../supabase/supabase.client';
import { TeamsController } from '../../teams/teams.controller';
import { TeamsService } from '../../teams/teams.service';
import { WeeklyDashboardController } from '../../weekly-dashboard/controllers/weekly-dashboard.controller';
import type { WeeklyDashboardService } from '../../weekly-dashboard/services/weekly-dashboard.service';
import type { OrganizationRepository } from '../repositories/organization.repository';
import { OrganizationService } from '../services/organization.service';
import { OrganizationController } from './organization.controller';

describe('Rutas REST para Arquitecto y Scrum Master integrantes', () => {
  const id = 'team-uuid';
  const code = 'team-code';
  const sprint = 'sprint';
  const marker = [{ id: 'persona' }];
  const team = { id, code, name: 'Equipo', status: 'active' };
  const leaders = { architect: { id: 'architect' }, scrumMaster: { id: 'sm' } };
  const repo = {
    isEmployeeInTeam: jest.fn().mockResolvedValue(true),
    findTeamsForEmployee: jest.fn().mockResolvedValue([team]),
    findTeamOrganization: jest.fn().mockResolvedValue({ team, leaders }),
    findEmployees: jest.fn().mockResolvedValue(marker),
    findTeamLeaders: jest.fn().mockResolvedValue(leaders),
    findLedTeams: jest.fn().mockResolvedValue([]),
  };
  const query = {
    select: () => query,
    eq: () => query,
    is: () => query,
    maybeSingle: async () => ({ data: team, error: null }),
  };
  const supabase = new SupabaseDataService(
    { getV2Client: () => ({ from: () => query }) } as unknown as SupabaseClient,
    {
      getTeams: async () => [{ id: code }],
      getTeam: async () => ({ id: code, uuid: id }),
    } as unknown as TeamDirectoryRepository,
    {} as NavigationRepository,
    repo as unknown as OrganizationRepository,
  );
  const organization = new OrganizationService(
    repo as unknown as OrganizationRepository,
  );
  const org = new OrganizationController(organization);
  const personnel = new PersonnelController(new PersonnelService(supabase));
  const rotation = new RotationHistoryController(
    new RotationHistoryService(supabase),
  );
  const write = jest.fn();
  const read = jest.fn().mockResolvedValue(marker);
  const sprintsService = {
    update: write,
    findByTeam: read,
    dashboard: read,
  } as unknown as SprintsService;
  const sprints = new SprintsController(sprintsService, organization);
  const items = new SprintItemsController(
    {
      findAll: read,
      create: write,
      update: write,
      remove: write,
      moveStory: write,
    } as unknown as SprintItemsService,
    organization,
  );
  const initiatives = new TeamInitiativesController(
    {
      findActiveInitiatives: read,
      updateTeamInitiative: write,
      cancelTeamInitiative: write,
    } as unknown as SprintsService,
    organization,
  );
  const weekly = new WeeklyDashboardController(
    {
      findReports: read,
      findContext: read,
      findReport: read,
      saveReport: write,
    } as unknown as WeeklyDashboardService,
    organization,
  );
  const teams = new TeamsController(
    new TeamsService({} as OperationsService, supabase, sprintsService),
  );

  beforeEach(() => {
    jest.clearAllMocks();
    jest
      .spyOn(supabase, 'getEmployeeByTeam')
      .mockResolvedValue(marker as never);
    jest
      .spyOn(supabase, 'getRotationHistory')
      .mockResolvedValue([{ fromTeam: code }] as never);
    jest.spyOn(supabase, 'getSprintsByTeam').mockResolvedValue([]);
    jest
      .spyOn(supabase, 'getSprintEvaluationStatus')
      .mockResolvedValue({ sprintId: sprint } as never);
    jest.spyOn(supabase, 'getLegacyMembersBySprint');
    jest.spyOn(supabase, 'getMembersBySprint').mockResolvedValue([
      {
        id: 'evaluacion',
        employeeId: 'persona-uuid',
        employeeCode: 'persona',
        name: 'Persona',
        assigned_tasks: 12,
        delivered_tasks: 10,
        returned_tasks: 2,
        code_quality: 8.5,
      },
      {
        id: 'evaluacion-2',
        employeeId: 'persona-2-uuid',
        employeeCode: 'persona-2',
        assigned_tasks: null,
        delivered_tasks: null,
        returned_tasks: null,
        code_quality: null,
      },
    ] as Awaited<ReturnType<SupabaseDataService['getMembersBySprint']>>);
    jest
      .spyOn(supabase, 'getMetrics')
      .mockResolvedValue({ summary: marker } as never);
  });

  it.each(['Arquitecto', 'Scrum Master'])(
    '%s integrante puede leer los contextos del equipo',
    async (role) => {
      const user = { employeeId: 'member', role } as AuthenticatedUser;
      await expect(org.findEmployees(id, user)).resolves.toEqual(marker);
      await expect(org.findEmployees(undefined, user)).resolves.toEqual(marker);
      await expect(personnel.findByTeam(code, user)).resolves.toEqual(marker);
      await expect(rotation.findAll(user)).resolves.toMatchObject([
        { fromTeam: code },
      ]);
      await expect(
        teams.getEvaluationStatus(code, sprint, user),
      ).resolves.toEqual({ sprintId: sprint });
      await expect(
        teams.getSprintBoardContext(code, user),
      ).resolves.toMatchObject({ members: marker });
      await expect(sprints.findByTeam(id, {}, user)).resolves.toEqual(marker);
      await expect(sprints.dashboard(id, sprint, user)).resolves.toEqual(
        marker,
      );
      await expect(items.findStories(id, sprint, user)).resolves.toEqual(
        marker,
      );
      await expect(items.findBugs(id, sprint, user)).resolves.toEqual(marker);
      await expect(items.findRisks(id, sprint, user)).resolves.toEqual(marker);
      await expect(items.findInitiatives(id, sprint, user)).resolves.toEqual(
        marker,
      );
      await expect(initiatives.findActive(id, user)).resolves.toEqual(marker);
      await expect(weekly.findReports(id, user)).resolves.toEqual(marker);
      await expect(weekly.findContext(id, {}, user)).resolves.toEqual(marker);
      await expect(weekly.findReport(id, 'report', user)).resolves.toEqual(
        marker,
      );
    },
  );

  it.each(['Arquitecto', 'Scrum Master'])(
    '%s integrante recibe 403 al escribir o leer métricas personales',
    async (role) => {
      const user = { employeeId: 'member', role } as AuthenticatedUser;
      const body = {} as never;
      for (const call of [
        () => sprints.update(id, sprint, body, user),
        () => items.createStory(id, sprint, body, user),
        () => items.updateStory(id, sprint, 'item', body, user),
        () => items.moveStory(id, sprint, 'item', body, user),
        () => items.deleteStory(id, sprint, 'item', user),
        () => items.createInitiative(id, sprint, body, user),
        () => items.updateInitiative(id, sprint, 'item', body, user),
        () => items.deleteInitiative(id, sprint, 'item', user),
        () => items.createBug(id, sprint, body, user),
        () => items.updateBug(id, sprint, 'item', body, user),
        () => items.deleteBug(id, sprint, 'item', user),
        () => items.createRisk(id, sprint, body, user),
        () => items.updateRisk(id, sprint, 'item', body, user),
        () => items.deleteRisk(id, sprint, 'item', user),
        () => initiatives.update(id, 'item', body, user),
        () => initiatives.cancel(id, 'item', user),
        () => weekly.saveReport(id, body, user),
        () => teams.getMembers(code, sprint, user),
        () => teams.getMetricas(code, sprint, user),
      ]) {
        await expect(call()).rejects.toMatchObject({ status: 403 });
      }
      expect(write).not.toHaveBeenCalled();
      expect(supabase.getLegacyMembersBySprint).not.toHaveBeenCalled();
      expect(supabase.getMetrics).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['Admin', 'admin', true],
    ['Arquitecto', 'architect', true],
    ['Scrum Master', 'sm', false],
  ])(
    '%s recibe solo sus campos permitidos de integrantes por sprint',
    async (role, employeeId, canReadMetrics) => {
      const user = { employeeId, role } as AuthenticatedUser;
      const uuid = '5fbda117-3e7e-4265-ab85-37c2a664e684';
      const members = await teams.getMembers(code, uuid, user);
      expect(supabase.getMembersBySprint).toHaveBeenCalledWith(code, uuid);
      expect(members).toMatchObject([
        { id: 'persona', employeeId: 'persona-uuid' },
        { id: 'persona-2', employeeId: 'persona-2-uuid' },
      ]);
      const metrics = [
        {
          assignedTasks: 12,
          deliveredTasks: 10,
          returnedTasks: 2,
          codeQuality: 8.5,
        },
        {
          assignedTasks: 0,
          deliveredTasks: 0,
          returnedTasks: 0,
          codeQuality: 0,
        },
      ];
      if (canReadMetrics) expect(members).toMatchObject(metrics);
      else
        for (const member of members) {
          for (const field of Object.keys(metrics[0])) {
            expect(member).not.toHaveProperty(field);
          }
        }
      await expect(teams.getMetricas(code, sprint, user)).resolves.toEqual({
        summary: marker,
      });
    },
  );

  it('un Arquitecto reemplazado conserva lectura si sigue en el equipo y pierde escritura', async () => {
    const former = {
      employeeId: 'architect',
      role: 'Arquitecto',
    } as AuthenticatedUser;
    await expect(
      weekly.saveReport(id, {} as never, former),
    ).resolves.toBeUndefined();
    repo.findTeamLeaders.mockResolvedValueOnce({
      ...leaders,
      architect: { id: 'new' },
    });
    await expect(weekly.findReports(id, former)).resolves.toEqual(marker);
    await expect(
      weekly.saveReport(id, {} as never, former),
    ).rejects.toMatchObject({ status: 403 });
    expect(write).toHaveBeenCalledTimes(1);
  });
});
