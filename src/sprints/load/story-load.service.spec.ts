import { SupabaseClient } from '../../supabase/supabase.client';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { ConflictException } from '@nestjs/common';
import { StoryLoadService } from './story-load.service';
import { StoryLoadRepository } from './story-load.repository';
import { LoadConfirmationService } from './load-confirmation.service';
import { SprintsRepository } from '../repositories/sprints.repository';
import { OrganizationService } from '../../organization/services/organization.service';
import { AuthenticatedUser } from '../../auth/interfaces/auth-user.interface';
const user = {
  personnelId: 'px4vN55npYtPR3YnEERp',
  employeeId: '11111111-1111-4111-8111-111111111111',
} as AuthenticatedUser;
const dto = { stories: [{ name: 'Historia', storyPoints: 3 }] };
describe('StoryLoadService', () => {
  let service: StoryLoadService;
  let tokens: LoadConfirmationService;
  const sprint = { findById: jest.fn(), createWithStoryLoad: jest.fn() };
  const repo = {
    findStoriesByCodes: jest.fn(),
    findStoriesByReferences: jest.fn(),
    findAssigneeMembers: jest.fn(),
    findAssigneeDirectory: jest.fn(),
    apply: jest.fn(),
  };
  const leaders = [
    { id: 'a', name: 'Architect', email: 'arch@b.com' },
    { id: 'sm', name: 'Scrum Master', email: 'sm@b.com' },
  ];
  const org = { findTeamLeaders: jest.fn() };
  const existingStory = (values: Record<string, unknown> = {}) => ({
    id: 'old',
    code: 'HU-7',
    status: 'planned',
    name: 'Historia',
    story_points: 3,
    description: null,
    estimated_work_days: null,
    assigned_employee_id: null,
    sprint_id: 's',
    sprints: { name: 'Sprint-1', team_id: 't', status: 'planned' },
    ...values,
  });
  const stale = {
    status: 409,
    response: { code: 'LOAD_PREVIEW_CHANGED' },
  };
  beforeEach(async () => {
    jest.resetAllMocks();
    sprint.findById.mockResolvedValue({
      id: 's',
      name: 'Sprint-1',
      status: 'planned',
    });
    repo.findStoriesByCodes.mockResolvedValue([]);
    repo.findStoriesByReferences.mockResolvedValue([]);
    repo.findAssigneeMembers.mockResolvedValue(leaders);
    repo.findAssigneeDirectory.mockResolvedValue([]);
    org.findTeamLeaders.mockResolvedValue({
      architect: { id: 'a', email: 'arch@b.com' },
      scrumMaster: { id: 'sm', email: 'sm@b.com' },
    });
    repo.apply.mockResolvedValue({
      created: [{ id: 'new', code: 'HU-1' }],
      updated: [],
    });
    const module = await Test.createTestingModule({
      providers: [
        StoryLoadService,
        LoadConfirmationService,
        {
          provide: ConfigService,
          useValue: { get: () => 'test-secret-abcdefghijklmnopqrstuvwxyz' },
        },
        { provide: SprintsRepository, useValue: sprint },
        { provide: StoryLoadRepository, useValue: repo },
        { provide: OrganizationService, useValue: org },
      ],
    }).compile();
    service = module.get(StoryLoadService);
    tokens = module.get(LoadConfirmationService);
  });
  const config = {
    displayNumber: 24,
    projectId: 'p',
    startDate: '2026-11-01',
    endDate: '2026-11-10',
    objective: ' Objetivo ',
    committedPoints: 0,
    architectId: 'a',
    scrumMasterId: null,
  };
  it('firma sprint normalizado, equipo, responsables y destinos nulos', async () => {
    const issue = jest.spyOn(tokens, 'issue');
    const input = {
      stories: [{ ...dto.stories[0], assigneeEmail: ' ARCH@B.COM ' }],
    };
    const preview = await service.previewNewSprint('t', user, config, input);
    expect(issue).toHaveBeenCalledWith({
      operation: 'sprint_create',
      displayNumber: 24,
      target: 't',
      employeeId: '11111111-1111-4111-8111-111111111111',
      content: {
        sprint: {
          displayNumber: 24,
          projectId: 'p',
          startDate: '2026-11-01',
          endDate: '2026-11-10',
          objective: 'Objetivo',
          committedPoints: 0,
        },
        stories: [{ ...dto.stories[0], assigneeEmail: 'arch@b.com' }],
      },
      plan: {
        architectId: 'a',
        scrumMasterId: null,
        stories: expect.objectContaining({
          creates: [
            expect.objectContaining({
              storyId: null,
              assignee: expect.objectContaining({ id: 'a' }),
            }),
          ],
        }),
      },
    });
    await service.applyNewSprint(
      't',
      user,
      config,
      { project_id: 'p' },
      { ...input, confirmationToken: preview.confirmationToken! },
    );
    expect(sprint.createWithStoryLoad).toHaveBeenCalledWith(
      't',
      { project_id: 'p', display_number: 24 },
      [
        {
          name: 'Historia',
          story_points: 3,
          assigned_employee_id: 'a',
          expected_id: null,
        },
      ],
      expect.any(String),
      '11111111-1111-4111-8111-111111111111',
    );
  });
  it('envía el UUID a ambas RPC aunque personnelId sea el código heredado', async () => {
    const rpc = jest.fn().mockResolvedValue({
      data: { sprint: { id: 's' }, created: [], updated: [] },
      error: null,
    });
    const module = await Test.createTestingModule({
      providers: [
        StoryLoadRepository,
        SprintsRepository,
        { provide: SupabaseClient, useValue: { getV2Client: () => ({ rpc }) } },
      ],
    }).compile();
    const loads = module.get(StoryLoadRepository);
    const sprints = module.get(SprintsRepository);
    repo.apply.mockImplementation(
      (...args: Parameters<StoryLoadRepository['apply']>) =>
        loads.apply(...args),
    );
    sprint.createWithStoryLoad.mockImplementation(
      (...args: Parameters<SprintsRepository['createWithStoryLoad']>) =>
        sprints.createWithStoryLoad(...args),
    );
    const preview = await service.preview('t', 's', user, dto);
    await service.apply('t', 's', user, {
      ...dto,
      confirmationToken: preview.confirmationToken!,
    });
    const newSprint = await service.previewNewSprint('t', user, config, dto);
    await service.applyNewSprint(
      't',
      user,
      config,
      {},
      {
        ...dto,
        confirmationToken: newSprint.confirmationToken!,
      },
    );
    for (const name of [
      'apply_sprint_story_load',
      'create_sprint_with_story_load',
    ]) {
      expect(rpc).toHaveBeenCalledWith(
        name,
        expect.objectContaining({
          p_employee_id: user.employeeId,
        }),
      );
    }
    expect(user.personnelId).not.toBe(user.employeeId);
  });
  it.each([false, true])(
    'rechaza códigos en sprint nuevo, existan o no (%s)',
    async (exists) => {
      if (exists) repo.findStoriesByCodes.mockResolvedValue([existingStory()]);
      const result = await service.previewNewSprint('t', user, config, {
        stories: [{ ...dto.stories[0], code: 'HU-7' }],
      });
      expect(result.errors).toContainEqual(
        expect.objectContaining({
          row: 1,
          code: 'HU-7',
          message:
            'Al crear un sprint, envía la referencia externa en lugar del código',
        }),
      );
      expect(result.confirmationToken).toBeNull();
    },
  );
  it('rechaza contenido cambiado sin RPC', async () => {
    const preview = await service.previewNewSprint('t', user, config, dto);
    await expect(
      service.applyNewSprint(
        't',
        user,
        { ...config, objective: 'Otro' },
        {},
        { ...dto, confirmationToken: preview.confirmationToken! },
      ),
    ).rejects.toThrow('La confirmación no es válida');
    expect(sprint.createWithStoryLoad).not.toHaveBeenCalled();
  });
  it('usa la N firmada aunque la confirmación omita el número y rechaza cambiarla', async () => {
    const signed = { ...config, displayNumber: 26 };
    const preview = await service.previewNewSprint('t', user, signed, dto);
    const confirmation = {
      ...dto,
      confirmationToken: preview.confirmationToken!,
    };

    await expect(
      service.applyNewSprint(
        't',
        user,
        { ...config, displayNumber: 27 },
        {},
        confirmation,
      ),
    ).rejects.toThrow('La confirmación no es válida');
    expect(sprint.createWithStoryLoad).not.toHaveBeenCalled();

    const conflict = new ConflictException(
      'Ya existe Sprint-26 en este equipo',
    );
    sprint.createWithStoryLoad.mockRejectedValueOnce(conflict);
    await expect(
      service.applyNewSprint(
        't',
        user,
        { ...config, displayNumber: undefined },
        {},
        confirmation,
      ),
    ).rejects.toBe(conflict);
    expect(sprint.createWithStoryLoad).toHaveBeenCalledWith(
      't',
      { display_number: 26 },
      expect.any(Array),
      expect.any(String),
      user.employeeId,
    );
  });

  it('rechaza crear si la referencia aparece después de la vista previa', async () => {
    const input = {
      stories: [
        {
          ...dto.stories[0],
          externalSource: 'azure' as const,
          externalKey: 'HU-7',
        },
      ],
    };
    const preview = await service.previewNewSprint('t', user, config, input);
    repo.findStoriesByReferences.mockResolvedValue([
      existingStory({ external_source: 'azure', external_key: 'HU-7' }),
    ]);
    await expect(
      service.applyNewSprint(
        't',
        user,
        config,
        {},
        { ...input, confirmationToken: preview.confirmationToken! },
      ),
    ).rejects.toMatchObject(stale);
    expect(sprint.createWithStoryLoad).not.toHaveBeenCalled();
  });
  it('issues a token for only codeless rows and omits dbRow', async () => {
    const preview = await service.preview('t', 's', user, dto);
    expect(preview.confirmationToken).toEqual(expect.any(String));
    expect(preview.creates).toMatchObject([
      {
        row: 1,
        code: null,
        name: 'Historia',
        storyPoints: 3,
        estimatedWorkDays: null,
        assignee: null,
        status: 'planned',
        externalSource: null,
        externalKey: null,
      },
    ]);
    expect(preview.creates[0]).not.toHaveProperty('dbRow');
    expect(repo.findStoriesByCodes).not.toHaveBeenCalled();
  });
  it.each(['arch@b.com', 'sm@b.com'])(
    'accepts leader %s outside employees',
    async (assigneeEmail) => {
      expect(
        (
          await service.preview('t', 's', user, {
            stories: [{ ...dto.stories[0], assigneeEmail }],
          })
        ).errors,
      ).toEqual([]);
    },
  );
  it('returns null tokens when every row is blocked', async () => {
    const issue = jest.spyOn(tokens, 'issue');
    expect(
      await service.preview('t', 's', user, {
        stories: [{ ...dto.stories[0], assigneeEmail: 'x@y.com' }],
      }),
    ).toMatchObject({
      blocked: [{ row: 1 }],
      errors: [],
      confirmationToken: null,
      expiresAt: null,
    });
    expect(issue).not.toHaveBeenCalled();
  });
  it.each(['completed', 'cancelled'])(
    'blocks preview and apply on %s',
    async (status) => {
      sprint.findById.mockResolvedValue({ status });
      const issue = jest.spyOn(tokens, 'issue');
      await expect(service.preview('t', 's', user, dto)).rejects.toThrow(
        'No se puede modificar un sprint completado',
      );
      await expect(
        service.apply('t', 's', user, { ...dto, confirmationToken: 'x' }),
      ).rejects.toThrow('No se puede modificar un sprint completado');
      expect(issue).not.toHaveBeenCalled();
      expect(repo.apply).not.toHaveBeenCalled();
    },
  );
  it('rejects missing sprint', async () => {
    sprint.findById.mockResolvedValue(null);
    await expect(service.preview('t', 's', user, dto)).rejects.toMatchObject({
      status: 404,
      message: 'Sprint no encontrado',
      response: {
        statusCode: 404,
        message: 'Sprint no encontrado',
        error: 'Not Found',
        code: 'SPRINT_NOT_FOUND',
      },
    });
  });
  it.each(['preview', 'apply'] as const)(
    'rejects users without employeeId in %s',
    async (method) => {
      await expect(
        service[method]('t', 's', { ...user, employeeId: null }, dto),
      ).rejects.toMatchObject({
        status: 403,
        message: 'Tu usuario no tiene un empleado asociado',
      });
    },
  );
  it('requires confirmation', async () => {
    await expect(service.apply('t', 's', user, dto)).rejects.toThrow(
      'Falta confirmationToken; genera la vista previa primero',
    );
    expect(repo.apply).not.toHaveBeenCalled();
  });
  it('rejects altered content before RPC', async () => {
    const preview = await service.preview('t', 's', user, dto);
    await expect(
      service.apply('t', 's', user, {
        stories: [{ name: 'Otro', storyPoints: 3 }],
        confirmationToken: preview.confirmationToken!,
      }),
    ).rejects.toThrow(
      'La confirmación no es válida o venció; genera la vista previa de nuevo',
    );
    expect(repo.apply).not.toHaveBeenCalled();
  });
  it('rejects reassigned emails with 409 before RPC', async () => {
    const input = {
      stories: [{ ...dto.stories[0], assigneeEmail: ' A@X.COM ' }],
    };
    repo.findAssigneeMembers.mockResolvedValue([
      { id: 'first', email: 'a@x.com' },
    ]);
    const preview = await service.preview('t', 's', user, input);
    expect(preview.confirmationToken).toEqual(expect.any(String));
    repo.findAssigneeMembers.mockResolvedValue([
      { id: 'second', email: 'a@x.com' },
    ]);
    await expect(
      service.apply('t', 's', user, {
        ...input,
        confirmationToken: preview.confirmationToken!,
      }),
    ).rejects.toMatchObject(stale);
    expect(repo.apply).not.toHaveBeenCalled();
  });
  it('signs only used assignees and accepts reordered context', async () => {
    const input = {
      stories: [
        { ...dto.stories[0], assigneeEmail: ' A@X.COM ' },
        { ...dto.stories[0], assigneeEmail: 'sm@b.com' },
      ],
    };
    repo.findAssigneeMembers.mockResolvedValue([
      ...leaders,
      { id: 'first', email: 'a@x.com' },
      { id: 'unused', email: 'unused@x.com' },
    ]);
    const issue = jest.spyOn(tokens, 'issue');
    const preview = await service.preview('t', 's', user, input);
    expect(issue).toHaveBeenCalledWith(
      expect.objectContaining({
        content: {
          stories: [
            { ...dto.stories[0], assigneeEmail: 'a@x.com' },
            { ...dto.stories[0], assigneeEmail: 'sm@b.com' },
          ],
          teamId: 't',
        },
        plan: expect.objectContaining({
          creates: [
            expect.objectContaining({
              row: 1,
              assignee: expect.objectContaining({ id: 'first' }),
            }),
            expect.objectContaining({
              row: 2,
              assignee: expect.objectContaining({ id: 'sm' }),
            }),
          ],
        }),
      }),
    );
    repo.findAssigneeMembers.mockResolvedValue([
      ...leaders,
      { id: 'first', email: 'a@x.com' },
    ]);
    await service.apply('t', 's', user, {
      ...input,
      confirmationToken: preview.confirmationToken!,
    });
    expect(repo.apply).toHaveBeenCalled();
  });
  it.each([
    ['a', 'arch@b.com'],
    ['sm', 'sm@b.com'],
    ['member', 'member@b.com'],
    [null, null],
    ['outside', 'Fuera del equipo'],
  ])('shows current assignee %s as %s', async (assignedEmployeeId, from) => {
    repo.findAssigneeMembers.mockResolvedValue([
      ...leaders,
      { id: 'member', email: 'member@b.com' },
    ]);
    repo.findStoriesByCodes.mockResolvedValue([
      existingStory({
        status: 'in_progress',
        assigned_employee_id: assignedEmployeeId,
      }),
    ]);
    repo.findAssigneeMembers.mockResolvedValue([
      ...leaders,
      { id: 'member', email: 'member@b.com' },
      { id: 'new', email: 'new@b.com' },
    ]);
    const valid = await service.preview('t', 's', user, {
      overwrite: true,
      stories: [
        { ...dto.stories[0], code: 'HU-7', assigneeEmail: ' NEW@B.COM ' },
      ],
    });
    expect(valid.updates[0].changes).toEqual({
      assigneeEmail: { from, to: 'new@b.com' },
    });
  });
  it('verifies equal normalized content and applies db rows', async () => {
    const preview = await service.preview('t', 's', user, {
      stories: [{ name: ' Historia ', storyPoints: 3 }],
    });
    await expect(
      service.apply('t', 's', user, {
        ...dto,
        confirmationToken: preview.confirmationToken!,
      }),
    ).resolves.toEqual({ created: [{ id: 'new', code: 'HU-1' }], updated: [] });
    expect(repo.apply).toHaveBeenCalledWith(
      't',
      's',
      [{ name: 'Historia', story_points: 3, expected_id: null }],
      expect.any(String),
      '11111111-1111-4111-8111-111111111111',
    );
  });
  it.each(['appears', 'disappears', 'is replaced'])(
    'rejects changed target when reference HU-7 %s before apply',
    async (change) => {
      const input = {
        stories: [
          {
            ...dto.stories[0],
            externalSource: 'azure' as const,
            externalKey: ' hu-7 ',
          },
        ],
      };
      const existing = existingStory({
        external_source: 'azure',
        external_key: 'HU-7',
      });
      repo.findStoriesByReferences.mockResolvedValue(
        change === 'appears' ? [] : [existing],
      );
      const preview = await service.preview('t', 's', user, input);
      expect(preview.confirmationToken).toEqual(expect.any(String));
      expect(
        change === 'appears' ? preview.creates : preview.updates,
      ).toHaveLength(1);
      repo.findStoriesByReferences.mockResolvedValue(
        change === 'disappears'
          ? []
          : [
              {
                ...existing,
                id: change === 'is replaced' ? 'replacement' : existing.id,
              },
            ],
      );
      await expect(
        service.apply('t', 's', user, {
          ...input,
          confirmationToken: preview.confirmationToken!,
        }),
      ).rejects.toMatchObject(stale);
      expect(repo.apply).not.toHaveBeenCalled();
    },
  );
  it('signs aligned targets and sends expected_id for mixed creates and updates', async () => {
    const existingId = '11111111-1111-4111-8111-111111111111';
    repo.findStoriesByCodes.mockResolvedValue([
      existingStory({ id: existingId }),
    ]);
    const input = {
      stories: [
        { ...dto.stories[0], code: ' hu-7 ' },
        {
          ...dto.stories[0],
          externalSource: 'azure' as const,
          externalKey: ' hu-8 ',
        },
        dto.stories[0],
      ],
    };
    const issue = jest.spyOn(tokens, 'issue');
    const preview = await service.preview('t', 's', user, input);
    expect(issue).toHaveBeenCalledWith(
      expect.objectContaining({
        plan: expect.objectContaining({
          updates: [expect.objectContaining({ row: 1, storyId: existingId })],
          creates: [
            expect.objectContaining({ row: 2, storyId: null }),
            expect.objectContaining({ row: 3, storyId: null }),
          ],
        }),
      }),
    );
    await service.apply('t', 's', user, {
      ...input,
      confirmationToken: preview.confirmationToken!,
    });
    expect(repo.apply).toHaveBeenCalledWith(
      't',
      's',
      [
        {
          code: 'HU-7',
          name: 'Historia',
          story_points: 3,
          expected_id: existingId,
        },
        {
          external_source: 'azure',
          external_key: 'HU-8',
          name: 'Historia',
          story_points: 3,
          expected_id: null,
        },
        { name: 'Historia', story_points: 3, expected_id: null },
      ],
      expect.any(String),
      '11111111-1111-4111-8111-111111111111',
    );
  });
  it('rechaza la confirmación si la HU se mueve a otro sprint', async () => {
    const input = { stories: [{ ...dto.stories[0], code: 'HU-7' }] };
    repo.findStoriesByCodes.mockResolvedValue([existingStory()]);
    const preview = await service.preview('t', 's', user, input);
    repo.findStoriesByCodes.mockResolvedValue([
      existingStory({
        sprint_id: 'other',
        sprints: { name: 'Sprint-4', team_id: 't', status: 'planned' },
      }),
    ]);
    await expect(
      service.apply('t', 's', user, {
        ...input,
        confirmationToken: preview.confirmationToken!,
      }),
    ).rejects.toMatchObject(stale);
    expect(repo.apply).not.toHaveBeenCalled();
  });
  it('muestra primero el sprint con el menor número visible si hay HU duplicadas', async () => {
    repo.findStoriesByCodes.mockResolvedValue([
      {
        id: 'x',
        code: 'HU-7',
        sprint_id: 'ten',
        sprints: { name: 'Sprint-10', team_id: 't' },
      },
      {
        id: 'y',
        code: 'HU-7',
        sprint_id: 'two',
        sprints: { name: 'Sprint-2', team_id: 't' },
      },
    ]);
    const preview = await service.preview('t', 's', user, {
      stories: [{ ...dto.stories[0], code: 'HU-7' }],
    });
    expect(preview.skipped[0].message).toBe('HU-7 pertenece al Sprint-2');
  });

  it('updates destination stories despite historical duplicates and exposes changed assignee emails', async () => {
    repo.findStoriesByCodes.mockResolvedValue([
      existingStory({
        status: 'in_progress',
        story_points: '3',
        assigned_employee_id: 'old-person',
      }),
      {
        id: 'x',
        code: 'HU-7',
        sprint_id: 'other',
        sprints: { name: 'Sprint-4', team_id: 't', status: 'planned' },
      },
    ]);
    const preview = await service.preview('t', 's', user, {
      overwrite: true,
      stories: [{ ...dto.stories[0], code: 'HU-7', assigneeEmail: 'sm@b.com' }],
    });
    expect(preview.errors).toEqual([]);
    expect(preview.updates[0].changes).toEqual({
      assigneeEmail: { from: 'Fuera del equipo', to: 'sm@b.com' },
    });
    expect(preview.updates[0]).not.toHaveProperty('dbRow');
  });
  it('confirma solo las filas válidas si hay responsables bloqueados y HU omitidas', async () => {
    repo.findStoriesByCodes.mockResolvedValue([
      existingStory({ code: 'HU-7', status: 'completed' }),
      existingStory({
        id: 'other',
        code: 'HU-9',
        sprint_id: 's4',
        sprints: { name: 'Sprint-4', team_id: 't', status: 'in_progress' },
      }),
    ]);
    const person = { id: 'ana', name: 'Ana Pérez', email: 'ana@blucorela.com' };
    repo.findAssigneeMembers.mockResolvedValue([person]);
    repo.findAssigneeDirectory.mockResolvedValue([{ ...person, teams: [] }]);
    const input = {
      stories: [
        { ...dto.stories[0], assigneeEmail: 'unknown@bank.com' },
        {
          ...dto.stories[0],
          assigneeName: 'Perez, Ana',
          assigneeEmail: 'outside@bank.com',
        },
        { code: 'HU-7' },
        { code: 'HU-9' },
      ],
    };
    const preview = await service.preview('t', 's', user, input);
    expect(preview).toMatchObject({
      errors: [],
      blocked: [{ row: 1, reason: 'assignee' }],
      skipped: [
        {
          row: 3,
          reason: 'finalized',
          storyId: 'old',
          sprintId: 's',
          current: { status: 'completed' },
        },
        {
          row: 4,
          reason: 'other_sprint',
          storyId: 'other',
          sprintId: 's4',
          sprintStatus: 'in_progress',
        },
      ],
      assigneeConfirmations: [{ row: 2, receivedName: 'Perez, Ana', person }],
      confirmationToken: expect.any(String),
    });
    await service.apply('t', 's', user, {
      ...input,
      confirmationToken: preview.confirmationToken!,
    });
    expect(repo.apply).toHaveBeenCalledWith(
      't',
      's',
      [
        {
          name: 'Historia',
          story_points: 3,
          assigned_employee_id: 'ana',
          expected_id: null,
        },
      ],
      expect.any(String),
      user.employeeId,
    );
  });

  it('rechaza al confirmar si cambió el sprint de una fila que sigue omitida', async () => {
    const input = { stories: [...dto.stories, { code: 'HU-7' }] };
    const moved = (sprintId: string) => existingStory({ sprint_id: sprintId });
    repo.findStoriesByCodes.mockResolvedValue([moved('s2')]);
    const preview = await service.preview('t', 's', user, input);
    expect(preview.confirmationToken).toEqual(expect.any(String));
    repo.findStoriesByCodes.mockResolvedValue([moved('s3')]);
    await expect(
      service.apply('t', 's', user, {
        ...input,
        confirmationToken: preview.confirmationToken!,
      }),
    ).rejects.toMatchObject(stale);
    expect(repo.apply).not.toHaveBeenCalled();
  });

  it('rechaza la confirmación cuando el responsable por nombre sale del equipo', async () => {
    const person = { id: 'ana', name: 'Ana Pérez', email: 'ana@blucorela.com' };
    repo.findAssigneeMembers.mockResolvedValue([person]);
    repo.findAssigneeDirectory.mockResolvedValue([{ ...person, teams: [] }]);
    const input = {
      stories: [
        { ...dto.stories[0], assigneeName: 'Ana Pérez' },
        dto.stories[0],
      ],
    };
    const preview = await service.preview('t', 's', user, input);
    expect(preview.assigneeConfirmations).toHaveLength(1);
    repo.findAssigneeMembers.mockResolvedValue([]);
    repo.findAssigneeDirectory.mockResolvedValue([
      {
        ...person,
        teams: [{ id: 'new', code: 'new', name: 'Equipo nuevo' }],
      },
    ]);
    await expect(
      service.apply('t', 's', user, {
        ...input,
        confirmationToken: preview.confirmationToken!,
      }),
    ).rejects.toMatchObject(stale);
    expect(repo.apply).not.toHaveBeenCalled();
  });

  it('crea el sprint solo con las filas válidas y no lo crea si todas se bloquean', async () => {
    const blocked = { ...dto.stories[0], assigneeEmail: 'unknown@bank.com' };
    const allBlocked = { stories: [blocked] };
    expect(
      await service.previewNewSprint('t', user, config, allBlocked),
    ).toMatchObject({
      creates: [],
      blocked: [{ row: 1 }],
      confirmationToken: null,
    });
    await expect(
      service.applyNewSprint('t', user, config, {}, allBlocked),
    ).rejects.toMatchObject({ status: 400 });
    expect(sprint.createWithStoryLoad).not.toHaveBeenCalled();

    const mixed = {
      stories: [
        blocked,
        {
          ...dto.stories[0],
          externalSource: 'jira' as const,
          externalKey: 'BELCMW-167',
        },
      ],
    };
    const preview = await service.previewNewSprint('t', user, config, mixed);
    expect(preview.confirmationToken).toEqual(expect.any(String));
    await service.applyNewSprint(
      't',
      user,
      config,
      {},
      { ...mixed, confirmationToken: preview.confirmationToken! },
    );
    expect(sprint.createWithStoryLoad).toHaveBeenCalledWith(
      't',
      { display_number: 24 },
      [
        {
          name: 'Historia',
          story_points: 3,
          external_source: 'jira',
          external_key: 'BELCMW-167',
          expected_id: null,
        },
      ],
      expect.any(String),
      user.employeeId,
    );
  });

  it('no consulta el directorio global para un correo vigente del equipo', async () => {
    const preview = await service.preview('t', 's', user, {
      stories: [{ ...dto.stories[0], assigneeEmail: 'arch@b.com' }],
    });
    expect(preview.creates[0].assignee).toMatchObject({
      id: 'a',
      email: 'arch@b.com',
    });
    expect(repo.findAssigneeDirectory).not.toHaveBeenCalled();
  });

  it('propagates replay conflict', async () => {
    const preview = await service.preview('t', 's', user, dto);
    repo.apply.mockRejectedValue(
      new ConflictException('Esta confirmación ya se usó'),
    );
    await expect(
      service.apply('t', 's', user, {
        ...dto,
        confirmationToken: preview.confirmationToken!,
      }),
    ).rejects.toMatchObject({
      status: 409,
      message: 'Esta confirmación ya se usó',
    });
  });
  it.each(['existing', 'new'] as const)(
    'usa el período %s y distingue vacaciones parciales y completas',
    async (entry) => {
      const start = entry === 'new' ? config.startDate : '2026-12-01';
      const end = entry === 'new' ? config.endDate : '2026-12-15';
      sprint.findById.mockResolvedValue({
        id: 's',
        name: 'Sprint-1',
        status: 'planned',
        startDate: start,
        endDate: end,
      });
      repo.findAssigneeMembers.mockImplementation((_team, from, to) => {
        expect([from, to]).toEqual([start, end]);
        return Promise.resolve([
          {
            id: 'partial',
            name: 'Ana Pérez',
            email: 'partial@x.com',
            onVacation: { kind: 'parcial', dates: [] },
          },
          {
            id: 'full',
            name: 'Eva Pérez',
            email: 'full@x.com',
            onVacation: { kind: 'completo', dates: [] },
          },
        ]);
      });
      const input = {
        stories: [
          { ...dto.stories[0], assigneeEmail: 'partial@x.com' },
          { ...dto.stories[0], assigneeEmail: 'full@x.com' },
        ],
      };
      const preview =
        entry === 'new'
          ? await service.previewNewSprint('t', user, config, input)
          : await service.preview('t', 's', user, input);
      expect(preview.creates).toHaveLength(1);
      expect(preview.warnings).toEqual([
        { row: 1, message: expect.stringContaining('parte del sprint') },
      ]);
      expect(preview.blocked).toEqual([
        expect.objectContaining({
          row: 2,
          message: expect.stringContaining('todo el sprint'),
        }),
      ]);
    },
  );
  it('avisa si conserva al responsable de vacaciones y bloquea cambiar otra HU a esa persona', async () => {
    repo.findStoriesByCodes.mockResolvedValue([
      existingStory({ assigned_employee_id: 'full' }),
      existingStory({ id: 'other', code: 'HU-8', assigned_employee_id: 'a' }),
    ]);
    repo.findAssigneeMembers.mockResolvedValue([
      ...leaders,
      {
        id: 'full',
        name: 'Eva Pérez',
        email: 'full@x.com',
        onVacation: { kind: 'completo', dates: [] },
      },
    ]);
    const preview = await service.preview('t', 's', user, {
      overwrite: true,
      stories: ['HU-7', 'HU-8'].map((code) => ({
        ...dto.stories[0],
        code,
        description: 'Cambio',
        assigneeEmail: 'full@x.com',
      })),
    });
    expect(preview.updates).toEqual([
      expect.objectContaining({
        code: 'HU-7',
        changes: { description: { from: null, to: 'Cambio' } },
      }),
    ]);
    expect(preview.warnings).toEqual([
      {
        row: 1,
        message: expect.stringContaining('Se conservará como responsable'),
      },
    ]);
    expect(preview.blocked).toEqual([
      expect.objectContaining({
        row: 2,
        message: expect.stringContaining('Elige otro responsable'),
      }),
    ]);
  });
  const mixedOverwrite = {
    stories: [
      {
        code: 'HU-7',
        externalSource: 'jira' as const,
        externalKey: 'ABC-7',
        storyPoints: 5,
      },
      dto.stories[0],
    ],
  };

  it('omite textos largos y aplica las filas dentro de los límites', async () => {
    const valid = {
      ...dto.stories[0],
      name: 'a'.repeat(180),
      description: 'b'.repeat(5000),
    };
    const input = {
      stories: [
        valid,
        { ...dto.stories[0], name: 'a'.repeat(181) },
        { ...dto.stories[0], description: 'b'.repeat(5001) },
      ],
    };
    const preview = await service.preview('t', 's', user, input);
    expect(preview.errors).toEqual([]);
    expect(preview.creates.map(({ row }) => row)).toEqual([1]);
    expect(preview.skipped).toMatchObject([
      {
        row: 2,
        reason: 'too_long',
        message:
          'El nombre tiene 181 caracteres y el máximo es 180. Acórtalo y vuelve a cargarla',
      },
      {
        row: 3,
        reason: 'too_long',
        message:
          'La descripción tiene 5001 caracteres y el máximo es 5000. Acórtala y vuelve a cargarla',
      },
    ]);
    await service.apply('t', 's', user, {
      ...input,
      confirmationToken: preview.confirmationToken!,
    });
    expect(repo.apply.mock.calls[0][2]).toEqual([
      {
        expected_id: null,
        name: valid.name,
        description: valid.description,
        story_points: 3,
      },
    ]);
  });

  it('expone el cambio pendiente y no emite token sin respuesta', async () => {
    repo.findStoriesByCodes.mockResolvedValue([existingStory()]);
    const preview = await service.preview('t', 's', user, mixedOverwrite);
    expect(preview.confirmationToken).toBeNull();
    expect(preview.updates).toEqual([]);
    expect(preview.pendingOverwrite).toMatchObject([
      { row: 1, code: 'HU-7', changes: { storyPoints: { from: 3, to: 5 } } },
    ]);
    expect(preview.pendingOverwrite[0]).not.toHaveProperty('dbRow');
    expect(preview.warnings).toEqual([]);
  });

  it.each([true, false])(
    'aplica la decisión overwrite=%s',
    async (overwrite) => {
      repo.findStoriesByCodes.mockResolvedValue([existingStory()]);
      const input = { ...mixedOverwrite, overwrite };
      const preview = await service.preview('t', 's', user, input);
      expect(preview.confirmationToken).toEqual(expect.any(String));
      expect(preview.pendingOverwrite).toEqual([]);
      expect(preview.updates.map(({ code }) => code)).toEqual(
        overwrite ? ['HU-7'] : [],
      );
      expect(preview.skipped.map(({ reason }) => reason)).toEqual(
        overwrite ? [] : ['kept'],
      );
      expect(preview.warnings.map(({ message }) => message)).toEqual(
        overwrite
          ? [
              'Ya existe una historia con la referencia ABC-7 (HU-7). Se va a sobrescribir',
            ]
          : [],
      );
      await service.apply('t', 's', user, {
        ...input,
        confirmationToken: preview.confirmationToken!,
      });
      expect(repo.apply.mock.calls[0][2]).toEqual([
        ...(overwrite
          ? [
              {
                expected_id: 'old',
                code: 'HU-7',
                external_source: 'jira',
                external_key: 'ABC-7',
                story_points: 5,
              },
            ]
          : []),
        { expected_id: null, name: 'Historia', story_points: 3 },
      ]);
    },
  );

  it('permite confirmar una reimportación idéntica sin preguntar', async () => {
    repo.findStoriesByReferences.mockResolvedValue([
      existingStory({ external_source: 'jira', external_key: 'ABC-7' }),
    ]);
    const preview = await service.preview('t', 's', user, {
      stories: [
        { ...dto.stories[0], externalSource: 'jira', externalKey: 'ABC-7' },
      ],
    });
    expect(preview.confirmationToken).toEqual(expect.any(String));
    expect(preview.updates).toMatchObject([{ code: 'HU-7', changes: {} }]);
    expect(preview.pendingOverwrite).toEqual([]);
    expect(preview.warnings).toEqual([]);
  });

  it.each([
    ['in_progress', 'En progreso'],
    ['blocked', 'Bloqueada'],
  ])('avisa del retroceso desde %s', async (status, label) => {
    repo.findStoriesByCodes.mockResolvedValue([existingStory({ status })]);
    const preview = await service.preview('t', 's', user, {
      stories: [{ code: 'HU-7', status: 'planned' }],
      overwrite: true,
    });
    expect(preview.warnings).toEqual([
      { row: 1, message: `Retroceso de estado: ${label} → Planificada` },
    ]);
  });

  it('rechaza cambiar overwrite aun cuando el plan sea idéntico', async () => {
    const preview = await service.preview('t', 's', user, {
      ...dto,
      overwrite: true,
    });
    expect(preview.confirmationToken).toEqual(expect.any(String));
    await expect(
      service.apply('t', 's', user, {
        ...dto,
        overwrite: false,
        confirmationToken: preview.confirmationToken!,
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(repo.apply).not.toHaveBeenCalled();
  });
  it('conserva las HU existentes sin validar sus cambios y permite crear las nuevas', async () => {
    repo.findStoriesByCodes.mockResolvedValue([
      existingStory({ status: 'completed' }),
    ]);
    const preview = await service.preview('t', 's', user, {
      overwrite: false,
      stories: [
        {
          code: 'HU-7',
          name: 'x'.repeat(181),
          description: 'x'.repeat(5001),
          status: 'in_progress',
          assigneeName: 'Desconocido',
        },
        ...dto.stories,
      ],
    });
    expect(preview.skipped).toMatchObject([
      { reason: 'kept', message: 'Se conservará la HU existente sin cambios' },
    ]);
    expect(preview.errors).toEqual([]);
    expect(preview.blocked).toEqual([]);
    expect(preview.warnings).toEqual([]);
    expect(preview.assigneeConfirmations).toEqual([]);
    expect(preview.pendingOverwrite).toEqual([]);
    expect(preview.creates).toHaveLength(1);
    expect(preview.confirmationToken).toEqual(expect.any(String));
    expect(repo.findAssigneeDirectory).not.toHaveBeenCalled();
  });

  it('ignora espacios exteriores y CRLF al comparar nombre y descripción', async () => {
    repo.findStoriesByCodes.mockResolvedValue([
      existingStory({ name: '  A\r\nB  ', description: '  C\r\nD  ' }),
    ]);
    const preview = await service.preview('t', 's', user, {
      stories: [{ code: 'HU-7', name: 'A\nB', description: 'C\nD' }],
    });
    expect(preview.pendingOverwrite).toEqual([]);
    expect(preview.updates).toMatchObject([{ changes: {} }]);
  });

  it('rechaza confirmar con overwrite true un token emitido sin overwrite', async () => {
    const preview = await service.preview('t', 's', user, dto);
    expect(preview.confirmationToken).toEqual(expect.any(String));
    await expect(
      service.apply('t', 's', user, {
        ...dto,
        overwrite: true,
        confirmationToken: preview.confirmationToken!,
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(repo.apply).not.toHaveBeenCalled();
  });

  it('omite too_long al crear un sprint y permite cargar la HU válida', async () => {
    const preview = await service.previewNewSprint('t', user, config, {
      stories: [...dto.stories, { name: 'x'.repeat(181), storyPoints: 1 }],
    });
    expect(preview.skipped).toMatchObject([{ row: 2, reason: 'too_long' }]);
    expect(preview.creates).toHaveLength(1);
    expect(preview.errors).toEqual([]);
    expect(preview.confirmationToken).toEqual(expect.any(String));
  });
});
