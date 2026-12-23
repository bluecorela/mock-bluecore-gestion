import { GUIA_IMPORTAR_HISTORIAS } from './guides/importar-historias';
import { OrganizationService } from '../organization/services/organization.service';
import type { LedTeam } from '../organization/interfaces/organization.interface';
import {
  Controller,
  Get,
  Logger,
  RequestMethod,
  UnauthorizedException,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { PortalAccessGuard } from '../auth/portal-access.guard';
import { AuthService } from '../auth/auth.service';
import { SupabaseClient } from '../supabase/supabase.client';
import * as factory from './mcp-server.factory';
import * as writeTools from './tools/write-tools';
import { EventEmitter } from 'node:events';
import type { Server } from 'node:http';
import type { Response } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import request from 'supertest';
import { McpController } from './mcp.controller';
import { McpAuthGuard } from './mcp-auth.guard';
import { McpThrottlerGuard } from './mcp-throttler.guard';
import { InternalCallService } from '../auth/internal-call.service';
import { InternalApi } from './internal-api';
import { PreviewCache } from './preview-cache';
import { createServer } from './mcp-server.factory';

const team: LedTeam = {
  id: '11111111-1111-4111-8111-111111111111',
  code: 'local-beta',
  name: 'Beta',
  role: 'ARCHITECT',
};
const findLedTeams = jest.fn().mockResolvedValue([team]);
const organization = { findLedTeams } as unknown as OrganizationService;

describe('MCP', () => {
  it.each([
    ['Scrum Master', 7],
    ['Arquitecto', 9],
    ['Admin', 16],
    ['Ingeniero de Software', 9],
  ])('tools/list de %s', async (role, count) => {
    const server = createServer(
      new InternalApi('http://unused', 'token', {
        name: 'internal',
        value: 'secret',
      }),
      { role, supabaseUserId: 'user' },
      new PreviewCache(),
      [
        {
          ...team,
          role: role === 'Scrum Master' ? 'SCRUM_MASTER' : 'ARCHITECT',
        },
      ],
    );
    const client = new Client({ name: 'test', version: '1' });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(count);
      expect(client.getInstructions()).toContain(
        'llama antes a guia_importar_historias',
      );
      expect(client.getInstructions()?.length).toBeLessThanOrEqual(1024);
      expect(
        tools.find(({ name }) => name === 'guia_importar_historias')
          ?.annotations,
      ).toEqual({ readOnlyHint: true });
      const guide = await client.callTool({ name: 'guia_importar_historias' });
      expect(guide.content).toEqual([
        { type: 'text', text: GUIA_IMPORTAR_HISTORIAS },
      ]);
      expect(
        Boolean(
          tools.find(({ name }) => name === 'listar_equipos')?.inputSchema
            .properties?.incluir_inactivos,
        ),
      ).toBe(role === 'Admin');

      for (const name of [
        'crear_equipo',
        'editar_equipo',
        'crear_usuarios',
        'cambiar_rol',
        'mover_de_equipo',
        'designar_lider',
        'listar_usuarios',
      ]) {
        expect(tools.some((tool) => tool.name === name)).toBe(role === 'Admin');
      }
      for (const name of [
        'cargar_historias',
        'actualizar_historia',
        ...(role !== 'Scrum Master' ? ['crear_sprint'] : []),
      ]) {
        expect(
          tools
            .find((tool) => tool.name === name)
            ?.description?.startsWith(writeTools.CONFIRMATION_INSTRUCTIONS),
        ).toBe(true);
      }
      expect(tools.some((tool) => tool.name === 'crear_sprint')).toBe(
        role !== 'Scrum Master',
      );
      expect(
        tools.find(({ name }) => name === 'listar_coberturas')?.annotations,
      ).toMatchObject({ readOnlyHint: true });
      const planCoverage = tools.find(
        ({ name }) => name === 'planificar_cobertura',
      );
      if (role === 'Scrum Master') expect(planCoverage).toBeUndefined();
      else
        expect(planCoverage?.annotations).toMatchObject({
          readOnlyHint: false,
        });
    } finally {
      await client.close();
      await server.close();
    }
  });
  it('tools/call conserva el 403 y el mensaje de la API', async () => {
    const fetchFn = jest
      .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockResolvedValue(
        new globalThis.Response(
          JSON.stringify({ message: 'No tienes acceso a este equipo' }),
          { status: 403 },
        ),
      );
    const api = new InternalApi(
      'http://127.0.0.1:3001/api',
      'token',
      { name: 'x-bluecore-mcp-internal', value: 'secret' },
      fetchFn,
    );
    const server = createServer(
      api,
      { role: 'Scrum Master', supabaseUserId: 'a' },
      new PreviewCache(),
      [team],
    );
    const client = new Client({ name: 'test', version: '1' });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await server.connect(st);
    await client.connect(ct);
    try {
      const result = await client.callTool({
        name: 'listar_sprints',
        arguments: { equipo_id: '11111111-1111-4111-8111-111111111111' },
      });
      expect(result).toMatchObject({
        isError: true,
        content: [
          {
            type: 'text',
            text: expect.stringContaining('No tienes acceso a este equipo'),
          },
        ],
      });
      expect(fetchFn).toHaveBeenCalledWith(
        expect.stringContaining('http://127.0.0.1:3001/api/'),
        expect.objectContaining({
          headers: {
            Authorization: 'Bearer token',
            'x-bluecore-mcp-internal': 'secret',
          },
        }),
      );
    } finally {
      await client.close();
      await server.close();
    }
  });
  it('crea transporte por petición, pasa el body y cierra al terminar la respuesta', async () => {
    const handle = jest
      .spyOn(StreamableHTTPServerTransport.prototype, 'handleRequest')
      .mockResolvedValue();
    const transportClose = jest.spyOn(
      StreamableHTTPServerTransport.prototype,
      'close',
    );
    const serverClose = jest.spyOn(McpServer.prototype, 'close');
    const internal = new InternalCallService();
    const controller = new McpController(
      new ConfigService({ PORT: 3001 }),
      internal,
      new PreviewCache(),
      organization,
    );
    const req = {
      headers: { authorization: 'Bearer token' },
      user: { role: 'Arquitecto', supabaseUserId: 'a', employeeId: 'empleado' },
      body: { jsonrpc: '2.0', method: 'tools/list', id: 1 },
    } as AuthenticatedRequest;
    try {
      findLedTeams
        .mockClear()
        .mockResolvedValueOnce([team])
        .mockResolvedValueOnce([]);
      const factorySpy = jest.spyOn(factory, 'createServer');
      const responses = [new EventEmitter(), new EventEmitter()];
      for (const res of responses) {
        await controller.handle(req, res as Response);
        expect(handle).toHaveBeenLastCalledWith(req, res, req.body);
        res.emit('close');
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      expect(findLedTeams.mock.calls).toEqual([['empleado'], ['empleado']]);
      expect(factorySpy.mock.calls.map((call) => call[3])).toEqual([
        [team],
        [],
      ]);
      expect(handle.mock.instances[0]).not.toBe(handle.mock.instances[1]);
      expect(transportClose).toHaveBeenCalled();
      expect(serverClose).toHaveBeenCalledTimes(2);
    } finally {
      jest.restoreAllMocks();
    }
  });
  it.each(['get', 'delete'] as const)(
    '%s responde 405 sin autenticación',
    async (method) => {
      const module = await Test.createTestingModule({
        controllers: [McpController],
        providers: [
          PreviewCache,
          InternalCallService,
          { provide: OrganizationService, useValue: organization },
          {
            provide: ConfigService,
            useValue: new ConfigService({ PORT: 3001 }),
          },
        ],
      })
        .overrideGuard(McpAuthGuard)
        .useValue({ canActivate: () => true })
        .overrideGuard(McpThrottlerGuard)
        .useValue({ canActivate: () => true })
        .compile();
      const app = module.createNestApplication();
      await app.init();
      try {
        await request(app.getHttpServer() as Server)
          [method]('/mcp')
          .expect(405);
      } finally {
        await app.close();
      }
    },
  );
});

@Controller('auth')
class ProtectedController {
  @Get('me')
  me() {
    return { ok: true };
  }
}

describe('Regresiones de MCP', () => {
  afterEach(() => jest.restoreAllMocks());
  const req = () =>
    ({
      headers: { authorization: 'Bearer token' },
      user: {
        role: 'Arquitecto',
        supabaseUserId: 'usuario-supabase',
        employeeId: 'empleado',
      },
      body: {},
    }) as AuthenticatedRequest;
  const controller = (cache = new PreviewCache()) =>
    new McpController(
      new ConfigService({ PORT: 3001 }),
      new InternalCallService(),
      cache,
      organization,
    );

  it('pasa el ID Supabase a las escrituras y reutiliza la caché entre peticiones', async () => {
    jest
      .spyOn(StreamableHTTPServerTransport.prototype, 'handleRequest')
      .mockResolvedValue();
    const writes = jest.spyOn(writeTools, 'createWriteTools');
    const cache = new PreviewCache();
    const c = controller(cache);
    for (let i = 0; i < 2; i++) {
      const response = new EventEmitter();
      await c.handle(req(), response as Response);
      response.emit('close');
    }
    expect(writes).toHaveBeenCalledTimes(2);
    for (const call of writes.mock.calls) {
      expect(call[1]).toBe(cache);
      expect(call[2]).toBe('usuario-supabase');
    }
  });

  it('rechaza una identidad vacía antes de crear el servidor', async () => {
    const create = jest.spyOn(factory, 'createServer');
    const r = req();
    r.user.supabaseUserId = '';
    await expect(
      controller().handle(r, new EventEmitter() as Response),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(create).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'maneja errores con headersSent=%s y cierra recursos',
    async (headersSent) => {
      const error = new Error('transporte roto');
      jest
        .spyOn(StreamableHTTPServerTransport.prototype, 'handleRequest')
        .mockRejectedValue(error);
      const transportClose = jest.spyOn(
        StreamableHTTPServerTransport.prototype,
        'close',
      );
      const serverClose = jest.spyOn(McpServer.prototype, 'close');
      const log = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const response = Object.assign(new EventEmitter(), {
        headersSent,
        end: jest.fn(),
      });
      const result = controller().handle(
        req(),
        response as unknown as Response,
      );
      if (headersSent) {
        await expect(result).resolves.toBeUndefined();
        expect(log).toHaveBeenCalled();
        expect(response.end).toHaveBeenCalledTimes(1);
      } else {
        await expect(result).rejects.toBe(error);
        expect(response.end).not.toHaveBeenCalled();
      }
      expect(transportClose).toHaveBeenCalled();
      expect(serverClose).toHaveBeenCalled();
    },
  );

  it('HTTP: OAuth llega al guard MCP, se rechaza en /api/auth/me y no existe /api/mcp', async () => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        globalThis.Response.json({ keys: [{ kid: 'local', kty: 'EC' }] }),
      );
    const token = `${Buffer.from(JSON.stringify({ alg: 'ES256', kid: 'local' })).toString('base64url')}.${Buffer.from(JSON.stringify({ client_id: 'ia' })).toString('base64url')}.signature`;
    const validateAuthorizationHeader = jest
      .fn()
      .mockImplementation(
        (_header: string, options?: { allowOAuthClient?: boolean }) => {
          if (!options?.allowOAuthClient)
            throw new UnauthorizedException(
              'Este acceso de IA solo sirve en /mcp',
            );
          return {
            role: 'Arquitecto',
            supabaseUserId: 'usuario',
            oauthClientId: 'ia',
          };
        },
      );
    const guard = jest.spyOn(McpAuthGuard.prototype, 'canActivate');
    jest
      .spyOn(StreamableHTTPServerTransport.prototype, 'handleRequest')
      .mockImplementation(async (_req, res) => {
        res.statusCode = 200;
        res.end();
      });
    const module = await Test.createTestingModule({
      controllers: [McpController, ProtectedController],
      providers: [
        PreviewCache,
        InternalCallService,
        { provide: OrganizationService, useValue: organization },
        McpAuthGuard,
        McpThrottlerGuard,
        {
          provide: ConfigService,
          useValue: new ConfigService({
            PORT: 3001,
            PUBLIC_API_URL: 'http://localhost:3001',
            SUPABASE_URL: 'http://supabase.test',
          }),
        },
        { provide: AuthService, useValue: { validateAuthorizationHeader } },
        {
          provide: SupabaseClient,
          useValue: {
            getClient: () => ({
              auth: {
                getClaims: jest
                  .fn()
                  .mockResolvedValue({ data: { claims: {} }, error: null }),
              },
            }),
          },
        },
        { provide: APP_GUARD, useClass: PortalAccessGuard },
      ],
    }).compile();
    const app = module.createNestApplication();
    app.setGlobalPrefix('api', {
      exclude: [
        { path: 'mcp', method: RequestMethod.ALL },
        {
          path: '.well-known/oauth-protected-resource',
          method: RequestMethod.ALL,
        },
        {
          path: '.well-known/oauth-protected-resource/mcp',
          method: RequestMethod.ALL,
        },
      ],
    });
    await app.init();
    try {
      await request(app.getHttpServer() as Server)
        .post('/mcp')
        .set('Authorization', `Bearer ${token}`)
        .send({})
        .expect(200);
      expect(guard).toHaveBeenCalledTimes(1);
      expect(validateAuthorizationHeader).toHaveBeenCalledWith(
        `Bearer ${token}`,
        { allowOAuthClient: true },
      );
      await request(app.getHttpServer() as Server)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${token}`)
        .expect(401)
        .expect((res) => {
          expect(res.body.message).toBe('Este acceso de IA solo sirve en /mcp');
        });
      const res = await request(app.getHttpServer() as Server)
        .post('/api/mcp')
        .set('Authorization', `Bearer ${token}`)
        .send({});
      expect([404, 401]).toContain(res.status);
      expect(guard).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });
});

describe('Ámbito de equipos en el SDK MCP', () => {
  const me = { role: 'Arquitecto', supabaseUserId: 'usuario' };
  const foreignId = '22222222-2222-4222-8222-222222222222';
  const sprintId = '33333333-3333-4333-8333-333333333333';
  const noTools =
    'El MCP está disponible solo para líderes (Admin, Arquitecto o Scrum Master designados)';
  const sprintInput = {
    proyecto_id: sprintId,
    fecha_inicio: '2026-12-01',
    fecha_fin: '2026-12-15',
  };
  const loadInput = {
    plataforma: 'ninguna',
    equipo_id: team.id,
    sprint_id: sprintId,
    historias: [{ nombre: 'Una HU', puntos: 1 }],
  };

  async function withClient(
    api: InternalApi,
    cache: PreviewCache,
    ledTeams: readonly LedTeam[],
    use: (client: Client) => Promise<void>,
  ) {
    const server = createServer(api, me, cache, ledTeams);
    const client = new Client({ name: 'prueba', version: '1' });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await server.connect(st);
    await client.connect(ct);
    try {
      await use(client);
    } finally {
      await client.close();
      await server.close();
    }
  }

  function setup() {
    const api = new InternalApi('http://unused', 'token', {
      name: 'x',
      value: 's',
    });
    const get = jest.spyOn(api, 'get').mockResolvedValue({ assignments: [] });
    const post = jest.spyOn(api, 'post').mockResolvedValue({
      errors: [],
      confirmationToken: 'firmado',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    return { api, get, post, cache: new PreviewCache() };
  }

  it('valida la plataforma y rechaza origen por HU en el transporte MCP', async () => {
    const { api, post, cache } = setup();
    await withClient(api, cache, [team], async (client) => {
      const { plataforma, ...load } = loadInput;
      for (const [name, args] of [
        ['cargar_historias', load],
        [
          'crear_sprint',
          { ...sprintInput, equipo_id: team.id, historias: load.historias },
        ],
      ] as const) {
        const missing = await client.callTool({ name, arguments: args });
        expect(missing).toMatchObject({
          isError: true,
          content: [
            {
              text: expect.stringContaining(
                'Pregunta al usuario la plataforma',
              ),
            },
          ],
        });
        const legacy = await client.callTool({
          name,
          arguments: {
            ...args,
            plataforma,
            historias: [{ ...load.historias[0], origen: 'jira' }],
          },
        });
        expect(legacy).toMatchObject({
          isError: true,
          content: [{ text: expect.stringContaining('origen') }],
        });
      }
    });
    expect(post).not.toHaveBeenCalled();
  });

  it('rechaza todos los equipo_id ajenos sin llamar a la API y lista solo Beta', async () => {
    const { api, get, post, cache } = setup();
    await withClient(api, cache, [team], async (client) => {
      for (const [name, args] of [
        ['listar_sprints', {}],
        ['listar_historias', { sprint_id: sprintId }],
        ['cargar_historias', { ...loadInput, sprint_id: 1 }],
        ['crear_sprint', sprintInput],
      ] as const) {
        const result = await client.callTool({
          name,
          arguments: { ...args, equipo_id: foreignId },
        });
        expect(result).toMatchObject({
          isError: true,
          content: [{ type: 'text', text: expect.stringMatching(/equipo/) }],
        });
      }
      expect(get).not.toHaveBeenCalled();
      expect(post).not.toHaveBeenCalled();
      const result = await client.callTool({ name: 'listar_equipos' });
      expect(result).toMatchObject({
        content: [{ type: 'text', text: expect.stringContaining('Beta') }],
      });
      expect(get).toHaveBeenCalledTimes(1);
      expect(get).toHaveBeenCalledWith(`/v2/teams/${team.id}/organization`);
    });
  });

  it('solo permite crear sprints donde la designación es de Arquitecto', async () => {
    const { api, post, cache } = setup();
    await withClient(
      api,
      cache,
      [team, { ...team, id: foreignId, role: 'SCRUM_MASTER' }],
      async (client) => {
        await expect(
          client.callTool({
            name: 'crear_sprint',
            arguments: { ...sprintInput, equipo_id: foreignId },
          }),
        ).resolves.toMatchObject({ isError: true });
        expect(post).not.toHaveBeenCalled();
      },
    );
  });

  it('informa el motivo y bloquea la confirmación anterior tras el reemplazo', async () => {
    const { api, cache, post } = setup();
    await withClient(api, cache, [team], async (client) => {
      const preview = await client.callTool({
        name: 'cargar_historias',
        arguments: loadInput,
      });
      expect(preview.isError).not.toBe(true);
      expect(post).toHaveBeenCalledTimes(1);
    });
    post.mockClear();
    await withClient(api, cache, [], async (client) => {
      expect(client.getInstructions()).toBe(noTools);
      await expect(client.listTools()).resolves.toEqual({ tools: [] });
      for (const name of [
        'cargar_historias',
        'guia_importar_historias',
        'herramienta_inexistente',
      ]) {
        await expect(
          client.callTool({
            name,
            arguments: { ...loadInput, confirmar: true },
          }),
        ).resolves.toMatchObject({
          isError: true,
          content: [{ type: 'text', text: noTools }],
        });
      }
    });
    expect(post).not.toHaveBeenCalled();
  });
});
