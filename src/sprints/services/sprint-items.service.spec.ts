import { BadRequestException } from '@nestjs/common';
import { SprintItemsService } from './sprint-items.service';
import { SprintItemsRepository } from '../repositories/sprint-items.repository';
import { SprintsRepository } from '../repositories/sprints.repository';

describe('SprintItemsService', () => {
  const itemsRepository = {
    update: jest.fn(),
    create: jest.fn(),
    nextCode: jest.fn(),
    findStoryAssignee: jest.fn(),
    findAll: jest.fn(),
    createInitiative: jest.fn(),
    updateInitiative: jest.fn(),
    deleteInitiative: jest.fn(),
    remove: jest.fn(),
  };
  const sprintsRepository = {
    findById: jest.fn(),
  };
  let service: SprintItemsService;

  beforeEach(() => {
    jest.clearAllMocks();
    sprintsRepository.findById.mockResolvedValue({
      id: 'sprint-id',
      status: 'in_progress',
    });
    itemsRepository.update.mockResolvedValue({ id: 'item-id' });
    itemsRepository.createInitiative.mockResolvedValue({ id: 'item-id' });
    itemsRepository.updateInitiative.mockResolvedValue({ id: 'item-id' });
    service = new SprintItemsService(
      itemsRepository as unknown as SprintItemsRepository,
      sprintsRepository as unknown as SprintsRepository,
    );
  });

  it('rechaza modificar un sprint completado', async () => {
    sprintsRepository.findById.mockResolvedValue({ status: 'completed' });
    await expect(
      service.update('team-id', 'sprint-id', 'item-id', 'stories', {
        name: 'HU',
      }),
    ).rejects.toThrow('No se puede modificar un sprint completado');
  });

  it.each([
    ['completed', '2026-09-06T03:59:59Z', '2026-09-05'],
    ['cancelled', null, '2026-09-12'],
    ['in_progress', null, undefined],
    ['planned', null, undefined],
  ])(
    'lista iniciativas de un sprint %s con la fecha correspondiente',
    async (status, closedAt, referenceDate) => {
      sprintsRepository.findById.mockResolvedValue({
        id: 'sprint-id',
        status,
        closedAt,
        endDate: '2026-09-12',
      });
      const initiatives = [{ id: 'initiative-id' }];
      itemsRepository.findAll.mockResolvedValue(initiatives);

      await expect(
        service.findAll('team-id', 'sprint-id', 'initiatives'),
      ).resolves.toEqual(initiatives);
      expect(itemsRepository.findAll).toHaveBeenCalledWith(
        'sprint_initiatives',
        'sprint-id',
        referenceDate,
      );
    },
  );

  it('rechaza cambiar el código de una HU sin escribir en el repositorio', async () => {
    itemsRepository.findAll.mockResolvedValue([
      { id: 'item-id', code: ' hu-1 ', status: 'pending' },
    ]);

    const request = service.update(
      'team-id',
      'sprint-id',
      'item-id',
      'stories',
      {
        code: ' HU-2 ',
      },
    );

    await expect(request).rejects.toBeInstanceOf(BadRequestException);
    await expect(request).rejects.toThrow(
      'El código de una HU no se puede cambiar',
    );
    expect(itemsRepository.update).not.toHaveBeenCalled();
  });

  it('actualiza una HU con código equivalente sin incluir code en el payload', async () => {
    itemsRepository.findAll.mockResolvedValue([
      { id: 'item-id', code: 'HU-1', status: 'pending' },
    ]);

    await expect(
      service.update('team-id', 'sprint-id', 'item-id', 'stories', {
        code: ' hu-1 ',
        name: 'Nombre actualizado',
      }),
    ).resolves.toEqual({ id: 'item-id', warnings: [] });

    expect(itemsRepository.update).toHaveBeenCalledWith(
      'sprint_user_stories',
      'sprint-id',
      'item-id',
      { name: 'Nombre actualizado' },
    );
    expect(itemsRepository.update.mock.calls[0][3]).not.toHaveProperty('code');
  });

  it.each([true, false])(
    'borra por RPC y devuelve masterCancelled=%s',
    async (masterCancelled) => {
      itemsRepository.deleteInitiative.mockResolvedValue(masterCancelled);
      await expect(
        service.remove('team-id', 'sprint-id', 'item-id', 'initiatives'),
      ).resolves.toEqual({ masterCancelled });
      expect(itemsRepository.deleteInitiative).toHaveBeenCalledWith(
        'team-id',
        'sprint-id',
        'item-id',
      );
      expect(sprintsRepository.findById).not.toHaveBeenCalled();
      expect(itemsRepository.remove).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['stories', 'sprint_user_stories'],
    ['bugs', 'sprint_bugs'],
    ['risks', 'sprint_risks'],
  ] as const)('mantiene el DELETE de %s sin cuerpo', async (kind, table) => {
    itemsRepository.remove.mockResolvedValue(true);
    await expect(
      service.remove('team-id', 'sprint-id', 'item-id', kind),
    ).resolves.toBeUndefined();
    expect(sprintsRepository.findById).toHaveBeenCalledWith(
      'team-id',
      'sprint-id',
    );
    expect(itemsRepository.remove).toHaveBeenCalledWith(
      table,
      'sprint-id',
      'item-id',
    );
    expect(itemsRepository.deleteInitiative).not.toHaveBeenCalled();
  });

  it('clears resolved_at when reopening a bug', async () => {
    await service.update('team-id', 'sprint-id', 'item-id', 'bugs', {
      status: 'open',
    });

    expect(itemsRepository.update).toHaveBeenCalledWith(
      'sprint_bugs',
      'sprint-id',
      'item-id',
      { status: 'open', resolved_at: null },
    );
  });

  it('creates the master and sprint initiative through one transactional call', async () => {
    await service.create('team-id', 'sprint-id', 'initiatives', {
      name: 'Initiative',
      startDate: '2026-09-01',
    });

    expect(itemsRepository.createInitiative).toHaveBeenCalledWith(
      'team-id',
      'sprint-id',
      {
        name: 'Initiative',
        start_date: '2026-09-01',
      },
    );
  });

  it('updates the master and sprint initiative through one transactional call', async () => {
    await service.update('team-id', 'sprint-id', 'item-id', 'initiatives', {
      progressPercentage: 50,
    });

    expect(itemsRepository.updateInitiative).toHaveBeenCalledWith(
      'team-id',
      'sprint-id',
      'item-id',
      { progress_percentage: 50 },
    );
    expect(itemsRepository.update).not.toHaveBeenCalled();
  });

  it('clears resolved_at when monitoring a previously resolved risk', async () => {
    await service.update('team-id', 'sprint-id', 'item-id', 'risks', {
      status: 'monitoring',
    });

    expect(itemsRepository.update).toHaveBeenCalledWith(
      'sprint_risks',
      'sprint-id',
      'item-id',
      { status: 'monitoring', resolved_at: null },
    );
  });
  it.each(['create', 'update'] as const)(
    '%s devuelve el aviso parcial y guarda la HU',
    async (operation) => {
      sprintsRepository.findById.mockResolvedValue({
        teamId: 'team-id',
        id: 'sprint-id',
        status: 'in_progress',
        startDate: '2026-12-17',
        endDate: '2026-12-19',
      });
      itemsRepository.findAll.mockResolvedValue([
        { id: 'item-id', assignedEmployeeId: 'ana' },
      ]);
      itemsRepository.findStoryAssignee.mockResolvedValue({
        name: 'Ana',
        onVacation: {
          kind: 'parcial',
          dates: [{ startDate: '2026-12-17', endDate: '2026-12-17' }],
        },
      });
      itemsRepository.create.mockResolvedValue({ id: 'item-id' });
      const result =
        operation === 'create'
          ? service.create('team-id', 'sprint-id', 'stories', {
              name: 'HU',
              assignedEmployeeId: 'ana',
            })
          : service.update('team-id', 'sprint-id', 'item-id', 'stories', {
              name: 'HU',
            });
      await expect(result).resolves.toMatchObject({
        id: 'item-id',
        warnings: [
          {
            code: 'ASSIGNEE_PARTIAL_VACATION',
            message: expect.stringContaining('parte del sprint'),
          },
        ],
      });
      expect(itemsRepository.findStoryAssignee).toHaveBeenCalledWith(
        'team-id',
        '2026-12-17',
        '2026-12-19',
        'ana',
      );
      expect(itemsRepository[operation]).toHaveBeenCalled();
    },
  );
});
