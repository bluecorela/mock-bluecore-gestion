import { BadRequestException, ConflictException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { SupabaseClient } from '../../supabase/supabase.client';
import { SprintItemsService } from '../services/sprint-items.service';
import { SprintItemsRepository } from './sprint-items.repository';
import { SprintsRepository } from './sprints.repository';

describe('SprintItemsService con errores de escritura del repositorio', () => {
  const message = 'No se puede modificar un sprint cerrado';
  const rpc = jest.fn();
  const from = jest.fn();
  const insert = jest.fn();
  const single = jest.fn();
  let service: SprintItemsService;

  beforeEach(async () => {
    jest.resetAllMocks();
    const module = await Test.createTestingModule({
      providers: [
        SprintItemsService,
        SprintItemsRepository,
        {
          provide: SupabaseClient,
          useValue: { getV2Client: () => ({ rpc, from }) },
        },
        {
          provide: SprintsRepository,
          useValue: {
            findById: jest.fn((_teamId: string, id: string) =>
              Promise.resolve({ id, status: 'in_progress' }),
            ),
          },
        },
      ],
    }).compile();
    service = module.get(SprintItemsService);
  });

  it('prioriza details conocido sobre el texto SQL', async () => {
    rpc.mockResolvedValue({
      error: {
        code: 'P0001',
        details: 'STORY_NOT_FOUND',
        message: 'Texto diferente',
      },
    });
    await expect(
      service.moveStory('team', 'source', 'story', 'target'),
    ).rejects.toMatchObject({
      status: 404,
      response: { statusCode: 404, code: 'STORY_NOT_FOUND' },
    });
  });

  it.each([true, false])(
    'envía el DELETE a la RPC y devuelve masterCancelled=%s',
    async (masterCancelled) => {
      rpc.mockResolvedValue({ data: masterCancelled, error: null });
      await expect(
        service.remove('team', 'sprint', 'item', 'initiatives'),
      ).resolves.toEqual({ masterCancelled });
      expect(rpc).toHaveBeenCalledWith('delete_sprint_initiative', {
        p_team_id: 'team',
        p_sprint_id: 'sprint',
        p_item_id: 'item',
      });
      expect(from).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['INITIATIVE_NOT_FOUND', 404],
    ['SPRINT_NOT_WRITABLE', 400],
  ])('traduce %s al eliminar una iniciativa', async (code, status) => {
    rpc.mockResolvedValue({ error: { code: 'P0001', details: code } });
    await expect(
      service.remove('team', 'sprint', 'item', 'initiatives'),
    ).rejects.toMatchObject({
      status,
      response: { code },
    });
  });
  it('devuelve 400 y el mensaje si el sprint se cierra después de requireWritableSprint', async () => {
    rpc.mockResolvedValue({ data: 'HU-1', error: null });
    from.mockReturnValue({ insert });
    insert.mockReturnValue({ select: () => ({ single }) });
    single.mockResolvedValue({
      data: null,
      error: { code: 'P0001', message },
    });

    const request = service.create('team', 'sprint', 'stories', {
      name: 'HU concurrente',
      storyPoints: 3,
    });
    await expect(request).rejects.toBeInstanceOf(BadRequestException);
    await expect(request).rejects.toMatchObject({
      status: 400,
      message: 'No se puede modificar un sprint completado',
    });
    expect(from).toHaveBeenCalledWith('sprint_user_stories');
    expect(insert).toHaveBeenCalledWith({
      sprint_id: 'sprint',
      code: 'HU-1',
      name: 'HU concurrente',
      story_points: 3,
    });
  });

  it('devuelve 400 y el mensaje si el destino se cierra antes del movimiento', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: 'P0001', message } });

    const request = service.moveStory('team', 'source', 'story', 'target');
    await expect(request).rejects.toBeInstanceOf(BadRequestException);
    await expect(request).rejects.toMatchObject({
      status: 400,
      message: 'No se puede modificar un sprint completado',
    });
    expect(rpc).toHaveBeenCalledWith('move_sprint_story', {
      p_team_id: 'team',
      p_source_sprint_id: 'source',
      p_story_id: 'story',
      p_target_sprint_id: 'target',
    });
  });
});

describe('SprintItemsRepository con códigos duplicados', () => {
  const from = jest.fn();
  const rpc = jest.fn();
  const single = jest.fn();
  let repository: SprintItemsRepository;

  beforeEach(async () => {
    jest.resetAllMocks();
    const query = {
      insert: jest.fn().mockReturnThis(),
      update: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      single,
      maybeSingle: single,
    };
    from.mockReturnValue(query);
    single.mockResolvedValue({ data: null, error: { code: '23505' } });
    const module = await Test.createTestingModule({
      providers: [
        SprintItemsRepository,
        {
          provide: SupabaseClient,
          useValue: { getV2Client: () => ({ from, rpc }) },
        },
      ],
    }).compile();
    repository = module.get(SprintItemsRepository);
  });

  it('moveStory traduce 23505 a 409 con el mensaje de HU', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: '23505' } });
    const request = repository.moveStory('team', 'source', 'story', 'target');
    await expect(request).rejects.toBeInstanceOf(ConflictException);
    await expect(request).rejects.toMatchObject({
      status: 409,
      message:
        'El código de la HU ya existe en otro sprint; vuelve a intentarlo',
    });
  });

  it.each(['create', 'update'] as const)(
    '%s traduce el conflicto de código de una HU',
    async (operation) => {
      const request =
        operation === 'create'
          ? repository.create('sprint_user_stories', { code: 'HU-1' })
          : repository.update('sprint_user_stories', 'sprint', 'story', {
              name: 'Nombre actualizado',
            });

      await expect(request).rejects.toBeInstanceOf(ConflictException);
      await expect(request).rejects.toThrow(
        'El código de la HU ya existe en otro sprint; vuelve a intentarlo',
      );
    },
  );

  it.each([
    [
      'create',
      { code: 'P0001', details: 'ASSIGNEE_NOT_IN_TEAM' },
      400,
      'El responsable debe ser integrante activo, líder vigente o cubrir al equipo durante el sprint',
    ],
    [
      'update',
      { code: 'P0001', details: 'ASSIGNEE_NOT_IN_TEAM' },
      400,
      'El responsable debe ser integrante activo, líder vigente o cubrir al equipo durante el sprint',
    ],
    [
      'create',
      { code: 'P0001', details: 'ASSIGNEE_ON_VACATION' },
      409,
      'La persona está de vacaciones durante todo el sprint',
    ],
    [
      'update',
      { code: '40001' },
      409,
      'Cambió el acceso al equipo. Reintenta la operación.',
    ],
  ] as const)(
    '%s traduce errores de asignación de la base %j',
    async (method, error, status, message) => {
      single.mockResolvedValue({ data: null, error });
      const assigned = { assigned_employee_id: 'e' };
      const request =
        method === 'create'
          ? repository.create('sprint_user_stories', assigned)
          : repository.update(
              'sprint_user_stories',
              'sprint',
              'story',
              assigned,
            );
      await expect(request).rejects.toMatchObject({ status, message });
    },
  );

  it.each(['create', 'update'] as const)(
    '%s conserva el mensaje de conflicto de bugs',
    async (operation) => {
      const request =
        operation === 'create'
          ? repository.create('sprint_bugs', { code: 'BUG-1' })
          : repository.update('sprint_bugs', 'sprint', 'bug', { name: 'Bug' });

      await expect(request).rejects.toBeInstanceOf(ConflictException);
      await expect(request).rejects.toThrow(
        'Conflict while saving sprint_bugs',
      );
    },
  );
});

describe('SprintItemsRepository al borrar HU con bugs asociados', () => {
  it('traduce 23503 a 400 con un mensaje en español', async () => {
    const eq = jest.fn();
    eq.mockReturnValueOnce({ eq }).mockResolvedValueOnce({
      error: {
        code: '23503',
        message: 'violates foreign key constraint sprint_bugs_story_id_fkey',
      },
      count: null,
    });
    const from = jest.fn().mockReturnValue({
      delete: jest.fn().mockReturnValue({ eq }),
    });
    const module = await Test.createTestingModule({
      providers: [
        SprintItemsRepository,
        {
          provide: SupabaseClient,
          useValue: { getV2Client: () => ({ from }) },
        },
      ],
    }).compile();

    const request = module
      .get(SprintItemsRepository)
      .remove('sprint_user_stories', 'sprint', 'story');
    await expect(request).rejects.toMatchObject({
      status: 400,
      message: 'No se puede eliminar la HU porque tiene bugs asociados',
    });
    expect(from).toHaveBeenCalledWith('sprint_user_stories');
    expect(eq.mock.calls).toEqual([
      ['id', 'story'],
      ['sprint_id', 'sprint'],
    ]);
  });
});

describe('SprintItemsRepository lista bugs con su HU', () => {
  it.each([
    ['HU movida a otro sprint', 'story-id', { code: 'HU-12', name: 'Login' }],
    ['sin HU', null, null],
    ['HU inexistente', 'missing-story', null],
  ])('incluye story para %s', async (_name, storyId, story) => {
    const query = {
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      order: jest.fn().mockResolvedValue({
        data: [{ id: 'bug', story_id: storyId, story }],
        error: null,
      }),
    };
    const module = await Test.createTestingModule({
      providers: [
        SprintItemsRepository,
        {
          provide: SupabaseClient,
          useValue: { getV2Client: () => ({ from: () => query }) },
        },
      ],
    }).compile();
    const repository = module.get(SprintItemsRepository);
    expect(await repository.findAll('sprint_bugs', 'source')).toEqual([
      { id: 'bug', storyId, story, responsibleEmployeeName: null },
    ]);
    expect(query.select).toHaveBeenCalledWith(
      '*,responsible:employees!responsible_employee_id(full_name),story:sprint_user_stories!sprint_bugs_story_id_fkey(code,name)',
    );
    expect(query.eq.mock.calls).toEqual([['sprint_id', 'source']]);
    await repository.findAll('sprint_user_stories', 'source');
    expect(query.select).toHaveBeenLastCalledWith(
      '*,assignee:employees!assigned_employee_id(full_name)',
    );
  });
});

describe('Nombres de responsables', () => {
  it.each([
    [
      'sprint_user_stories',
      { assignee: { full_name: 'Ana' } },
      { assignedEmployeeName: 'Ana' },
    ],
    [
      'sprint_bugs',
      { responsible: { full_name: 'Ana' } },
      { responsibleEmployeeName: 'Ana' },
    ],
    [
      'sprint_risks',
      {
        responsible: { full_name: 'Ana' },
        responsible_name: 'Soporte externo',
      },
      {
        responsibleName: 'Soporte externo',
        responsibleEmployeeName: 'Ana',
        resolvedResponsibleName: 'Soporte externo',
      },
    ],
  ] as const)(
    'devuelve nombres sin consultar integrantes para %s',
    async (table, data, expected) => {
      const from = jest.fn(() => ({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        order: jest.fn().mockResolvedValue({ data: [data], error: null }),
      }));
      const repo = new SprintItemsRepository({
        getV2Client: () => ({ from }),
      } as unknown as SupabaseClient);
      expect(await repo.findAll(table, 'sprint')).toEqual([
        expect.objectContaining(expected),
      ]);
      expect(from.mock.calls).toEqual([[table]]);
    },
  );
});

it('calcula el estado de la copia con la fecha de referencia de su sprint', async () => {
  const query = {
    select: jest.fn().mockReturnThis(),
    eq: jest.fn().mockReturnThis(),
    order: jest.fn().mockResolvedValue({
      data: [
        {
          status: 'planned',
          start_date: '2026-09-01',
          planned_end_date: '2026-09-12',
          progress_percentage: 40,
        },
      ],
      error: null,
    }),
  };
  const module = await Test.createTestingModule({
    providers: [
      SprintItemsRepository,
      {
        provide: SupabaseClient,
        useValue: { getV2Client: () => ({ from: () => query }) },
      },
    ],
  }).compile();
  const repository = module.get(SprintItemsRepository);

  await expect(
    repository.findAll('sprint_initiatives', 'sprint-id', '2026-09-05'),
  ).resolves.toEqual([expect.objectContaining({ status: 'in_progress' })]);
});
