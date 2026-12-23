import { prepareStoryImport, translateStoryStatus } from './story-import';

it.each([
  ['2026-12-16', '2026-12-16', 1],
  ['2026-12-18', '2026-12-21', 2],
  ['2026-12-19', '2026-12-20', 0],
  ['2026-12-31', '2027-01-04', 3],
  ['2026-12-19T02:00:00Z', '2026-12-19T03:00:00Z', 1],
  ['2026-12-20T23:30:00-05:00', '2026-12-21T00:00:00-05:00', 1],
])('calcula días hábiles de %s a %s', (fecha_inicio, fecha_fin, days) => {
  const result = prepareStoryImport([{ fecha_inicio, fecha_fin }]);
  expect(result.stories).toEqual([{ estimatedWorkDays: days }]);
  expect(result.errors).toEqual([]);
  expect([...result.calculatedRows]).toEqual([1]);
  expect(result.warnings).toHaveLength(days === 0 ? 1 : 0);
});

it('avisa sobre una sola fecha y conserva los días enviados', () => {
  const result = prepareStoryImport([
    { fecha_fin: '2026-12-16' },
    { fecha_inicio: '2026-12-19', fecha_fin: '2026-12-20', dias_estimados: 2 },
    { fecha_inicio: '2026-12-16', fecha_fin: '2026-12-16', dias_estimados: 1 },
  ]);
  expect(result.stories).toEqual([
    {},
    { estimatedWorkDays: 2 },
    { estimatedWorkDays: 1 },
  ]);
  expect([...result.calculatedRows]).toEqual([]);
  expect(result.warnings).toEqual([
    { row: 1, message: expect.stringContaining('una sola fecha') },
    { row: 2, message: expect.stringContaining('0 días hábiles') },
  ]);
});

it.each([
  ['2026-12-16', '2026-12-15', 'anterior'],
  ['2026-12-16T16:00:00Z', '2026-12-16T15:00:00Z', 'anterior'],
  ['2026-02-29', '2026-12-16', 'fecha_inicio inválida'],
  ['2026-12-16T10:00:00', '2026-12-16', 'fecha_inicio inválida'],
])('rechaza el rango %s a %s', (fecha_inicio, fecha_fin, message) => {
  expect(prepareStoryImport([{ fecha_inicio, fecha_fin }]).errors).toEqual([
    expect.stringContaining(message),
  ]);
});

it.each([
  [
    'Planificada',
    'Planificada|To Do|New|Open|Backlog|Approved|Por hacer|Nuevo',
  ],
  [
    'En progreso',
    'En progreso|In Progress|Active|Committed|En curso|Activo|Resolved|Resuelto',
  ],
  ['Bloqueada', 'Bloqueada|Blocked|Impediment|Bloqueado'],
  ['Completada', 'Completada|Done|Closed|Finalizada|Finalizado|Listo|Cerrado'],
])('traduce las variantes de %s', (status, aliases) => {
  for (const alias of aliases.split('|')) {
    const input =
      '  ' + alias.toUpperCase().replaceAll(' ', '   ').replace('A', 'Á') + ' ';
    expect(translateStoryStatus(input)).toBe(status);
  }
});

it.each(['In Review', 'QA', 'Removed', 'Cancelled', 'in_progress'])(
  'rechaza el estado %s y lista los válidos',
  (estado) => {
    expect(prepareStoryImport([{ estado }]).errors).toEqual([
      expect.stringContaining(
        'Planificada, En progreso, Bloqueada, Completada',
      ),
    ]);
  },
);
