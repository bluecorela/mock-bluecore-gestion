import type { SprintPerson } from '../../coverages/coverage-reads';
import type { StoryLoadItemDto } from './story-load.dto';

export interface AssigneeIdentity {
  id: string;
  name: string | null;
  email: string | null;
  onVacation?: SprintPerson['onVacation'];
}

export interface AssigneeTeam {
  id: string;
  name: string;
  code: string;
}

export interface AssigneeCandidate extends AssigneeIdentity {
  teams: AssigneeTeam[];
}

export interface AssigneeConfirmation {
  receivedName: string;
  person: AssigneeIdentity;
  message: string;
}

type AssigneeInput = Pick<
  StoryLoadItemDto,
  'assigneeEmail' | 'assigneeName' | 'withoutAssignee'
>;
type Resolution =
  | { kind: 'blocked'; message: string; candidates: AssigneeCandidate[] }
  | {
      kind: 'accepted';
      assigned?: AssigneeIdentity;
      warning?: string;
      confirmation?: AssigneeConfirmation;
    };

function nameWords(name: string): string[] {
  return name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[\s,]+/u)
    .filter(Boolean);
}

function matchesName(received: string, candidate: string | null): boolean {
  if (!candidate) return false;
  const left = nameWords(received);
  const right = nameWords(candidate);
  const [shorter, longer] =
    left.length <= right.length ? [left, right] : [right, left];
  if (shorter.length < 2) return false;
  const unused = [...longer];
  for (const word of shorter) {
    const index = unused.indexOf(word);
    if (index < 0) return false;
    unused.splice(index, 1);
  }
  return true;
}

export function needsAssigneeDirectory(
  row: AssigneeInput,
  team: AssigneeIdentity[],
): boolean {
  return (
    !row.withoutAssignee &&
    (row.assigneeEmail
      ? !team.some(({ email }) => email === row.assigneeEmail)
      : !!row.assigneeName && nameWords(row.assigneeName).length > 1)
  );
}

export function resolveStoryAssignee(
  row: AssigneeInput,
  label: string,
  team: AssigneeIdentity[],
  directory: AssigneeCandidate[],
  existing: boolean,
): Resolution {
  const { assigneeEmail: email, assigneeName: name } = row;
  if (row.withoutAssignee) {
    const received = [name, email].filter(Boolean).join(' · ');
    const action = existing
      ? 'Se mantendrá su asignación actual.'
      : 'Se creará sin responsable.';
    return {
      kind: 'accepted',
      ...(received && {
        warning: `La historia ${label} traía como responsable a ${received}. ${action}`,
      }),
    };
  }
  if (!email && !name) return { kind: 'accepted' };

  const member = email && team.find((person) => person.email === email);
  if (member) {
    return {
      kind: 'accepted',
      assigned: member,
      ...(name &&
        member.name &&
        !matchesName(name, member.name) && {
          warning: `El nombre ${name} no coincide con ${member.name}; se usará el correo ${email}.`,
        }),
    };
  }

  const known = email && directory.find((person) => person.email === email);
  if (known) return outsideTeam(label, known);

  if (!name) {
    return {
      kind: 'blocked',
      candidates: [],
      message: `No encuentro el correo ${email} en Bluecore. Envía el nombre completo del responsable.`,
    };
  }
  if (nameWords(name).length < 2) {
    return {
      kind: 'blocked',
      candidates: [],
      message: `Envía el nombre completo o el correo de ${name}.`,
    };
  }

  const people = new Map(directory.map((person) => [person.id, person]));
  for (const person of team) {
    if (!people.has(person.id)) people.set(person.id, { ...person, teams: [] });
  }
  const candidates = [...people.values()]
    .filter((person) => matchesName(name, person.name))
    .sort(
      (a, b) =>
        (a.name ?? '').localeCompare(b.name ?? '', 'es') ||
        (a.email ?? '').localeCompare(b.email ?? '') ||
        a.id.localeCompare(b.id),
    );
  if (!candidates.length) {
    return {
      kind: 'blocked',
      candidates,
      message: `No encuentro a ${name} en Bluecore; valídalo con tu administrador. ¿Quieres que la suba sin responsable?`,
    };
  }
  if (candidates.length > 1) {
    const options = candidates.map(
      (person) => `${person.name} (${person.email ?? 'sin correo'})`,
    );
    return {
      kind: 'blocked',
      candidates,
      message: `Hay varias personas que coinciden con ${name}: ${options.join(', ')}. Elige el correo del responsable.`,
    };
  }
  const [person] = candidates;
  const match = team.find(({ id }) => id === person.id);
  if (!match) return outsideTeam(label, person);
  if (!match.email) {
    return {
      kind: 'blocked',
      candidates,
      message: `${match.name ?? name} no tiene correo en Bluecore; valídalo con tu administrador. ¿Quieres que la suba sin responsable?`,
    };
  }
  return {
    kind: 'accepted',
    assigned: match,
    confirmation: {
      receivedName: name,
      person: match,
      message: email
        ? `Veo que estos correos no son de Bluecore. Validemos: ${name} → ${match.email}. ¿Son estas personas?`
        : `Validemos: ${name} → ${match.email}. ¿Son estas personas?`,
    },
  };
}

function outsideTeam(label: string, person: AssigneeCandidate): Resolution {
  const name = person.name ?? person.email ?? person.id;
  const teams = person.teams.filter(
    ({ code }) => code.toLowerCase() !== 'pool-de-vacaciones',
  );
  const location = teams.length
    ? `pertenece a otro equipo (${teams.map(({ name: teamName }) => teamName).join(', ')})`
    : person.teams.length
      ? 'está en el Pool de Vacaciones'
      : 'no tiene equipo vigente';
  return {
    kind: 'blocked',
    candidates: [person],
    message: `La historia ${label} con el usuario ${name} no se puede subir porque ${name} ${location}. ¿Quieres que la suba sin responsable? Si no, consulta con tu administrador para que agregue a ${name} a tu equipo y la subimos después.`,
  };
}
