import { InternalServerErrorException } from '@nestjs/common';
import { createClient } from '@supabase/supabase-js';
import type { SupabaseClient } from '../../supabase/supabase.client';
import type { ClientProjectsOverviewDto } from '../dto/projects-overview.dto';
import { OrganizationRepository } from './organization.repository';

describe('OrganizationRepository: catálogo de proyectos', () => {
  const fetch = jest.fn<
    ReturnType<typeof globalThis.fetch>,
    Parameters<typeof globalThis.fetch>
  >();
  const database = createClient('https://supabase.example', 'key', {
    global: { fetch },
    auth: { persistSession: false, autoRefreshToken: false },
  }).schema('bluecore_v2');
  const repository = new OrganizationRepository({
    getV2Client: () => database,
  } as SupabaseClient);

  beforeEach(() => fetch.mockReset());

  it('lee el array completo en una sola llamada a la RPC de bluecore_v2', async () => {
    const overview: ClientProjectsOverviewDto[] = [
      {
        clientId: 'cliente',
        clientName: 'Cliente',
        clientCode: 'cliente',
        clientStatus: 'active',
        projects: [],
      },
    ];
    fetch.mockResolvedValueOnce(Response.json(overview));

    await expect(repository.findProjectsOverview()).resolves.toEqual(overview);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, request] = fetch.mock.calls[0];
    expect(new URL(String(url)).pathname).toBe(
      '/rest/v1/rpc/get_projects_overview',
    );
    expect(request?.method).toBe('POST');
    expect(new Headers(request?.headers).get('Content-Profile')).toBe(
      'bluecore_v2',
    );
  });

  it('propaga el error de lectura como un 500', async () => {
    fetch.mockResolvedValueOnce(
      Response.json({ message: 'RPC no disponible' }, { status: 404 }),
    );

    await expect(repository.findProjectsOverview()).rejects.toThrow(
      new InternalServerErrorException(
        'Could not read projects overview from the v2 database: RPC no disponible',
      ),
    );
  });
});
