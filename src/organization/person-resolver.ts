export interface PersonReference {
  correo?: string;
  nombre?: string;
}

export interface DirectoryPerson {
  id: string;
  name: string;
  email: string;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function normalizeName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

/** Si se conoce el correo, el nombre puede acompañarlo para un alta. */
export function resolvePerson(
  reference: PersonReference,
  directory: DirectoryPerson[],
) {
  const matches = directory.filter((person) =>
    reference.correo
      ? normalizeEmail(person.email) === normalizeEmail(reference.correo)
      : reference.nombre &&
        normalizeName(person.name) === normalizeName(reference.nombre),
  );
  if (matches.length > 1) {
    return {
      error: `Hay varias coincidencias para ${reference.correo ?? reference.nombre}: ${matches.map(({ name, email }) => `${name} (${email})`).join(', ')}. Indica el correo correcto.`,
    };
  }
  return { person: matches.at(0) };
}
