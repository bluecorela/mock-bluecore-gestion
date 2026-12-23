import { GUIA_IMPORTAR_HISTORIAS } from './importar-historias';

it('carga las HU antes de iniciar el sprint y luego actualiza sus estados por referencia', () => {
  const [, guideSteps] = GUIA_IMPORTAR_HISTORIAS.split(
    'Sprint en curso en el origen\n\n',
  );
  const [section] = guideSteps.split('\n\nTexto para Rovo');
  const [initialLoad, start, reload, , rules] = section.split('\n');

  expect(initialLoad).toMatch(
    /^1\. .*crear_sprint.*plataforma y referencia.*planificado sin HU.*cargar_historias.*omite estado.*vista previa.*Planificadas/,
  );
  expect(start).toMatch(
    /^2\. Pide al usuario que inicie el sprint en el portal/,
  );
  expect(reload).toMatch(
    /^3\. Una vez iniciado.*mismo archivo.*cargar_historias.*estados reales traducidos.*referencia identifica.*evita duplicados.*sobrescribir=true solo si el usuario acepta/,
  );
  expect(rules).toBe(
    'Un sprint planificado solo admite HU Planificadas y un sprint completado no admite cargas.',
  );
});

it('requiere un sí explícito para conservar al responsable de una HU bloqueada', () => {
  const rule = GUIA_IMPORTAR_HISTORIAS.split('\n').find((line) =>
    line.startsWith('- Envía responsable_correo'),
  );

  expect(rule).toContain(
    'la fila se bloquea si su responsable actual ya salió del equipo',
  );
  expect(rule).toMatch(
    /Solo con un «sí» explícito.*sin_responsable: true.*conserva a su responsable actual, incluso si ya salió del equipo/,
  );
});

describe('guía para importar historias', () => {
  it('usa como referencia la clave de Jira y el ID numérico de Azure', () => {
    expect(GUIA_IMPORTAR_HISTORIAS).toContain('GDS-1291');
    expect(GUIA_IMPORTAR_HISTORIAS).toContain(
      'En Azure es siempre el ID numérico de la historia',
    );
    expect(GUIA_IMPORTAR_HISTORIAS).not.toMatch(
      /no uses el ID numérico|nunca uses el ID numérico/i,
    );
    expect(
      GUIA_IMPORTAR_HISTORIAS.match(/SELECT \[System\.Id\]/g),
    ).toHaveLength(2);
  });

  it('explica cómo leer capturas de Azure', () => {
    expect(GUIA_IMPORTAR_HISTORIAS).toContain('Boards → Backlogs');
    expect(GUIA_IMPORTAR_HISTORIAS).toContain('Taskboard');
    expect(GUIA_IMPORTAR_HISTORIAS).toContain('«- BlueCore»');
  });
});
