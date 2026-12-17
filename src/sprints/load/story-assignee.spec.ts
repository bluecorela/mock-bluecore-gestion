import {
  needsAssigneeDirectory,
  resolveStoryAssignee,
  type AssigneeCandidate,
} from './story-assignee';

const home = { id: 't', name: 'Equipo Uno', code: 'uno' };
const away = { id: 'other', name: 'Equipo Dos', code: 'dos' };
const pool = {
  id: 'pool',
  name: 'Pool de Vacaciones',
  code: 'pool-de-vacaciones',
};
const member = {
  id: 'ana',
  name: 'Ana María Pérez',
  email: 'ana@blucorela.com',
};
const outsider = {
  id: 'else',
  name: 'Carlos López',
  email: 'carlos@bluecorela.com',
};
const team = [member];
const directory: AssigneeCandidate[] = [
  { ...member, teams: [home, away] },
  { ...outsider, teams: [away] },
];
const resolve = (
  row: Parameters<typeof resolveStoryAssignee>[0],
  people = directory,
) => resolveStoryAssignee(row, 'HU-7', team, people, false);

describe('story assignee', () => {
  it('accepts the team email, even with a different domain, and warns about a different name', () => {
    const input = { assigneeEmail: member.email, assigneeName: outsider.name };
    expect(needsAssigneeDirectory(input, team)).toBe(false);
    expect(resolve(input)).toMatchObject({
      kind: 'accepted',
      assigned: member,
      warning:
        'El nombre Carlos López no coincide con Ana María Pérez; se usará el correo ana@blucorela.com.',
    });
  });
  it.each([
    { assigneeEmail: outsider.email, assigneeName: member.name },
    { assigneeEmail: 'bank@bank.com', assigneeName: outsider.name },
  ])('blocks a known outsider by email or by name %j', (input) => {
    expect(resolve(input)).toMatchObject({
      kind: 'blocked',
      message:
        'La historia HU-7 con el usuario Carlos López no se puede subir porque Carlos López pertenece a otro equipo (Equipo Dos). ¿Quieres que la suba sin responsable? Si no, consulta con tu administrador para que agregue a Carlos López a tu equipo y la subimos después.',
    });
  });
  it.each([' Pérez,   Ána ', 'ANA MARIA PEREZ'])(
    'asks to confirm a partial or exact name %s',
    (assigneeName) => {
      expect(
        resolve({ assigneeName, assigneeEmail: 'outside@bank.com' }),
      ).toMatchObject({
        kind: 'accepted',
        assigned: member,
        confirmation: {
          receivedName: assigneeName,
          person: member,
          message: `Veo que estos correos no son de Bluecore. Validemos: ${assigneeName} → ${member.email}. ¿Son estas personas?`,
        },
      });
    },
  );
  it('blocks a name shared between teams and requests an email', () => {
    const otherAna = { ...outsider, name: 'Ana Lucía Pérez', teams: [away] };
    expect(
      resolve({ assigneeName: 'Ana Pérez' }, [...directory, otherAna]),
    ).toMatchObject({
      kind: 'blocked',
      candidates: [otherAna, directory[0]],
      message: expect.stringContaining(`Ana Lucía Pérez (${outsider.email})`),
    });
  });
  it.each([
    [[], 'no tiene equipo vigente'],
    [[pool], 'está en el Pool de Vacaciones'],
  ] as const)('reports employees with memberships %j', (teams, location) => {
    expect(
      resolve({ assigneeEmail: outsider.email }, [
        { ...outsider, teams: [...teams] },
      ]),
    ).toMatchObject({
      kind: 'blocked',
      message: expect.stringContaining(location),
    });
  });
  it.each([
    [{ assigneeName: 'Ana' }, 'Envía el nombre completo o el correo de Ana.'],
    [
      { assigneeEmail: 'missing@bank.com' },
      'No encuentro el correo missing@bank.com en Bluecore. Envía el nombre completo del responsable.',
    ],
    [
      {
        assigneeName: 'Persona Inactiva',
        assigneeEmail: 'inactive@bluecorela.com',
      },
      'No encuentro a Persona Inactiva en Bluecore; valídalo con tu administrador. ¿Quieres que la suba sin responsable?',
    ],
  ])('blocks unresolved inputs %j', (input, message) => {
    expect(resolve(input)).toEqual({
      kind: 'blocked',
      candidates: [],
      message,
    });
  });
  it('allows a row with no assignee without consulting the directory', () => {
    expect(needsAssigneeDirectory({}, team)).toBe(false);
    expect(resolve({})).toEqual({ kind: 'accepted' });
  });
});
