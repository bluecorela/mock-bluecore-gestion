import { GUIA_IMPORTAR_HISTORIAS } from './importar-historias';

it('carga las HU antes de iniciar el sprint y luego actualiza sus estados por referencia', () => {
  const [, guideSteps] = GUIA_IMPORTAR_HISTORIAS.split(
    'Sprint en curso en el origen\n\n',
  );
  const [section] = guideSteps.split('\n\nTexto para Rovo');
  const [initialLoad, start, reload, , rules] = section.split('\n');

  expect(initialLoad).toMatch(
    /^1\. .*crear_sprint.*origen y referencia.*planificado sin HU.*cargar_historias.*omite estado.*vista previa.*Planificadas/,
  );
  expect(start).toMatch(
    /^2\. Pide al usuario que inicie el sprint en el portal/,
  );
  expect(reload).toMatch(
    /^3\. Una vez iniciado.*mismo archivo.*cargar_historias.*estados reales traducidos.*referencia actualiza.*evita duplicados/,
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
