import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import type { LedTeam } from '../organization/interfaces/organization.interface';
import { z } from 'zod';
import type { InternalApi } from './internal-api';
import { PreviewCache } from './preview-cache';
import {
  createWriteTools,
  writeSchemas,
  writeDescriptions,
} from './tools/write-tools';
import { sprintReference } from './tools/sprint-reference';
import { createReadTools } from './tools/read-tools';
import {
  coverageDescriptions,
  coverageSchemas,
  createCoverageTools,
} from './tools/coverage-tools';
import {
  createUserTools,
  userSchemas,
  userDescriptions,
} from './tools/user-tools';

import {
  createTeamTools,
  teamDescriptions,
  teamSchemas,
} from './tools/team-tools';

import {
  GUIA_IMPORTAR_HISTORIAS,
  STORY_IMPORT_INSTRUCTIONS,
} from './guides/importar-historias';

export const MCP_LEADERS_ONLY =
  'El MCP está disponible solo para líderes (Admin, Arquitecto o Scrum Master designados)';

export function createServer(
  api: InternalApi,
  me: { role: string | null; supabaseUserId: string },
  cache: PreviewCache,
  ledTeams: readonly LedTeam[],
): McpServer {
  const admin = me.role === 'Admin';
  const blocked = !admin && ledTeams.length === 0;
  const server = new McpServer(
    {
      name: 'bluecore-gestion-mcp',
      version: '0.1.0',
    },
    blocked
      ? {
          capabilities: { tools: {} },
          instructions: MCP_LEADERS_ONLY,
        }
      : { instructions: STORY_IMPORT_INSTRUCTIONS },
  );
  if (blocked) {
    server.server.setRequestHandler(ListToolsRequestSchema, () => ({
      tools: [],
    }));
    server.server.setRequestHandler(CallToolRequestSchema, () => ({
      isError: true,
      content: [{ type: 'text', text: MCP_LEADERS_ONLY }],
    }));
    return server;
  }

  server.registerTool(
    'guia_importar_historias',
    {
      description:
        'Devuelve la guía para importar HU, incluidos los textos para Rovo y Azure.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    () => ({ content: [{ type: 'text', text: GUIA_IMPORTAR_HISTORIAS }] }),
  );

  const scope = admin ? null : ledTeams;
  const canPlan = admin || ledTeams.some(({ role }) => role === 'ARCHITECT');
  const tools = createReadTools(api, admin, scope);
  const writes = createWriteTools(api, cache, me.supabaseUserId, scope);
  const coverages = createCoverageTools(api, cache, me.supabaseUserId, scope);
  server.registerTool(
    'listar_coberturas',
    {
      description: coverageDescriptions.listar_coberturas,
      inputSchema: coverageSchemas.listar_coberturas.shape,
      annotations: { readOnlyHint: true },
    },
    coverages.listar_coberturas,
  );
  if (canPlan) {
    server.registerTool(
      'planificar_cobertura',
      {
        description: coverageDescriptions.planificar_cobertura,
        inputSchema: coverageSchemas.planificar_cobertura.shape,
        annotations: { readOnlyHint: false, destructiveHint: false },
      },
      coverages.planificar_cobertura,
    );
  }
  server.registerTool(
    'cargar_historias',
    {
      description: writeDescriptions.cargar_historias,
      inputSchema: writeSchemas.cargar_historias.shape,
    },
    writes.cargar_historias,
  );
  server.registerTool(
    'actualizar_historia',
    {
      description: writeDescriptions.actualizar_historia,
      inputSchema: writeSchemas.actualizar_historia.shape,
    },
    writes.actualizar_historia,
  );
  if (canPlan) {
    server.registerTool(
      'crear_sprint',
      {
        description: writeDescriptions.crear_sprint,
        inputSchema: writeSchemas.crear_sprint.shape,
      },
      writes.crear_sprint,
    );
  }
  server.registerTool(
    'listar_equipos',
    {
      description: admin
        ? 'Lista tus equipos, su estado y los proyectos con asignación activa. Usa incluir_inactivos para agregar equipos inactivos.'
        : 'Lista los equipos que lideras, su estado y los proyectos con asignación activa.',
      inputSchema: admin ? { incluir_inactivos: z.boolean().optional() } : {},
    },
    tools.listar_equipos,
  );
  server.registerTool(
    'listar_sprints',
    {
      description: 'Lista los sprints de un equipo.',
      inputSchema: { equipo_id: z.guid() },
    },
    tools.listar_sprints,
  );
  server.registerTool(
    'listar_historias',
    {
      description:
        'Lista las historias con origen, referencia y correos de responsables por UUID, Sprint-N o N.',
      inputSchema: { equipo_id: z.guid(), sprint_id: sprintReference },
    },
    tools.listar_historias,
  );
  if (admin) {
    const teams = createTeamTools(api, cache, me.supabaseUserId);
    server.registerTool(
      'crear_equipo',
      {
        description: teamDescriptions.crear_equipo,
        inputSchema: teamSchemas.crear_equipo.shape,
      },
      teams.crear_equipo,
    );
    server.registerTool(
      'editar_equipo',
      {
        description: teamDescriptions.editar_equipo,
        inputSchema: teamSchemas.editar_equipo.shape,
      },
      teams.editar_equipo,
    );
    const users = createUserTools(api, cache, me.supabaseUserId);
    server.registerTool(
      'crear_usuarios',
      {
        description: userDescriptions.crear_usuarios,
        inputSchema: userSchemas.crear_usuarios.shape,
      },
      users.crear_usuarios,
    );
    server.registerTool(
      'cambiar_rol',
      {
        description: userDescriptions.cambiar_rol,
        inputSchema: userSchemas.cambiar_rol.shape,
      },
      users.cambiar_rol,
    );
    server.registerTool(
      'mover_de_equipo',
      {
        description: userDescriptions.mover_de_equipo,
        inputSchema: userSchemas.mover_de_equipo.shape,
      },
      users.mover_de_equipo,
    );
    server.registerTool(
      'designar_lider',
      {
        description: userDescriptions.designar_lider,
        inputSchema: userSchemas.designar_lider.shape,
      },
      users.designar_lider,
    );
    server.registerTool(
      'listar_usuarios',
      {
        description: userDescriptions.listar_usuarios,
        inputSchema: userSchemas.listar_usuarios.shape,
      },
      users.listar_usuarios,
    );
  }
  return server;
}
