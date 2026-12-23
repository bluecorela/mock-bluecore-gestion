import type { AuthenticatedUser } from '../auth/interfaces/auth-user.interface';
import { OtoService } from './oto.service';
import { SupabaseDataService } from '../supabase/supabase-data.service';

const admin = { role: 'Admin' } as AuthenticatedUser;

describe('OtoService configuration', () => {
  it('maps the normalized v2 sections to the existing endpoint contract', async () => {
    const dataService = {
      getOtoConfig: jest.fn().mockResolvedValue({
        sections: [
          {
            id: 'softSkills',
            name: 'Soft skills',
            type: 'rating_with_options',
            questions: [
              {
                key: 'teamwork',
                label: 'Teamwork',
                options: [{ value: 3, description: 'High' }],
              },
            ],
          },
        ],
      }),
    };
    const service = new OtoService(
      dataService as unknown as SupabaseDataService,
    );

    await expect(service.getConfig()).resolves.toEqual({
      sections: [
        {
          id: 'softSkills',
          name: 'Soft skills',
          type: 'rating_with_options',
          questions: [
            {
              key: 'teamwork',
              label: 'Teamwork',
              options: [{ value: 3, description: 'High' }],
            },
          ],
        },
      ],
    });
  });

  it('conserva el título de las secciones guardadas con las claves en español', async () => {
    const service = new OtoService({
      getOtoConfig: jest.fn().mockResolvedValue({
        secciones: [
          {
            id: 'softSkills',
            nombre: 'Habilidades Blandas',
            tipo: 'calificacion_con_opciones',
            preguntas: [],
          },
        ],
      }),
    } as unknown as SupabaseDataService);

    await expect(service.getConfig()).resolves.toMatchObject({
      sections: [{ name: 'Habilidades Blandas' }],
    });
  });

  it('returns the complete One to One team context', async () => {
    const uuid = '5fbda117-3e7e-4265-ab85-37c2a664e684';
    const dataService = {
      getTeam: jest.fn().mockResolvedValue({ id: 'gb-web', name: 'GB Web' }),
      getEvaluationMembers: jest
        .fn()
        .mockResolvedValue([{ id: 'employee-1', evaluable: true }]),
      getSprintsByTeam: jest
        .fn()
        .mockResolvedValue([{ id: uuid, code: 'sprint-1', sprint_number: 7 }]),
      getOtoConfig: jest.fn().mockResolvedValue({ sections: [] }),
      getOtoHistory: jest.fn().mockResolvedValue([{ id: 'session-1' }]),
    };
    const service = new OtoService(
      dataService as unknown as SupabaseDataService,
    );

    await expect(service.getContext('gb-web', admin)).resolves.toMatchObject({
      team: { id: 'gb-web' },
      members: [{ id: 'employee-1', evaluable: true }],
      sprints: [
        {
          id: 'sprint-1',
          name: 'sprint-1',
          uuid,
          sprintNumber: 7,
          sprintClosed: null,
        },
      ],
      history: [{ id: 'session-1' }],
    });
  });
});
