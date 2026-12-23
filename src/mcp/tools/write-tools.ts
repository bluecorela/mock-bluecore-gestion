import type { LedTeam } from '../../organization/interfaces/organization.interface';
import { assertMcpTeamAccess } from '../team-access';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { MAX_SPRINT_DISPLAY_NUMBER } from '../../sprints/sprint-number';
import { ApiError, type InternalApi } from '../internal-api';
import type {
  PlannedRow,
  StoryLoadPreview,
} from '../../sprints/load/story-load.planner';
import { ESTADOS_INVERSOS } from '../labels';
import { prepareStoryImport } from './story-import';
import { STORY_IMPORT_INSTRUCTIONS } from '../guides/importar-historias';
import { resolveSprintId, sprintReference } from './sprint-reference';
import { canonicalJson } from '../canonical-json';
import { PreviewCache, previewKey } from '../preview-cache';

export const CONFIRMATION_INSTRUCTIONS =
  'Primero llama con confirmar=false y muestra al usuario la vista previa completa. Espera a que responda "sí". Solo entonces llama de nuevo con confirmar=true y exactamente los mismos datos. El usuario siempre indica el sprint destino: si no lo indicó, pregúntale; nunca asumas el sprint actual.';
const fields = {
  nombre: z.string(),
  descripcion: z
    .string()
    .max(50000, 'La descripción no puede superar los 50000 caracteres')
    .optional(),
  puntos: z.number().min(0),
  dias_estimados: z.number().min(0).optional(),
  responsable: z.email().optional(),
  referencia: z.string().optional(),
  responsable_nombre: z.string().max(180).optional(),
  sin_responsable: z.literal(true).optional(),
  fecha_inicio: z.string().optional(),
  fecha_fin: z.string().optional(),
  estado: z.string().optional(),
};
const batchStories = z
  .array(
    z.strictObject({
      codigo: z.string().optional(),
      ...fields,
      nombre: fields.nombre.optional(),
      puntos: fields.puntos.optional(),
    }),
  )
  .min(1)
  .max(200);
const confirmar = z.boolean().default(false);
const missingPlatform =
  'Pregunta al usuario la plataforma del lote: jira, azure o ninguna';
const plataforma = z.enum(['jira', 'azure', 'ninguna'], {
  error: missingPlatform,
});

export const writeSchemas = {
  cargar_historias: z.object({
    equipo_id: z.guid(),
    sprint_id: sprintReference,
    historias: batchStories,
    plataforma,
    sobrescribir: z.boolean().optional(),
    confirmar,
  }),
  crear_sprint: z
    .object({
      equipo_id: z.guid(),
      proyecto_id: z.guid(),
      numero: z
        .union([
          z.number().int().min(1).max(MAX_SPRINT_DISPLAY_NUMBER),
          z
            .string()
            .trim()
            .regex(/^[0-9]+$/)
            .refine((value) => {
              const number = Number(value);
              return number >= 1 && number <= MAX_SPRINT_DISPLAY_NUMBER;
            }),
        ])
        .optional(),
      fecha_inicio: z.iso.date(),
      fecha_fin: z.iso.date(),
      objetivo: z.string().optional(),
      historias: z.array(z.strictObject(fields)).min(1).max(200).optional(),
      plataforma: plataforma.optional(),
      preview_id: z
        .uuid()
        .optional()
        .describe('Identificador de la vista previa, obligatorio al confirmar'),
      confirmar,
    })
    .refine((data) => !data.historias || data.plataforma !== undefined, {
      path: ['plataforma'],
      message: missingPlatform,
    }),
  actualizar_historia: z.object({
    codigo: z.string().trim().min(1),
    origen: z.enum(['jira', 'azure']).optional(),
    ...fields,
    nombre: fields.nombre.optional(),
    puntos: fields.puntos.optional(),
    confirmar,
  }),
};
export const writeDescriptions = {
  cargar_historias:
    CONFIRMATION_INSTRUCTIONS +
    ' ' +
    STORY_IMPORT_INSTRUCTIONS +
    ' Carga en un sprint por UUID, Sprint-N o N. Si hay cambios, pregunta si desea sobrescribir y repite la vista previa con sobrescribir=true o false según su respuesta. Nunca decidas por el usuario.',
  crear_sprint:
    CONFIRMATION_INSTRUCTIONS +
    ' ' +
    STORY_IMPORT_INSTRUCTIONS +
    ' Crea un sprint con número e historias opcionales. Solo admite HU Planificadas: omite estado si está en curso en el origen. Confirma con el preview_id mostrado. Si el sprint ya existe, no lo crees: usa listar_sprints y cargar_historias.',
  actualizar_historia:
    CONFIRMATION_INSTRUCTIONS +
    ' ' +
    STORY_IMPORT_INSTRUCTIONS +
    ' Actualiza una historia por código. Para añadir una referencia externa, envía origen y referencia.',
};

type Changes = Record<string, { from: unknown; to: unknown }>;
type PreviewRow = Omit<PlannedRow, 'dbRow'>;
type ImportResult = ReturnType<typeof prepareStoryImport>;
interface Preview extends Partial<
  Pick<
    StoryLoadPreview,
    | 'creates'
    | 'updates'
    | 'pendingOverwrite'
    | 'blocked'
    | 'skipped'
    | 'assigneeConfirmations'
    | 'warnings'
  >
> {
  update?: PreviewRow | null;
  errors: (string | { row: number; code?: string; message: string })[];
  confirmationToken: string | null;
  expiresAt: string | null;
  sprint?: {
    name: string;
    displayNumber: number;
    projectId: string;
    startDate: string;
    endDate: string;
    objective?: string;
    architect: { id: string; name: string };
    scrumMaster: { id: string; name: string } | null;
  };
  story?: {
    code: string;
    sprintId: string;
    sprintName: string;
    teamId: string;
    teamName: string;
  };
  changes?: Changes;
}
const FIELD_LABELS: Readonly<Record<string, string>> = {
  name: 'nombre',
  externalSource: 'origen',
  externalKey: 'referencia',
  description: 'descripcion',
  storyPoints: 'puntos',
  estimatedWorkDays: 'dias_estimados',
  assigneeEmail: 'responsable',
  assignedEmployeeId: 'responsable',
  status: 'estado',
};
const singleLine = (value: string) =>
  value.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ');
const display = (value: unknown, field: string) => {
  if (value == null) return '—';
  if (typeof value === 'string')
    return singleLine(
      field === 'status' ? (ESTADOS_INVERSOS[value] ?? value) : value,
    );
  return singleLine(JSON.stringify(value) ?? '—');
};
const changesText = (changes: Changes, calculated: boolean) =>
  Object.entries(changes)
    .map(
      ([field, change]) =>
        '  ' +
        (FIELD_LABELS[field] ?? singleLine(field)) +
        ': ' +
        display(change.from, field) +
        ' → ' +
        display(change.to, field) +
        (calculated && field === 'estimatedWorkDays' ? ' (calculado)' : ''),
    )
    .join('\n');
function storyLabel(row: PreviewRow) {
  const reference =
    row.externalSource && row.externalKey
      ? ' · ' +
        (row.externalSource === 'azure' ? 'Azure' : 'Jira') +
        ' ' +
        row.externalKey
      : '';
  return singleLine((row.code ?? '(nueva)') + reference);
}

function assigneeLabel(assignee: PreviewRow['assignee']) {
  if (!assignee) return 'Sin responsable';
  return singleLine(
    [assignee.name, assignee.email].filter(Boolean).join(' · ') || assignee.id,
  );
}

function rowMessage(row: {
  row: number;
  code?: string | null;
  message: string;
}) {
  return singleLine(
    `Fila ${row.row}${row.code ? ` (${row.code})` : ''}: ${row.message}`,
  );
}

function summary(
  p: Preview,
  imported: ImportResult,
  platform?: Platform,
): string {
  const lines: string[] = [];
  if (platform) lines.push('Plataforma: ' + platform);
  if (p.sprint) {
    const s = p.sprint;
    lines.push(
      ...[
        'Sprint: ' + s.name + ' (proyecto ' + s.projectId + ')',
        'Fechas: ' + s.startDate + ' → ' + s.endDate,
        'Objetivo: ' + (s.objective ?? '—'),
        'Arquitecto: ' + s.architect.name + ' (' + s.architect.id + ')',
        'SM: ' +
          (s.scrumMaster
            ? s.scrumMaster.name + ' (' + s.scrumMaster.id + ')'
            : 'Sin asignar'),
      ].map(singleLine),
    );
  }
  if (p.story)
    lines.push(
      ...[
        'Historia: ' + p.story.code,
        'Sprint: ' + p.story.sprintName + ' (' + p.story.sprintId + ')',
        'Equipo: ' + p.story.teamName + ' (' + p.story.teamId + ')',
      ].map(singleLine),
    );
  lines.push('Se crearán ' + (p.creates?.length ?? 0));
  for (const row of p.creates ?? []) {
    lines.push(
      storyLabel(row) + ': ' + display(row.name, 'name'),
      '  puntos: ' + display(row.storyPoints, 'storyPoints'),
      '  dias_estimados: ' +
        display(row.estimatedWorkDays, 'estimatedWorkDays') +
        (imported.calculatedRows.has(row.row) ? ' (calculado)' : ''),
      '  responsable: ' + assigneeLabel(row.assignee),
      '  estado: ' + display(row.status, 'status'),
    );
    if (row.description)
      lines.push('  descripcion: ' + singleLine(row.description));
  }
  const excluded = [...(p.blocked ?? []), ...(p.skipped ?? [])];
  const updates = p.update ? [p.update] : (p.updates ?? []);
  const changed = (changes?: Changes) => Object.keys(changes ?? {}).length > 0;
  const hasChanges = changed(p.changes);
  lines.push(
    'Se actualizarán ' +
      (p.story
        ? Number(p.errors.length === 0 && hasChanges)
        : updates.filter((row) => changed(row.changes)).length),
  );
  if (
    p.story &&
    !p.update &&
    !hasChanges &&
    p.errors.length === 0 &&
    !excluded.length
  )
    lines.push('Sin cambios: la historia ya tiene esos valores');
  for (const row of updates) {
    lines.push(storyLabel(row) + ': ' + display(row.name, 'name'));
    lines.push('  responsable: ' + assigneeLabel(row.assignee));
    if (changed(row.changes))
      lines.push(
        changesText(row.changes!, imported.calculatedRows.has(row.row)),
      );
    else lines.push('  Sin cambios: la historia ya tiene esos valores');
  }
  if (p.pendingOverwrite?.length) {
    lines.push(
      'Esta información ya existe en la plataforma. ¿Quieres sobrescribirla?',
    );
    for (const row of p.pendingOverwrite) {
      lines.push(`Fila ${row.row}: ${storyLabel(row)}`);
      lines.push(
        changesText(row.changes!, imported.calculatedRows.has(row.row)),
      );
    }
  }
  if (!p.update && hasChanges)
    lines.push(changesText(p.changes!, imported.calculatedRows.has(1)));
  lines.push('Errores: ' + p.errors.length);
  for (const error of p.errors)
    lines.push(
      typeof error === 'string' ? singleLine(error) : rowMessage(error),
    );
  if (p.assigneeConfirmations?.length) {
    lines.push('Responsables por confirmar');
    for (const { row, receivedName, person } of p.assigneeConfirmations)
      lines.push(
        `Fila ${row}: ${singleLine(receivedName)} → ${assigneeLabel(person)}`,
      );
  }
  if (excluded.length) {
    lines.push('No se van a subir');
    for (const row of excluded)
      lines.push(
        rowMessage({
          ...row,
          code: row.code || row.externalKey ? storyLabel(row) : null,
        }),
      );
  }
  const unchangedRows = new Set(
    updates.filter((row) => !changed(row.changes)).map(({ row }) => row),
  );
  const warnings = [
    ...(p.warnings ?? []).filter(
      ({ row, message }) =>
        !(
          unchangedRows.has(row) &&
          message.startsWith('Ya existe una historia con la referencia ') &&
          message.endsWith('Se va a sobrescribir')
        ),
    ),
    ...imported.warnings,
  ];
  const withoutReference = platform
    ? (p.creates ?? []).filter((row) => !row.externalKey).map(({ row }) => row)
    : [];
  if (warnings.length || withoutReference.length) {
    lines.push('Avisos', ...warnings.map(rowMessage));
    if (withoutReference.length)
      lines.push(
        `HU nuevas sin referencia (filas ${withoutReference.join(', ')}): repetir la carga las duplicaría.`,
      );
  }
  return lines.join('\n');
}

type WriteResult = {
  isError?: boolean;
  content: { type: 'text'; text: string }[];
  structuredContent?: { code: string };
};

function writeError(error: unknown): WriteResult {
  if (!(error instanceof Error)) throw error;
  return {
    isError: true,
    content: [
      {
        type: 'text' as const,
        text:
          error instanceof ApiError && error.code === 'LOAD_PREVIEW_CHANGED'
            ? 'La carga cambió desde la vista previa. Repite la vista previa (confirmar=false).'
            : error.message,
      },
    ],
    ...(error instanceof ApiError &&
      error.code && {
        structuredContent: { code: error.code },
      }),
  };
}

function assertValidImport(imported: ImportResult) {
  if (imported.errors.length) throw new Error(imported.errors.join('\n'));
}

type Platform = z.infer<typeof plataforma>;

function prepareBatchImport(
  stories: z.input<typeof batchStories>,
  platform?: Platform,
) {
  if (stories.length && !platform) throw new Error(missingPlatform);
  const rows = stories.map((story, index) => {
    if (story.referencia === undefined) return story;
    if (platform === 'ninguna')
      throw new Error(
        `Fila ${index + 1}: no se admite referencia con plataforma ninguna`,
      );
    return { ...story, origen: platform };
  });
  return prepareStoryImport(rows);
}

export function createWriteTools(
  api: InternalApi,
  cache: PreviewCache,
  userId: string,
  ledTeams: readonly LedTeam[] | null = null,
) {
  async function execute({
    operation,
    target,
    content,
    body,
    path,
    confirmar,
    method,
    unsigned,
    previewId,
    imported,
    platform,
  }: {
    operation: string;
    target: string;
    content: unknown;
    body: Record<string, unknown>;
    path: string;
    confirmar: boolean;
    method: 'POST' | 'PATCH';
    unsigned: boolean;
    previewId?: string;
    imported: ImportResult;
    platform?: Platform;
  }): Promise<WriteResult> {
    try {
      const createsSprint = operation === 'crear_sprint';
      if (createsSprint && confirmar && !previewId) {
        throw new Error(
          'Indica el preview_id de la vista previa que vas a confirmar',
        );
      }
      const id = createsSprint
        ? confirmar
          ? previewId
          : randomUUID()
        : undefined;
      const key = previewKey(
        userId,
        operation,
        target,
        id ? { id, content } : content,
      );
      if (confirmar) {
        const entry = cache.takeEntry(key);
        if (entry === null)
          throw new Error(
            'Primero genera la vista previa (confirmar=false) con estos mismos datos',
          );
        const payload = {
          ...body,
          ...(entry.displayNumber !== undefined && {
            displayNumber: entry.displayNumber,
          }),
          ...(unsigned ? {} : { confirmationToken: entry.token }),
        };
        const response =
          method === 'PATCH'
            ? await api.patch(path, payload)
            : await api.post(path, payload);
        return {
          content: [
            { type: 'text' as const, text: JSON.stringify(response, null, 2) },
          ],
        };
      }
      if (!id) cache.take(key);
      const isBulk = operation === 'cargar_historias';
      const checkOverwrite = isBulk && body.overwrite === true;
      let preview = await api.post<Preview>(
        path + '/preview',
        checkOverwrite ? { ...body, overwrite: undefined } : body,
      );
      const questionKey = () =>
        previewKey(
          userId,
          'cargar_historias_overwrite_question',
          target,
          (preview.pendingOverwrite ?? [])
            .map(({ code, storyId, changes }) =>
              canonicalJson({ code, storyId, changes }),
            )
            .sort(),
        );
      if (
        checkOverwrite &&
        !preview.errors.length &&
        (!preview.pendingOverwrite?.length || cache.has(questionKey()))
      ) {
        preview = await api.post<Preview>(path + '/preview', body);
      }
      const displayNumber = preview.sprint?.displayNumber;
      let ending =
        'No se guardó confirmación: la vista previa no incluye un token válido.';
      if (preview.errors.length)
        ending = 'No se guardó confirmación porque hay errores.';
      else if (preview.pendingOverwrite?.length) {
        if (isBulk)
          cache.remember(
            questionKey(),
            '',
            new Date(Date.now() + 600000).toISOString(),
          );
        ending =
          'Repite la vista previa (confirmar=false) con sobrescribir=true o false según la respuesta del usuario.';
      } else if (isBulk && !preview.creates?.length && !preview.updates?.length)
        ending = 'No hay historias para cargar.';
      else if (createsSprint && displayNumber === undefined)
        ending =
          'No se guardó confirmación porque la vista previa no incluye el número de sprint.';
      else if (unsigned || (preview.confirmationToken && preview.expiresAt)) {
        cache.remember(
          key,
          unsigned ? '' : preview.confirmationToken!,
          unsigned
            ? new Date(Date.now() + 600000).toISOString()
            : preview.expiresAt!,
          displayNumber,
        );
        ending =
          'Se espera la confirmación del usuario ("sí") para aplicar esta vista previa.';
        if (id) ending += '\npreview_id: ' + id;
      }
      return {
        content: [
          {
            type: 'text' as const,
            text: summary(preview, imported, platform) + '\n' + ending,
          },
        ],
      };
    } catch (error) {
      return writeError(error);
    }
  }
  return {
    cargar_historias: async ({
      equipo_id,
      sprint_id,
      historias,
      plataforma,
      sobrescribir,
      confirmar = false,
    }: z.input<typeof writeSchemas.cargar_historias>) => {
      try {
        equipo_id = equipo_id.toLowerCase();
        assertMcpTeamAccess(ledTeams, equipo_id);
        const imported = prepareBatchImport(historias, plataforma);
        assertValidImport(imported);
        const sprintId = (
          await resolveSprintId(api, equipo_id, sprint_id)
        ).toLowerCase();
        return execute({
          operation: 'cargar_historias',
          target: equipo_id + '/' + sprintId,
          content: { historias, plataforma, sobrescribir },
          body: { stories: imported.stories, overwrite: sobrescribir },
          platform: plataforma,
          imported,
          path: `/v2/teams/${encodeURIComponent(equipo_id)}/sprints/${encodeURIComponent(sprintId)}/stories/bulk`,
          confirmar,
          method: 'POST',
          unsigned: false,
        });
      } catch (error) {
        return writeError(error);
      }
    },
    crear_sprint: async ({
      equipo_id,
      preview_id,
      numero,
      confirmar = false,
      ...data
    }: z.input<typeof writeSchemas.crear_sprint>) => {
      try {
        assertMcpTeamAccess(ledTeams, equipo_id, 'ARCHITECT');
        const imported = prepareBatchImport(
          data.historias ?? [],
          data.plataforma,
        );
        assertValidImport(imported);
        const displayNumber = numero === undefined ? undefined : Number(numero);
        return execute({
          operation: 'crear_sprint',
          target: equipo_id,
          content: { ...data, numero: displayNumber },
          platform: data.plataforma,
          body: {
            projectId: data.proyecto_id,
            ...(displayNumber !== undefined && { displayNumber }),
            startDate: data.fecha_inicio,
            endDate: data.fecha_fin,
            ...(data.objetivo === undefined
              ? {}
              : { objective: data.objetivo }),
            ...(data.historias === undefined
              ? {}
              : { stories: imported.stories }),
          },
          path: '/v2/teams/' + encodeURIComponent(equipo_id) + '/sprints',
          confirmar,
          previewId: preview_id,
          method: 'POST',
          unsigned: data.historias === undefined,
          imported,
        });
      } catch (error) {
        return writeError(error);
      }
    },
    actualizar_historia: async ({
      codigo,
      confirmar = false,
      ...data
    }: z.input<typeof writeSchemas.actualizar_historia>) => {
      if (!Object.values(data).some((value) => value !== undefined))
        return {
          isError: true,
          content: [
            {
              type: 'text' as const,
              text: 'Indica al menos un campo a cambiar',
            },
          ],
        };
      const imported = prepareStoryImport([data]);
      if (imported.errors.length)
        return writeError(new Error(imported.errors.join('\n')));
      if (!Object.keys(imported.stories[0]).length)
        return writeError(
          new Error(
            [
              'Indica al menos un campo a cambiar',
              'Avisos',
              ...imported.warnings.map(rowMessage),
            ].join('\n'),
          ),
        );
      const code = codigo.trim().toUpperCase();
      return execute({
        operation: 'actualizar_historia',
        target: code,
        content: data,
        body: imported.stories[0],
        imported,
        path: '/v2/stories/by-code/' + encodeURIComponent(code),
        confirmar,
        method: 'PATCH',
        unsigned: false,
      });
    },
  };
}
