import { partialVacationMessage } from '../../coverages/coverage-reads';
import {
  needsAssigneeDirectory,
  resolveStoryAssignee,
  type AssigneeCandidate,
  type AssigneeConfirmation,
  type AssigneeIdentity,
} from './story-assignee';
import type { StoryLoadItemDto } from './story-load.dto';

export interface StoryValues {
  code: string | null;
  externalSource: StoryLoadItemDto['externalSource'] | null;
  externalKey: string | null;
  name: string | null;
  storyPoints: number | null;
  description: string | null;
  estimatedWorkDays: number | null;
  status: string;
}

interface StoryLocation {
  id: string;
  name: string;
  status: string;
  teamId: string;
}

export interface LoadStory extends StoryValues {
  id: string;
  code: string;
  sprint: StoryLocation;
  assignedEmployeeId: string | null;
  assignedEmployee?: AssigneeIdentity;
}

export interface StoryLoadContext {
  sprint: Pick<StoryLocation, 'name' | 'status'> & {
    id: string | null;
    teamId: string;
  };
  stories: LoadStory[];
  team: AssigneeIdentity[];
  directory?: AssigneeCandidate[];
}

export interface StorySnapshot extends StoryValues {
  assignee: AssigneeIdentity | null;
}

interface PreviewRow extends StorySnapshot {
  row: number;
  storyId: string | null;
  sprintId: string | null;
  sprintName: string;
  sprintStatus: string;
  requestedAssignee: { name: string | null; email: string | null };
  current: (StorySnapshot & { code: string }) | null;
}

type Changes = Record<string, { from: unknown; to: unknown }>;

export interface PlannedRow extends PreviewRow {
  changes?: Changes;
  dbRow: Record<string, unknown>;
}

export interface RowError extends PreviewRow {
  message: string;
}

export interface BlockedRow extends RowError {
  reason: 'assignee';
  candidates: AssigneeCandidate[];
}

export interface SkippedRow extends RowError {
  reason: 'finalized' | 'other_sprint' | 'too_long' | 'kept';
}

export interface StoryLoadPlan {
  creates: PlannedRow[];
  updates: PlannedRow[];
  pendingOverwrite: PlannedRow[];
  errors: RowError[];
  blocked: BlockedRow[];
  skipped: SkippedRow[];
  assigneeConfirmations: (AssigneeConfirmation & { row: number })[];
  warnings: { row: number; message: string }[];
  needsDirectory: boolean;
}
export type StoryLoadPreview = Omit<
  StoryLoadPlan,
  'creates' | 'updates' | 'pendingOverwrite' | 'needsDirectory'
> & {
  creates: Omit<PlannedRow, 'dbRow'>[];
  updates: Omit<PlannedRow, 'dbRow'>[];
  pendingOverwrite: Omit<PlannedRow, 'dbRow'>[];
  confirmationToken: string | null;
  expiresAt: string | null;
};

export function normalizeStoryRows(
  rows: Partial<StoryLoadItemDto>[],
): StoryLoadItemDto[] {
  return rows.map(
    (row) =>
      Object.fromEntries(
        Object.entries(row).flatMap(([key, value]) => {
          if (typeof value === 'string') {
            value = value.trim();
            if (key === 'code' || key === 'externalKey')
              value = value.toUpperCase();
            if (key === 'assigneeEmail' || key === 'externalSource')
              value = value.toLowerCase();
          }
          return value === undefined ||
            value === null ||
            (value === '' && key !== 'externalKey' && key !== 'externalSource')
            ? []
            : [[key, value]];
        }),
      ) as StoryLoadItemDto,
  );
}

const fields = {
  name: 'name',
  description: 'description',
  storyPoints: 'story_points',
  estimatedWorkDays: 'estimated_work_days',
  status: 'status',
  externalSource: 'external_source',
  externalKey: 'external_key',
} as const;

export function planStoryLoad(
  input: StoryLoadItemDto[],
  ctx: StoryLoadContext,
  { overwrite }: { overwrite?: boolean } = { overwrite: true },
): StoryLoadPlan {
  const rows = normalizeStoryRows(input);
  const plan: StoryLoadPlan = {
    creates: [],
    updates: [],
    pendingOverwrite: [],
    errors: [],
    blocked: [],
    skipped: [],
    assigneeConfirmations: [],
    warnings: [],
    needsDirectory: false,
  };
  const stories = [...ctx.stories].sort(
    (a, b) =>
      Number(b.sprint.id === ctx.sprint.id) -
        Number(a.sprint.id === ctx.sprint.id) ||
      a.sprint.name.localeCompare(b.sprint.name, undefined, {
        numeric: true,
      }) ||
      a.sprint.id.localeCompare(b.sprint.id) ||
      a.id.localeCompare(b.id),
  );
  const sameTeam = stories.filter(
    ({ sprint }) => sprint.teamId === ctx.sprint.teamId,
  );
  const resolved = rows.map((row) => {
    const byCode = row.code
      ? stories.find(({ code }) => code === row.code)
      : undefined;
    const byReference =
      row.externalSource && row.externalKey
        ? (sameTeam.find(
            ({ externalSource, externalKey }) =>
              externalSource === row.externalSource &&
              externalKey === row.externalKey,
          ) ??
          (row.externalSource === 'jira'
            ? sameTeam.find(
                ({ code, externalSource }) =>
                  code === row.externalKey && !externalSource,
              )
            : undefined))
        : undefined;
    return { row, byCode, byReference, current: byReference ?? byCode };
  });
  const positions = new Map<string, number[]>();
  const duplicateKeys = (row: StoryLoadItemDto, current?: LoadStory) => [
    row.code && `code:${row.code}`,
    row.externalSource &&
      row.externalKey &&
      `reference:${row.externalSource}:${row.externalKey}`,
    current && `id:${current.id}`,
  ];
  resolved.forEach(({ row, current }, index) => {
    for (const key of duplicateKeys(row, current)) {
      if (key) positions.set(key, [...(positions.get(key) ?? []), index + 1]);
    }
  });

  resolved.forEach(({ row, byCode, byReference, current }, index) => {
    const number = index + 1;
    // Do not expose story details from another team.
    const existing =
      current?.sprint.teamId === ctx.sprint.teamId ? current : undefined;
    const location = existing?.sprint ?? ctx.sprint;
    const before = existing ? storySnapshot(existing, ctx) : null;
    const details: PreviewRow = {
      row: number,
      code: existing?.code ?? row.code ?? null,
      externalSource: row.externalSource ?? before?.externalSource ?? null,
      externalKey: row.externalKey ?? before?.externalKey ?? null,
      name: row.name ?? before?.name ?? null,
      description: row.description ?? before?.description ?? null,
      storyPoints: row.storyPoints ?? before?.storyPoints ?? null,
      estimatedWorkDays:
        row.estimatedWorkDays ?? before?.estimatedWorkDays ?? null,
      status: row.status ?? before?.status ?? 'planned',
      assignee: before?.assignee ?? null,
      storyId: existing?.id ?? null,
      sprintId: location.id,
      sprintName: location.name,
      sprintStatus: location.status,
      current: before,
      requestedAssignee: {
        name: row.assigneeName ?? null,
        email: row.assigneeEmail ?? null,
      },
    };
    const error = (message: string) =>
      plan.errors.push({ ...details, message });
    const label =
      details.code ?? row.externalKey ?? row.name ?? `fila ${number}`;
    const duplicates = duplicateKeys(row, current).map((key) =>
      key ? (positions.get(key) ?? []) : [],
    );
    const duplicate = duplicates.findIndex((list) => list.length > 1);
    if (duplicate !== -1) {
      const list = duplicates[duplicate];
      const item = [
        `El código ${row.code}`,
        `La referencia ${row.externalKey}`,
        `La HU ${label}`,
      ][duplicate];
      error(
        `${item} ${duplicate === 0 ? 'está repetido' : 'está repetida'} en la carga (filas ${list.slice(0, -1).join(', ')} y ${list.at(-1)})`,
      );
    }
    if (ctx.sprint.id === null && row.code)
      error(
        'Al crear un sprint, envía la referencia externa en lugar del código',
      );
    if (
      (row.externalSource === undefined) !== (row.externalKey === undefined) ||
      (row.externalSource !== undefined &&
        (!['jira', 'azure'].includes(row.externalSource) ||
          !row.externalKey ||
          [...row.externalKey].length > 60 ||
          /\s/u.test(row.externalKey)))
    ) {
      error(
        'La referencia requiere origen jira o azure y una clave de hasta 60 caracteres, en mayúsculas y sin espacios',
      );
    }
    if (row.code && !byCode)
      error(`El código ${row.code} no existe; envíalo como referencia externa`);
    if (byCode && byCode.sprint.teamId !== ctx.sprint.teamId)
      error(`${row.code} pertenece a otro equipo`);
    if (byCode && byReference && byCode.id !== byReference.id)
      error(
        `El código ${row.code} y la referencia ${row.externalKey} identifican historias distintas`,
      );
    if (
      existing?.externalSource &&
      row.externalSource &&
      (existing.externalSource !== row.externalSource ||
        existing.externalKey !== row.externalKey)
    )
      error(`La HU ${existing.code} ya tiene otra referencia externa`);
    if (plan.errors.at(-1)?.row === number) return;

    if (existing && overwrite === false) {
      if (existing.sprint.id !== ctx.sprint.id) {
        plan.skipped.push({
          ...details,
          reason: 'other_sprint',
          message: `${existing.code} pertenece al ${location.name}`,
        });
      } else {
        plan.skipped.push({
          ...details,
          reason: 'kept',
          message: 'Se conservará la HU existente sin cambios',
        });
      }
      return;
    }

    const nameLength = [...(row.name ?? '')].length;
    const descriptionLength = [...(row.description ?? '')].length;
    const lengthProblems = [
      nameLength > 180 &&
        `El nombre tiene ${nameLength} caracteres y el máximo es 180. Acórtalo y vuelve a cargarla`,
      descriptionLength > 5000 &&
        `La descripción tiene ${descriptionLength} caracteres y el máximo es 5000. Acórtala y vuelve a cargarla`,
    ].filter(Boolean);
    if (lengthProblems.length) {
      plan.skipped.push({
        ...details,
        reason: 'too_long',
        message: lengthProblems.join('. '),
      });
      return;
    }

    if (existing && ['completed', 'cancelled'].includes(existing.status)) {
      plan.skipped.push({
        ...details,
        reason: 'finalized',
        message: 'No se puede actualizar una HU finalizada',
      });
      return;
    }
    if (existing && existing.sprint.id !== ctx.sprint.id) {
      plan.skipped.push({
        ...details,
        reason: 'other_sprint',
        message: `${existing.code} pertenece al ${location.name}`,
      });
      return;
    }
    if (
      ctx.sprint.status === 'planned' &&
      row.status &&
      row.status !== 'planned'
    ) {
      error('En un sprint planificado las HU solo pueden estar Planificadas');
      return;
    }
    if (!existing && (!row.name || row.storyPoints === undefined)) {
      error('Falta el nombre o los puntos de una HU nueva');
      return;
    }
    if (!ctx.directory && needsAssigneeDirectory(row, ctx.team)) {
      plan.needsDirectory = true;
    }
    const assignee = resolveStoryAssignee(
      row,
      label,
      ctx.team,
      ctx.directory ?? [],
      !!before,
    );
    if (assignee.kind === 'blocked') {
      plan.blocked.push({
        ...details,
        reason: 'assignee',
        message: assignee.message,
        candidates: assignee.candidates,
      });
      return;
    }
    const person = assignee.assigned;
    if (
      person?.onVacation?.kind === 'completo' &&
      person.id !== before?.assignee?.id
    ) {
      plan.blocked.push({
        ...details,
        reason: 'assignee',
        message: `${person.name ?? 'La persona'} está de vacaciones durante todo el sprint. Elige otro responsable.`,
        candidates: [{ ...person, teams: [] }],
      });
      return;
    }
    const dbRow: Record<string, unknown> = {
      expected_id: existing?.id ?? null,
    };
    if (row.code) dbRow.code = row.code;
    const changes: Changes = {};
    for (const key of Object.keys(fields) as (keyof typeof fields)[]) {
      if (row[key] === undefined) continue;
      dbRow[fields[key]] = row[key];
      const normalizeText = (value: unknown) =>
        typeof value === 'string' ? value.trim().replace(/\r\n/g, '\n') : value;
      const same =
        key === 'name' || key === 'description'
          ? normalizeText(before?.[key]) === normalizeText(row[key])
          : before?.[key] === row[key];
      if (before && !same) changes[key] = { from: before[key], to: row[key] };
    }
    if (assignee.assigned) {
      details.assignee = assignee.assigned;
      dbRow.assigned_employee_id = assignee.assigned.id;
      if (before && before.assignee?.id !== assignee.assigned.id) {
        changes.assigneeEmail = {
          from: before.assignee
            ? (before.assignee.email ?? 'Fuera del equipo')
            : null,
          to: assignee.assigned.email,
        };
      }
    }
    const changed = Object.keys(changes).length > 0;
    if (person?.onVacation?.kind === 'completo')
      plan.warnings.push({
        row: number,
        message: `${person.name ?? 'La persona'} está de vacaciones durante todo el sprint. Se conservará como responsable de la HU.`,
      });
    if (person?.onVacation?.kind === 'parcial')
      plan.warnings.push({
        row: number,
        message: partialVacationMessage(person.name),
      });
    if (assignee.warning)
      plan.warnings.push({ row: number, message: assignee.warning });
    if (assignee.confirmation)
      plan.assigneeConfirmations.push({
        row: number,
        ...assignee.confirmation,
      });
    if (
      changes.status?.to === 'planned' &&
      (changes.status.from === 'in_progress' ||
        changes.status.from === 'blocked')
    ) {
      const currentStatus =
        changes.status.from === 'blocked' ? 'Bloqueada' : 'En progreso';
      plan.warnings.push({
        row: number,
        message: `Retroceso de estado: ${currentStatus} → Planificada`,
      });
    }
    if (existing) {
      const update = { ...details, dbRow, changes };
      if (changed && overwrite === undefined) {
        plan.pendingOverwrite.push(update);
        return;
      }
      if (changed && row.externalKey)
        plan.warnings.push({
          row: number,
          message: `Ya existe una historia con la referencia ${row.externalKey} (${existing.code}). Se va a sobrescribir`,
        });
      plan.updates.push(update);
    } else {
      plan.creates.push({ ...details, dbRow });
    }
  });
  return plan;
}

function storySnapshot(
  story: LoadStory,
  ctx: StoryLoadContext,
): StorySnapshot & { code: string } {
  const {
    code,
    externalSource,
    externalKey,
    name,
    description,
    storyPoints,
    estimatedWorkDays,
    status,
    assignedEmployeeId,
  } = story;
  const person =
    ctx.team.find(({ id }) => id === assignedEmployeeId) ??
    ctx.directory?.find(({ id }) => id === assignedEmployeeId) ??
    story.assignedEmployee;
  return {
    code,
    externalSource,
    externalKey,
    name,
    description,
    storyPoints,
    estimatedWorkDays,
    status,
    assignee: person
      ? { id: person.id, name: person.name, email: person.email }
      : assignedEmployeeId
        ? { id: assignedEmployeeId, name: null, email: null }
        : null,
  };
}

export function plannedRows(plan: StoryLoadPlan) {
  return [...plan.creates, ...plan.updates].sort((a, b) => a.row - b.row);
}

export function canConfirmStoryLoad(plan: StoryLoadPlan): boolean {
  return (
    plan.errors.length === 0 &&
    plan.pendingOverwrite.length === 0 &&
    plan.creates.length + plan.updates.length > 0
  );
}

function publicStory<T extends { dbRow?: unknown }>(
  story: T,
): Omit<T, 'dbRow'> {
  const row = { ...story };
  delete row.dbRow;
  return row;
}

export function publicStoryLoadPlan(plan: StoryLoadPlan) {
  const { errors, blocked, skipped, assigneeConfirmations, warnings } = plan;
  return {
    creates: plan.creates.map(publicStory),
    updates: plan.updates.map(publicStory),
    pendingOverwrite: plan.pendingOverwrite.map(publicStory),
    errors,
    blocked,
    skipped,
    assigneeConfirmations,
    warnings,
  };
}
