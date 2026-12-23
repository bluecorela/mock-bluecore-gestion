import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { normalizeName } from '../../organization/person-resolver';
import type {
  TeamApplyResultDto,
  TeamOperation,
  TeamPlanInputDto,
  TeamPreviewResultDto,
} from '../../team-admin/team-plan.dto';
import { assignableRoles } from '../../user-admin/user-admin.types';
import type { InternalApi } from '../internal-api';
import { PreviewCache, previewKey } from '../preview-cache';

const nombre = z.string().trim().min(1).max(150);
const reference = {
  correo: z.string().trim().pipe(z.email().max(254)).optional(),
  nombre: nombre.optional(),
};
const member = z.object({
  ...reference,
  rol: z.enum(assignableRoles).optional(),
  cambiar_rol: z
    .boolean()
    .optional()
    .describe(
      'Respuesta del Admin. true cambia el rol y false conserva el actual.',
    ),
  pasa_definitivo: z
    .boolean()
    .optional()
    .describe(
      'Respuesta del Admin para alguien del Pool. true es traslado definitivo y false remite a planificar_cobertura.',
    ),
  equipo_origen_id: z.guid().optional(),
  designar_como_lider: z.boolean().optional(),
  reemplazar: z
    .boolean()
    .optional()
    .describe(
      'Respuesta del Admin. true reemplaza al líder vigente y false lo conserva.',
    ),
});
const project = z.union([
  z.strictObject({ proyecto_id: z.guid() }),
  z.strictObject({ nombre, cliente_id: z.guid() }),
  z.strictObject({ nombre, cliente_nombre: nombre }),
]);
const vistaPrevia = z
  .uuid()
  .optional()
  .describe(
    'Identificador devuelto en la vista previa. Obligatorio si confirmar=true.',
  );

export const teamSchemas = {
  crear_equipo: z.object({
    nombre,
    proyecto: project.optional(),
    miembros: z.array(member).max(15).optional(),
    confirmar: z.boolean().default(false),
    vista_previa: vistaPrevia,
  }),
  editar_equipo: z.object({
    equipo_id: z.guid(),
    nombre: nombre.optional(),
    miembros: z.array(member).max(15).optional(),
    miembros_fuera: z
      .array(z.object({ ...reference, accion: z.enum(['quitar', 'mantener']) }))
      .max(15)
      .optional(),
    estado: z.enum(['active', 'inactive']).optional(),
    confirmar: z.boolean().default(false),
    vista_previa: vistaPrevia,
  }),
};

const confirmation =
  'Primero llama con confirmar=false y muestra la vista previa al Admin. Pregúntale por cada decisión pendiente y espera su respuesta. Nunca deduzcas cambiar_rol, pasa_definitivo, reemplazar ni miembros_fuera. Repite la vista previa con sus respuestas. Cuando el Admin apruebe la vista previa final, llama con confirmar=true, los mismos datos y el identificador devuelto en vista_previa.';
const members =
  ' Identifica a cada persona por correo o nombre. Para un alta pide nombre, correo y rol. Máximo 15 miembros y 10 altas.';
export const teamDescriptions = {
  crear_equipo: `${confirmation} Crea un equipo con su proyecto. Pregunta al Admin qué nombre quiere para el proyecto o si prefiere uno existente. Muestra los ejemplos reales de la vista previa y ofrece usar el nombre del equipo para el proyecto y el cliente.${members}`,
  editar_equipo: `${confirmation} Edita el nombre, integrantes o estado del equipo. Envía estado solo. Sin miembros se conserva la lista actual. Si envías miembros, pregunta si se quita o mantiene a cada integrante que indique la vista previa. Para encontrar equipos inactivos, usa listar_equipos con incluir_inactivos=true.${members}`,
};

function cell(text: string) {
  return text.replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ');
}

function joinMessages(messages: string[]) {
  return messages
    .map((message) => message.trim())
    .filter(Boolean)
    .reduce((text, message) => {
      if (!text) return message;
      return text + (/[.!?;:…]$/.test(text) ? ' ' : '. ') + message;
    }, '');
}

function renderPreview(preview: TeamPreviewResultDto, previewId?: string) {
  return [
    preview.resumen,
    ...preview.avisos,
    ...preview.errores,
    ...(preview.ejemplos.length
      ? [
          'Ejemplos reales de proyectos',
          ...preview.ejemplos.map((example) => `- ${example}`),
        ]
      : []),
    ...(preview.filas.length
      ? [
          [
            '| Persona | Cambios | Avisos y decisiones |',
            '| --- | --- | --- |',
            ...preview.filas.map(
              (row) =>
                `| ${cell(row.correo ? `${row.persona} (${row.correo})` : row.persona)} | ${cell(row.cambios.join('. '))} | ${cell(joinMessages([...row.avisos, ...row.preguntas, ...row.errores]))} |`,
            ),
          ].join('\n'),
        ]
      : []),
    previewId ? `vista_previa: ${previewId}` : '',
    previewId
      ? '¿Confirmas los cambios de esta vista previa?'
      : 'Resuelve las preguntas o errores y genera otra vista previa.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function createTeamTools(
  api: InternalApi,
  cache: PreviewCache,
  userId: string,
) {
  const path = '/v2/admin/teams';
  const run = async (
    operation: TeamOperation,
    input: TeamPlanInputDto,
    confirmar: boolean,
    previewId?: string,
  ) => {
    const target =
      operation === 'team_create'
        ? normalizeName(input.nombre!)
        : input.equipo_id!.toLowerCase();
    const key = (id: string) =>
      previewKey(userId, operation, target, { input, id });
    const respond = (text: string, isError = false) => ({
      ...(isError ? { isError } : {}),
      content: [{ type: 'text' as const, text }],
    });
    try {
      if (!confirmar) {
        const preview = await api.post<TeamPreviewResultDto>(
          path + '/preview',
          { operation, input },
        );
        if (preview.confirmationToken && preview.expiresAt) {
          const id = randomUUID();
          cache.remember(key(id), preview.confirmationToken, preview.expiresAt);
          return respond(renderPreview(preview, id));
        }
        return respond(renderPreview(preview));
      }
      if (!previewId)
        return respond('Indica vista_previa para confirmar los cambios', true);
      const confirmationToken = cache.take(key(previewId));
      if (!confirmationToken)
        return respond(
          'Genera y confirma una vista previa con los mismos datos',
          true,
        );
      const result = await api.post<TeamApplyResultDto>(path + '/apply', {
        operation,
        input,
        confirmationToken,
      });
      return respond(JSON.stringify(result, null, 2));
    } catch (error) {
      return respond(
        error instanceof Error
          ? error.message
          : 'No se pudo gestionar el equipo',
        true,
      );
    }
  };
  return {
    crear_equipo: ({
      confirmar,
      vista_previa,
      ...input
    }: z.output<typeof teamSchemas.crear_equipo>) =>
      run('team_create', input, confirmar, vista_previa),
    editar_equipo: ({
      confirmar,
      vista_previa,
      ...input
    }: z.output<typeof teamSchemas.editar_equipo>) =>
      run('team_edit', input, confirmar, vista_previa),
  };
}
