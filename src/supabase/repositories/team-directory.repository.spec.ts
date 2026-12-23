import { Test } from '@nestjs/testing';
import { SupabaseClient } from '../supabase.client';
import { TeamDirectoryRepository } from './team-directory.repository';

describe('Listados heredados de equipos', () => {
  const active = { id: 'a', code: 'alfa', name: 'Alfa', status: 'active' };
  const inactive = { id: 'b', code: 'beta', name: 'Beta', status: 'inactive' };
  let repository: TeamDirectoryRepository;
  let filterStatus: jest.Mock;

  beforeEach(async () => {
    const from = (table: string) => {
      if (table === 'sprint_member_metrics') {
        return { select: async () => ({ data: [{ sprint_id: 's' }] }) };
      }
      if (table === 'sprints') {
        return {
          select: () => ({
            in: async () => ({ data: [{ team_id: inactive.id }] }),
          }),
        };
      }
      let rows = [active, inactive];
      const query = {
        select: () => query,
        is: () => query,
        eq: (filterStatus = jest.fn((_column: string, value: string) => {
          rows = rows.filter((team) => team.status === value);
          return query;
        })),
        in: (_column: string, ids: string[]) => {
          rows = rows.filter((team) => ids.includes(team.id));
          return query;
        },
        order: async () => ({ data: rows }),
      };
      return query;
    };
    const module = await Test.createTestingModule({
      providers: [
        TeamDirectoryRepository,
        {
          provide: SupabaseClient,
          useValue: { getV2Client: () => ({ from }) },
        },
      ],
    }).compile();
    repository = module.get(TeamDirectoryRepository);
  });

  it('solo lista equipos activos por defecto', async () => {
    await expect(repository.getTeams()).resolves.toEqual([
      { id: 'alfa', uuid: 'a', name: 'Alfa' },
    ]);
    expect(filterStatus).toHaveBeenCalledWith('status', 'active');
  });

  it('incluye estado e inactivos al pedir equipos con evaluaciones', async () => {
    await expect(repository.getTeams(true)).resolves.toEqual([
      { id: 'beta', uuid: 'b', name: 'Beta', status: 'inactive' },
    ]);
    expect(filterStatus).not.toHaveBeenCalled();
  });

  it('incluye el estado de todos los equipos para Performance y OTO', async () => {
    await expect(repository.getTeams(false, true)).resolves.toEqual([
      { id: 'alfa', uuid: 'a', name: 'Alfa', status: 'active' },
      { id: 'beta', uuid: 'b', name: 'Beta', status: 'inactive' },
    ]);
    expect(filterStatus).not.toHaveBeenCalled();
  });
});
