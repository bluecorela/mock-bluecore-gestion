import { z } from 'zod';
import { MAX_SPRINT_DISPLAY_NUMBER } from '../../sprints/sprint-number';
import type { InternalApi } from '../internal-api';

export const sprintReference = z
  .union([z.string(), z.number().int().min(1).max(MAX_SPRINT_DISPLAY_NUMBER)])
  .describe('UUID, Sprint-N o N como entero positivo o texto');
export type SprintReference = z.infer<typeof sprintReference>;
const uuid = z.guid();

export async function resolveSprintId(
  api: InternalApi,
  teamId: string,
  reference: SprintReference,
): Promise<string> {
  const value = String(reference).trim();
  if (uuid.safeParse(value).success) return value.toLowerCase();
  return (await findListedSprint(api, teamId, reference)).id;
}

export async function findListedSprint(
  api: InternalApi,
  teamId: string,
  reference: SprintReference,
) {
  const value = String(reference).trim();
  const id = uuid.safeParse(value).success ? value.toLowerCase() : null;
  const number = Number(/^(?:sprint-)?([0-9]+)$/i.exec(value)?.[1]);
  if (!id) {
    if (!Number.isSafeInteger(number) || number < 1) {
      throw new Error('Indica el sprint como UUID, Sprint-N o N');
    }
    if (number > MAX_SPRINT_DISPLAY_NUMBER) {
      throw new Error(
        `El número de sprint debe estar entre 1 y ${MAX_SPRINT_DISPLAY_NUMBER}`,
      );
    }
  }
  // shortcut: la consulta hereda el límite de la lista de sprints; paginar cuando un equipo alcance ese límite.
  const sprints = await api.get<
    {
      id: string;
      displayNumber: number;
      startDate: string;
      endDate: string;
    }[]
  >(`/v2/teams/${encodeURIComponent(teamId)}/sprints`);
  const sprint = sprints.find((row) =>
    id ? row.id === id : row.displayNumber === number,
  );
  if (!sprint)
    throw new Error(`No existe ${id ?? `Sprint-${number}`} en este equipo`);
  return sprint;
}
