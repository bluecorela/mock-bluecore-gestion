import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../mcp-server.factory';
import { createTeamTools, teamSchemas } from './team-tools';
import { InternalApi } from '../internal-api';
import { PreviewCache } from '../preview-cache';
import { createReadTools } from './read-tools';

const id = 'f117bedc-3c55-4fba-8d22-33f1881cd725';
const previewId = (text: string) =>
  /^vista_previa: ([0-9a-f-]+)$/m.exec(text)?.[1];

describe('Herramientas de equipos', () => {
  const api = new InternalApi('http://unused/api', 'token', {
    name: 'internal',
    value: 'secret',
  });
  const post = jest.spyOn(api, 'post');
  const get = jest.spyOn(api, 'get');
  const preview = {
    resumen: 'Resumen',
    ejemplos: ['Cliente → Proyecto'],
    filas: [],
    errores: [],
    avisos: [],
    confirmationToken: 'token-interno',
    expiresAt: '2099-01-01T00:00:00Z',
  };

  beforeEach(() => jest.resetAllMocks());

  it('acepta 15 personas en miembros_fuera y rechaza 16 en MCP', () => {
    const input = (length: number) => ({
      equipo_id: id,
      miembros: [],
      miembros_fuera: Array.from({ length }, (_, index) => ({
        nombre: `Persona ${index}`,
        accion: 'quitar',
      })),
    });
    expect(teamSchemas.editar_equipo.safeParse(input(15)).success).toBe(true);
    expect(teamSchemas.editar_equipo.safeParse(input(16)).success).toBe(false);
  });

  it.each([
    ['crear_equipo', { nombre: 'Nuevo' }, 'team_create'],
    ['editar_equipo', { equipo_id: id, estado: 'active' }, 'team_edit'],
  ] as const)(
    'aísla dos vistas previas de %s para el mismo Admin y los mismos datos',
    async (name, input, operation) => {
      const cache = new PreviewCache();
      const conversation = (userId: string) => {
        const tools = createTeamTools(api, cache, userId);
        return (confirmar: boolean, vista_previa?: string, nombre?: string) =>
          name === 'crear_equipo'
            ? tools.crear_equipo({
                nombre: nombre ?? 'Nuevo',
                confirmar,
                vista_previa,
              })
            : tools.editar_equipo({
                equipo_id: id,
                estado: 'active',
                nombre,
                confirmar,
                vista_previa,
              });
      };
      const first = conversation('admin');
      const second = conversation('admin');
      post
        .mockResolvedValueOnce(preview)
        .mockResolvedValueOnce({ ...preview, confirmationToken: 'otro-token' })
        .mockResolvedValue({ equipo_id: id, filas: [] });
      const text = (await first(false)).content[0].text;
      const firstId = previewId(text);
      const secondId = previewId((await second(false)).content[0].text);
      expect(firstId).toEqual(expect.any(String));
      expect(secondId).toEqual(expect.any(String));
      expect(secondId).not.toBe(firstId);
      expect(text).toContain('Cliente → Proyecto');
      expect(text).not.toContain('token-interno');
      expect(text).toContain('¿Confirmas');
      for (const call of [1, 2]) {
        expect(post).toHaveBeenNthCalledWith(call, '/v2/admin/teams/preview', {
          operation,
          input,
        });
      }
      expect((await second(true)).isError).toBe(true);
      expect((await conversation('otro')(true, firstId)).isError).toBe(true);
      expect((await first(true, firstId, 'Distinto')).isError).toBe(true);
      const tools = createTeamTools(api, cache, 'admin');
      expect(
        (name === 'crear_equipo'
          ? await tools.editar_equipo({
              equipo_id: id,
              confirmar: true,
              vista_previa: firstId,
            })
          : await tools.crear_equipo({
              nombre: 'Nuevo',
              confirmar: true,
              vista_previa: firstId,
            })
        ).isError,
      ).toBe(true);
      expect(post).toHaveBeenCalledTimes(2);
      expect((await second(true, secondId)).isError).toBeUndefined();
      expect(post).toHaveBeenNthCalledWith(3, '/v2/admin/teams/apply', {
        operation,
        input,
        confirmationToken: 'otro-token',
      });
      expect((await second(true, secondId)).isError).toBe(true);
      expect((await first(true, firstId)).isError).toBeUndefined();
      expect(post).toHaveBeenNthCalledWith(4, '/v2/admin/teams/apply', {
        operation,
        input,
        confirmationToken: 'token-interno',
      });
      expect((await first(true, firstId)).isError).toBe(true);
      expect(post).toHaveBeenCalledTimes(4);
    },
  );

  it('acepta la vista previa y la confirmación por el transporte del SDK', async () => {
    const server = createServer(
      api,
      { role: 'Admin', supabaseUserId: 'admin' },
      new PreviewCache(),
      [],
    );
    const client = new Client({ name: 'prueba', version: '1' });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      post
        .mockResolvedValueOnce(preview)
        .mockResolvedValueOnce({ equipo_id: id, filas: [] });
      const base = { name: 'crear_equipo', arguments: { nombre: 'Nuevo' } };
      const result = await client.callTool(base);
      expect(result.isError).not.toBe(true);
      const missing = await client.callTool({
        ...base,
        arguments: { ...base.arguments, confirmar: true },
      });
      expect(missing.isError).toBe(true);
      const content = result.content as { text: string }[];
      const vista_previa = previewId(content[0].text);
      const applied = await client.callTool({
        ...base,
        arguments: { ...base.arguments, confirmar: true, vista_previa },
      });
      expect(applied.isError).not.toBe(true);
      expect(post).toHaveBeenLastCalledWith('/v2/admin/teams/apply', {
        operation: 'team_create',
        input: { nombre: 'Nuevo' },
        confirmationToken: 'token-interno',
      });
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('muestra la tabla y las preguntas sin emitir un identificador para la vista previa bloqueada', async () => {
    const tools = createTeamTools(api, new PreviewCache(), 'admin');
    const input = { equipo_id: id, miembros: [{ nombre: 'Ana' }] };
    post.mockResolvedValueOnce({
      ...preview,
      confirmationToken: null,
      expiresAt: null,
      filas: [
        {
          persona: 'Ana',
          cambios: [],
          avisos: ['Ya forma parte del equipo', 'Es el Scrum Master.'],
          errores: ['Falta un dato'],
          preguntas: ['¿Cuál es el correo?'],
        },
      ],
    });
    const result = await tools.editar_equipo({ ...input, confirmar: false });
    expect(result.content[0].text).toContain(
      '| Ana |  | Ya forma parte del equipo. Es el Scrum Master. ¿Cuál es el correo? Falta un dato |',
    );
    expect(previewId(result.content[0].text)).toBeUndefined();
    expect(
      (await tools.editar_equipo({ ...input, confirmar: true })).isError,
    ).toBe(true);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('solo agrega equipos inactivos para Admin y muestra los dos estados', async () => {
    get.mockImplementation(async (path) => {
      if (path.endsWith('/organization')) return { assignments: [] };
      if (path.includes('status=inactive'))
        return [{ id: 'i', name: 'Viejo', status: 'inactive' }];
      return [{ id: 'a', name: 'Nuevo' }];
    });
    const args = { incluir_inactivos: true };
    const regular = await createReadTools(api).listar_equipos(args);
    expect(get).not.toHaveBeenCalledWith('/v2/admin/teams?status=inactive');
    expect(JSON.parse(regular.content[0].text)).toEqual([
      { id: 'a', nombre: 'Nuevo', estado: 'activo', proyectos: [] },
    ]);
    const admin = await createReadTools(api, true).listar_equipos(args);
    expect(JSON.parse(admin.content[0].text)).toEqual([
      { id: 'a', nombre: 'Nuevo', estado: 'activo', proyectos: [] },
      { id: 'i', nombre: 'Viejo', estado: 'inactivo', proyectos: [] },
    ]);
  });
});
