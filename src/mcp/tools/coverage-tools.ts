import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type {
  CoverageListDto,
  CoverageOptionsDto,
  CoveragePersonDto,
  CoverageResponseDto,
  PlanCoverageDto,
} from '../../coverages/coverages.dto';
import type { LedTeam } from '../../organization/interfaces/organization.interface';
import { resolvePerson } from '../../organization/person-resolver';
import { canonicalJson } from '../canonical-json';
import { ApiError, type InternalApi } from '../internal-api';
import { PreviewCache, previewKey } from '../preview-cache';
import { assertMcpTeamAccess } from '../team-access';
import { findListedSprint, sprintReference } from './sprint-reference';

const path = '/v2/coverages';
const personReference = z.union([
  z.strictObject({ correo: z.string().trim().pipe(z.email().max(254)) }),
  z.strictObject({ nombre: z.string().trim().min(1).max(150) }),
]);
const date = z.iso.date().refine((value) => !value.startsWith('0000-'));

export const coverageSchemas = {
  listar_coberturas: z.object({ equipo_id: z.guid().optional() }),
  planificar_cobertura: z.object({
    equipo_id: z.guid(),
    motivo: z.union([
      z.strictObject({ tipo: z.literal('apoyo') }),
      z.strictObject({
        tipo: z.literal('vacaciones'),
        titular: personReference,
      }),
    ]),
    personas: z
      .array(
        z.strictObject({
          persona: personReference,
          fecha_inicio: date.optional(),
          fecha_fin: date.optional(),
        }),
      )
      .min(1)
      .max(15),
    sprint_id: sprintReference.optional(),
    confirmar: z.boolean().default(false),
    vista_previa: z.uuid().optional(),
  }),
};

export const coverageDescriptions = {
  listar_coberturas:
    'Lista coberturas en curso, planificadas y terminadas o canceladas en los últimos 30 días. Incluye avisos de HU abiertas. El Arquitecto decide si reasigna la HU o alarga la cobertura. Sin equipo_id, el Admin ve todos los equipos y los líderes ven los que lideran.',
  planificar_cobertura:
    'Planifica de 1 a 15 personas del Pool para un equipo como apoyo o por vacaciones ya registradas. Identifica a cada persona y al titular por correo o nombre completo. Si hay ambigüedad, pide el correo. Indica ambas fechas por persona o deja ambas vacías para usar las fechas de sprint_id (UUID, Sprint-N o N). Primero llama con confirmar=false y muestra el resultado completo. Si hay problemas, resuélvelos y genera otra vista previa. Espera el sí del usuario y llama con confirmar=true, los mismos datos y vista_previa. Solo el Admin registra vacaciones en Rotación.',
};

const statuses: Record<string, string> = {
  planned: 'Planificada',
  active: 'En curso',
  completed: 'Terminada',
  cancelled: 'Cancelada',
};
const warningReasons = {
  ended: 'La cobertura terminó.',
  cancelled: 'La cobertura se canceló.',
  outside_sprint: 'Las fechas del sprint ya no coinciden con la cobertura.',
};
const unavailableReasons: Record<string, string> = {
  MEMBER_ON_VACATION: 'Tiene una ausencia en esas fechas.',
  COVERAGE_OVERLAP: 'Tiene otra cobertura que coincide con esas fechas.',
};
const newPreview =
  'Genera otra vista previa con confirmar=false y confirma sus datos.';

type PlanInput = Omit<
  z.output<typeof coverageSchemas.planificar_cobertura>,
  'confirmar' | 'vista_previa'
>;
type PersonReference = z.output<typeof personReference>;

function identify(reference: PersonReference, people: CoveragePersonDto[]) {
  return resolvePerson(
    reference,
    people.map((person) => ({
      ...person,
      email: person.email ?? '',
    })),
  );
}

function textResult(value: string | object, isError = false) {
  return {
    ...(isError ? { isError } : {}),
    content: [
      {
        type: 'text' as const,
        text:
          typeof value === 'string' ? value : JSON.stringify(value, null, 2),
      },
    ],
  };
}

function errorResult(error: unknown, confirming = false) {
  const message =
    error instanceof Error
      ? error.message
      : 'No se pudo consultar o guardar la cobertura.';
  return textResult(
    {
      ...(error instanceof ApiError && {
        estado_http: error.status,
        codigo: error.code,
      }),
      mensaje: confirming ? `${message} ${newPreview}` : message,
    },
    true,
  );
}

function formatCoverage(
  row: CoverageResponseDto,
  person: string,
  team: string,
) {
  return {
    id: row.id,
    persona: person,
    equipo: team,
    equipo_id: row.teamId,
    fecha_inicio: row.startDate,
    fecha_fin: row.endDate,
    estado: statuses[row.status] ?? row.status,
    ausencia_id: row.absenceId,
  };
}

async function draftCoverage(api: InternalApi, input: PlanInput) {
  const { equipo_id, motivo, personas, sprint_id } = input;
  const sprint =
    sprint_id === undefined
      ? null
      : await findListedSprint(api, equipo_id, sprint_id);
  const dateOptions = new Map<string, Promise<CoverageOptionsDto>>();
  const rows = await Promise.all(
    personas.map(async (row) => {
      const usesSprint =
        row.fecha_inicio === undefined && row.fecha_fin === undefined;
      const from = usesSprint ? sprint?.startDate : row.fecha_inicio;
      const to = usesSprint ? sprint?.endDate : row.fecha_fin;
      const problems: string[] = [];
      const name =
        'correo' in row.persona ? row.persona.correo : row.persona.nombre;
      if (
        !from ||
        !to ||
        !date.safeParse(from).success ||
        !date.safeParse(to).success ||
        from > to
      ) {
        problems.push(
          'Indica ambas fechas válidas en orden o usa las fechas del sprint.',
        );
        return { name, from, to, problems, available: false };
      }
      const query = new URLSearchParams({
        teamId: equipo_id,
        from,
        to,
        forPlanning: 'true',
      }).toString();
      let request = dateOptions.get(query);
      if (!request) {
        request = api.get<CoverageOptionsDto>(path + '/options?' + query);
        dateOptions.set(query, request);
      }
      const options = await request;
      const { person, error } = identify(row.persona, options.pool);
      const option = options.pool.find(({ id }) => id === person?.id);
      if (!option)
        problems.push(
          error ??
            `No encontré a ${name} en el Pool de Vacaciones. Verifica el nombre completo o el correo.`,
        );
      else if (!option.available)
        problems.push(
          unavailableReasons[option.reason ?? ''] ??
            'La persona no está disponible en esas fechas.',
        );
      return {
        name: option?.name ?? name,
        email: option?.email,
        from,
        to,
        problems,
        available: option?.available ?? false,
        employeeId: option?.id,
      };
    }),
  );
  const [firstOptions] = dateOptions.values();
  const options = await firstOptions;
  const problems: string[] = [];
  let vacation: CoverageOptionsDto['absences'][number] | undefined;
  if (options && motivo.tipo === 'vacaciones') {
    const { person: holder, error } = identify(
      motivo.titular,
      options.members ?? [],
    );
    if (!holder) {
      problems.push(
        error ??
          'No encontré al titular entre los integrantes del equipo. Verifica el nombre completo o el correo.',
      );
    } else {
      const absences = options.absences.filter(
        ({ employeeId }) => employeeId === holder.id,
      );
      const matching = absences.filter(
        ({ startDate, endDate }) =>
          startDate &&
          endDate &&
          rows.every(
            ({ from, to }) => from && to && startDate <= from && endDate >= to,
          ),
      );
      if (matching.length === 1) vacation = matching[0];
      else if (!absences.length)
        problems.push(
          `${holder.name} no tiene vacaciones abiertas registradas. Solo el Admin las registra en Rotación.`,
        );
      else if (!matching.length)
        problems.push(
          'Todas las fechas deben quedar dentro de un mismo periodo de vacaciones registrado para el titular.',
        );
      else
        problems.push(
          'Hay varios periodos de vacaciones que coinciden. Verifica los periodos registrados con el Admin.',
        );
    }
  }

  for (const [index, row] of rows.entries()) {
    if (!row.employeeId || !row.from || !row.to) continue;
    const { employeeId, from, to } = row;
    for (const other of rows.slice(index + 1)) {
      if (
        employeeId === other.employeeId &&
        other.from &&
        other.to &&
        other.from <= to &&
        other.to >= from
      ) {
        const overlap =
          'Las fechas de esta persona coinciden con otra fila del lote.';
        if (!row.problems.includes(overlap)) row.problems.push(overlap);
        if (!other.problems.includes(overlap)) other.problems.push(overlap);
      }
    }
  }
  const team = options?.teamName ?? equipo_id;
  const preview = {
    equipo: team,
    equipo_id,
    motivo: motivo.tipo,
    reemplaza_a: vacation
      ? {
          nombre: vacation.employeeName,
          ausencia_id: vacation.id,
          fecha_inicio: vacation.startDate,
          fecha_fin: vacation.endDate,
        }
      : null,
    ...(sprint && {
      sprint: {
        id: sprint.id,
        fecha_inicio: sprint.startDate,
        fecha_fin: sprint.endDate,
      },
    }),
    personas: rows.map((row) => ({
      persona: row.name,
      correo: row.email,
      fecha_inicio: row.from,
      fecha_fin: row.to,
      disponible: row.available && !row.problems.length,
      problemas: row.problems,
    })),
    problemas: problems,
  };
  const coverages = rows.flatMap(({ employeeId, from, to, problems }) =>
    employeeId && from && to && !problems.length
      ? [{ teamId: equipo_id, employeeId, startDate: from, endDate: to }]
      : [],
  );
  const payload: PlanCoverageDto | null =
    problems.length || coverages.length !== rows.length
      ? null
      : { absenceId: vacation?.id ?? null, coverages };
  return { preview, payload };
}

export function createCoverageTools(
  api: InternalApi,
  cache: PreviewCache,
  userId: string,
  ledTeams: readonly LedTeam[] | null,
) {
  return {
    listar_coberturas: async ({
      equipo_id,
    }: z.output<typeof coverageSchemas.listar_coberturas>) => {
      try {
        if (equipo_id) assertMcpTeamAccess(ledTeams, equipo_id);
        const teams = equipo_id
          ? [equipo_id]
          : [...new Set(ledTeams?.map(({ id }) => id) ?? [undefined])];
        const lists = await Promise.all(
          teams.map((id) =>
            api.get<CoverageListDto>(
              id ? path + '?teamId=' + encodeURIComponent(id) : path,
            ),
          ),
        );
        const warnings = lists.flatMap(({ warnings }) => warnings);
        return textResult({
          coberturas: lists.flatMap(({ coverages }) =>
            coverages.map((row) =>
              formatCoverage(row, row.employeeName, row.teamName),
            ),
          ),
          avisos: warnings.map((row) => ({
            equipo_id: row.teamId,
            sprint_id: row.sprintId,
            sprint: row.sprintName,
            hu_id: row.storyId,
            hu: row.storyCode,
            nombre: row.storyName,
            responsable: row.employeeName,
            cobertura_hasta: row.coverageUntil,
            motivo: warningReasons[row.reason],
          })),
          ...(warnings.length && {
            accion:
              'El Arquitecto decide si reasigna la HU o alarga la cobertura.',
          }),
        });
      } catch (error) {
        return errorResult(error);
      }
    },
    planificar_cobertura: async ({
      confirmar,
      vista_previa,
      ...input
    }: z.output<typeof coverageSchemas.planificar_cobertura>) => {
      try {
        assertMcpTeamAccess(
          ledTeams,
          input.equipo_id,
          'ARCHITECT',
          'Solo el Arquitecto designado del equipo o el Admin puede planificar su cobertura.',
        );
        const key = (id: string) =>
          previewKey(userId, 'plan_coverage', input.equipo_id, { id, input });
        const previous =
          confirmar && vista_previa ? cache.take(key(vista_previa)) : null;
        if (confirmar && previous === null) return textResult(newPreview, true);
        const { preview, payload } = await draftCoverage(api, input);
        if (!payload)
          return textResult(
            {
              ...preview,
              mensaje: confirmar
                ? newPreview
                : 'Resuelve los problemas y genera otra vista previa.',
            },
            confirmar,
          );
        const snapshot = canonicalJson({ preview, payload });
        if (!confirmar) {
          const id = randomUUID();
          cache.remember(
            key(id),
            snapshot,
            new Date(Date.now() + 600_000).toISOString(),
          );
          return textResult({
            ...preview,
            vista_previa: id,
            mensaje: '¿Confirmas este lote de coberturas?',
          });
        }
        if (previous !== snapshot)
          return textResult(
            `La cobertura cambió desde la vista previa. ${newPreview}`,
            true,
          );
        const saved = await api.post<CoverageResponseDto[]>(path, payload);
        const names = new Map(
          payload.coverages.map(({ employeeId }, index) => [
            employeeId,
            preview.personas[index].persona,
          ]),
        );
        return textResult({
          coberturas: saved.map((row) =>
            formatCoverage(
              row,
              names.get(row.employeeId) ?? row.employeeId,
              preview.equipo,
            ),
          ),
        });
      } catch (error) {
        return errorResult(error, confirmar);
      }
    },
  };
}
