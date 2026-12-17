import { z } from 'zod';
import { aHistoriaApi, ESTADOS, type Historia } from '../labels';

const aliases = {
  Planificada: [
    'planificada',
    'to do',
    'new',
    'open',
    'backlog',
    'approved',
    'por hacer',
    'nuevo',
  ],
  'En progreso': [
    'en progreso',
    'in progress',
    'active',
    'committed',
    'en curso',
    'activo',
    'resolved',
    'resuelto',
  ],
  Bloqueada: ['bloqueada', 'blocked', 'impediment', 'bloqueado'],
  Completada: [
    'completada',
    'done',
    'closed',
    'finalizada',
    'finalizado',
    'listo',
    'cerrado',
  ],
} satisfies Record<keyof typeof ESTADOS, string[]>;

const states = new Map(
  (Object.keys(aliases) as (keyof typeof ESTADOS)[]).flatMap((state) =>
    aliases[state].map((alias) => [alias, state] as const),
  ),
);

export function translateStoryStatus(value: string) {
  return states.get(
    value
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' '),
  );
}

const date = z.iso.date();
const timestamp = z.iso.datetime({ offset: true });
const panama = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Panama',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const dayMs = 86_400_000;

function parseDate(value: string) {
  if (date.safeParse(value).success) return { day: Date.parse(value) / dayMs };
  if (!timestamp.safeParse(value).success) return;
  const instant = Date.parse(value);
  if (!Number.isFinite(instant)) return;
  const parts = Object.fromEntries(
    panama.formatToParts(instant).map(({ type, value }) => [type, value]),
  );
  return {
    instant,
    day:
      Date.parse(`${parts.year.padStart(4, '0')}-${parts.month}-${parts.day}`) /
      dayMs,
  };
}

export function weekdaysInclusive(start: number, end: number) {
  const length = end - start + 1;
  const wholeWeeks = Math.floor(length / 7);
  let days = wholeWeeks * 5;
  for (let offset = 0; offset < length % 7; offset++) {
    const weekday = new Date((start + offset) * dayMs).getUTCDay();
    if (weekday !== 0 && weekday !== 6) days++;
  }
  return days;
}

interface ImportStory extends Omit<Historia, 'estado'> {
  fecha_inicio?: string;
  fecha_fin?: string;
  estado?: string;
}

function prepareStory(story: ImportStory) {
  const errors: string[] = [];
  const warnings: string[] = [];
  const { fecha_inicio, fecha_fin, estado, ...fields } = story;
  const start =
    fecha_inicio === undefined ? undefined : parseDate(fecha_inicio);
  const end = fecha_fin === undefined ? undefined : parseDate(fecha_fin);
  const status =
    estado === undefined ? undefined : translateStoryStatus(estado);
  if (estado !== undefined && status === undefined)
    errors.push(
      `Estado desconocido ${JSON.stringify(estado)}. Valores válidos: ${Object.keys(ESTADOS).join(', ')}`,
    );
  if (fecha_inicio !== undefined && !start)
    errors.push(
      'fecha_inicio inválida: usa AAAA-MM-DD o fecha y hora ISO con zona',
    );
  if (fecha_fin !== undefined && !end)
    errors.push(
      'fecha_fin inválida: usa AAAA-MM-DD o fecha y hora ISO con zona',
    );

  let calculated = false;
  let days = fields.dias_estimados;
  if (start && end) {
    if (
      end.day < start.day ||
      (end.instant !== undefined &&
        start.instant !== undefined &&
        end.instant < start.instant)
    ) {
      errors.push('fecha_fin es anterior a fecha_inicio');
    } else {
      const weekdays = weekdaysInclusive(start.day, end.day);
      if (days === undefined) {
        days = weekdays;
        calculated = true;
        if (days === 0)
          warnings.push(
            'Las fechas abarcan solo fin de semana: se guardarán 0 días hábiles',
          );
      } else if (days !== weekdays) {
        warnings.push(
          `Se conservarán ${days} días estimados. Las fechas dan ${weekdays} días hábiles`,
        );
      }
    }
  } else if (
    (start && fecha_fin === undefined) ||
    (end && fecha_inicio === undefined)
  ) {
    warnings.push('Se recibió una sola fecha: no se calcularon días hábiles');
  }
  return {
    body: aHistoriaApi({ ...fields, dias_estimados: days, estado: status }),
    calculated,
    errors,
    warnings,
  };
}

export function prepareStoryImport(stories: readonly ImportStory[]) {
  const rows = stories.map(prepareStory);
  return {
    stories: rows.map(({ body }) => body),
    errors: rows.flatMap(({ errors }, index) =>
      errors.map((message) => `Fila ${index + 1}: ${message}`),
    ),
    warnings: rows.flatMap(({ warnings }, index) =>
      warnings.map((message) => ({ row: index + 1, message })),
    ),
    calculatedRows: new Set(
      rows.flatMap(({ calculated }, index) => (calculated ? [index + 1] : [])),
    ),
  };
}
