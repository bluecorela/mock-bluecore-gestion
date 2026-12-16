import { Injectable, NotFoundException } from '@nestjs/common';
import { CreatePerformanceEvaluationDto } from './dto/performance-evaluation.dto';
import {
  OPEN_PERFORMANCE_CYCLE_STATUSES,
  pendingPerformanceMembers,
  SupabaseDataService,
} from '../supabase/supabase-data.service';

export interface PerformanceEnablement {
  id: string;
  teamId: string;
  teamName: string;
  adminName: string;
  enabledAt: string;
  status: string;
  evaluatedCount: number;
  totalExpected: number;
  lastUpdate: string;
}

export interface PerformanceHistoryEntry {
  id: string;
  engineerName: string;
  date: string;
}

@Injectable()
export class PerformanceService {
  constructor(private readonly supabaseDataService: SupabaseDataService) {}

  /**
   * Lee la configuración de preguntas y respuestas desde Supabase.
   * Tabla: config_evaluaciones / id: performance
   *
   * Las preguntas en Supabase NO llevan número (ej: "¿Cómo evalúa...?").
   * El número se agrega aquí dinámicamente según el orden del array,
   * así si cambias el orden en Supabase los números se ajustan solos.
   */
  async getConfig() {
    const config = await this.supabaseDataService.getPerformanceConfig();
    const storedQuestions = config?.questions ?? config?.preguntas;
    const storedAnswers = config?.answers ?? config?.respuestas;

    if (!config || !Array.isArray(storedQuestions) || !storedAnswers) {
      throw new NotFoundException(
        'No se encontró configuración de evaluación en Supabase. ' +
          'Ejecuta POST /performance/seed para cargar la configuración inicial.',
      );
    }

    const questions = storedQuestions.map((p: any, index: number) => ({
      key: p.key ?? p.clave,
      label: `${index + 1}. ${p.label}`,
    }));

    const answers = Object.fromEntries(
      Object.entries(storedAnswers as Record<string, any[]>).map(
        ([key, options]) => [
          key,
          options.map((option) => ({
            value: option.value ?? option.valor,
            description: option.description ?? option.descripcion,
          })),
        ],
      ),
    );

    return { questions, answers };
  }
  async seedConfig() {
    const questions = [
      {
        key: 'conocimientoTecnico',
        label:
          '¿Cómo evalúa el conocimiento del colaborador en lenguajes de programación / base de datos?',
      },
      {
        key: 'usoGit',
        label:
          '¿Cómo evalúa el conocimiento del colaborador en uso de sistemas de control de versiones (Git)?',
      },
      {
        key: 'calidadCodigo',
        label:
          '¿Cómo evalúa la calidad del código desarrollado por el colaborador?',
      },
      {
        key: 'agilMetodologia',
        label:
          '¿Cómo evalúa el conocimiento y aplicación de metodologías ágiles (Scrum) por parte del colaborador?',
      },
      {
        key: 'colaboracionEquipo',
        label:
          '¿Cómo evalúa la colaboración y participación del colaborador en el equipo de trabajo?',
      },
      {
        key: 'rapidezPrecision',
        label:
          '¿Cómo evalúas la rapidez y precisión del colaborador para ejecutar sus tareas y cumplir con los tiempos establecidos sin comprometer la calidad?',
      },
      {
        key: 'resolucionProblemas',
        label:
          '¿Cómo evalúa la capacidad del colaborador para resolver problemas técnicos y tomar decisiones?',
      },
      {
        key: 'atencionDetalle',
        label:
          '¿Cómo evalúa la atención al detalle del colaborador en sus tareas y su capacidad para seguir indicaciones con precisión?',
      },
      {
        key: 'proactividad',
        label:
          '¿Cómo evalúas la capacidad del colaborador para identificar oportunidades, anticiparse a problemas y asumir responsabilidades adicionales sin necesidad de ser solicitado?',
      },
      {
        key: 'autonomia',
        label:
          '¿Qué tan efectivo consideras que el colaborador trabaja de manera autónoma, comprendiendo claramente sus responsabilidades y ejecutándolas sin necesidad de instrucciones constantes?',
      },
      {
        key: 'comunicacion',
        label:
          '¿Cómo evalúa la comunicación del colaborador con el equipo y los clientes?',
      },
      {
        key: 'disponibilidadRemota',
        label:
          '¿Cómo evalúa la disponibilidad del colaborador para responder mensajes directos de manera instantánea durante su jornada de trabajo remoto?',
      },
      {
        key: 'liderazgo',
        label:
          '¿Cómo evalúa el potencial de liderazgo del colaborador en el equipo?',
      },
    ];

    const answers = {
      conocimientoTecnico: [
        { valor: 7.7, descripcion: 'Alto (7.7 puntos)' },
        { valor: 5, descripcion: 'Medio (5 puntos)' },
        { valor: 2.5, descripcion: 'Bajo (2.5 puntos)' },
      ],
      usoGit: [
        { valor: 7.7, descripcion: 'Alto (7.7 puntos)' },
        { valor: 5, descripcion: 'Medio (5 puntos)' },
        { valor: 2.5, descripcion: 'Bajo (2.5 puntos)' },
      ],
      codeQuality: [
        {
          valor: 7.7,
          descripcion: 'Cumple con estándares y mejores prácticas (7.7 puntos)',
        },
        { valor: 5, descripcion: 'Requiere algunas mejoras (5 puntos)' },
        {
          valor: 2.5,
          descripcion: 'Necesita mejorar significativamente (2.5 puntos)',
        },
      ],
      agilMetodologia: [
        { valor: 7.7, descripcion: 'Alto (7.7 puntos)' },
        { valor: 5, descripcion: 'Medio (5 puntos)' },
        { valor: 2.5, descripcion: 'Bajo (2.5 puntos)' },
      ],
      teamCollaboration: [
        { valor: 7.7, descripcion: 'Alto (7.7 puntos)' },
        { valor: 5, descripcion: 'Medio (5 puntos)' },
        { valor: 2.5, descripcion: 'Bajo (2.5 puntos)' },
      ],
      rapidezPrecision: [
        {
          valor: 7.7,
          descripcion:
            '👌 Excelente: rapidez y precisión constantes (7.7 puntos)',
        },
        {
          valor: 5,
          descripcion:
            '👍 Bien: cumple tiempos con ocasionales mejoras (5 puntos)',
        },
        {
          valor: 2.5,
          descripcion:
            '😔 Necesita mejorar: errores frecuentes o demoras (2.5 puntos)',
        },
      ],
      resolucionProblemas: [
        {
          valor: 7.7,
          descripcion: 'Resuelve con rapidez y autonomía (7.7 puntos)',
        },
        { valor: 5, descripcion: 'Requiere apoyo en algunos casos (5 puntos)' },
        { valor: 2.5, descripcion: 'Dificultades frecuentes (2.5 puntos)' },
      ],
      atencionDetalle: [
        {
          valor: 7.7,
          descripcion: 'Excelente atención al detalle (7.7 puntos)',
        },
        { valor: 5, descripcion: 'Buena, con pequeños descuidos (5 puntos)' },
        { valor: 2.5, descripcion: 'Frecuentes omisiones (2.5 puntos)' },
      ],
      proactividad: [
        {
          valor: 7.7,
          descripcion: 'Identifica oportunidades y se adelanta (7.7 puntos)',
        },
        {
          valor: 5,
          descripcion: 'Actúa con iniciativa ocasionalmente (5 puntos)',
        },
        { valor: 2.5, descripcion: 'Actúa solo bajo instrucción (2.5 puntos)' },
      ],
      autonomia: [
        {
          valor: 7.7,
          descripcion:
            '👌 Excelente: Siempre comprende sus tareas y las realiza de manera autónoma (7.7 puntos)',
        },
        {
          valor: 5,
          descripcion:
            '👍 Bien: Generalmente entiende sus responsabilidades y las ejecuta con mínima orientación (5 puntos)',
        },
        {
          valor: 2.5,
          descripcion:
            '😔 Necesita mejorar: A menudo requiere que le indiquen qué debe hacer o cómo realizar sus tareas (2.5 puntos)',
        },
      ],
      comunicacion: [
        {
          valor: 7.7,
          descripcion:
            '👌 Excelente: El colaborador se comunica de manera clara y efectiva, liderando reuniones con seguridad y manteniendo un enfoque estructurado (7.7 puntos)',
        },
        {
          valor: 5,
          descripcion:
            '👍 Bien: El colaborador participa activamente en reuniones, aunque ocasionalmente necesita un poco más de seguridad al exponer sus ideas (5 puntos)',
        },
        {
          valor: 2.5,
          descripcion:
            '😔 Necesita mejorar: El colaborador muestra dificultad para expresarse en reuniones, ya sea por falta de claridad, inseguridad o poca iniciativa para compartir sus ideas (2.5 puntos)',
        },
      ],
      disponibilidadRemota: [
        {
          valor: 7.7,
          descripcion:
            '👌 Excelente: Responde de manera rápida y oportuna (7.7 puntos)',
        },
        {
          valor: 5,
          descripcion: '👍 Bien: Responde en un tiempo adecuado (5 puntos)',
        },
        {
          valor: 2.5,
          descripcion:
            '😔 Necesita mejorar: Responde con demoras ocasionales, su participación es limitada (2.5 puntos)',
        },
      ],
      liderazgo: [
        { valor: 7.7, descripcion: 'Alto potencial de liderazgo (7.7 puntos)' },
        {
          valor: 5,
          descripcion: 'En desarrollo, con oportunidades de mejora (5 puntos)',
        },
        {
          valor: 2.5,
          descripcion: 'No demuestra habilidades de liderazgo (2.5 puntos)',
        },
      ],
    };

    await this.supabaseDataService.savePerformanceConfig({
      questions,
      answers,
      updatedAt: new Date().toISOString(),
    });

    return {
      ok: true,
      message: 'Configuración de performance importada a Supabase exitosamente',
    };
  }

  async save(data: CreatePerformanceEvaluationDto) {
    return this.supabaseDataService.savePerformanceEvaluation(data);
  }

  async getHistory(teamId: string): Promise<PerformanceHistoryEntry[]> {
    return (await this.supabaseDataService.getPerformanceHistory(
      teamId,
    )) as PerformanceHistoryEntry[];
  }

  async enableEvaluation(teamId: string, adminName: string) {
    return this.supabaseDataService.enablePerformance(teamId, adminName);
  }

  async getEnablements(teamId?: string): Promise<PerformanceEnablement[]> {
    return (await this.supabaseDataService.getPerformanceEnablements(
      teamId,
    )) as PerformanceEnablement[];
  }

  async getActiveEnablement(teamId: string) {
    return this.supabaseDataService.getActiveEnablement(teamId);
  }

  async getContext(teamId: string) {
    const [team, members, config, activeEnablement, history] =
      await Promise.all([
        this.supabaseDataService.getTeam(teamId),
        this.supabaseDataService.getEvaluationMembers(teamId),
        this.getConfig(),
        this.getActiveEnablement(teamId),
        this.getHistory(teamId),
      ]);

    if (!team) throw new NotFoundException('No existe el equipo');
    return { team, members, config, activeEnablement, history };
  }

  async getAdminOverview() {
    const [teams, cycles] = await Promise.all([
      this.supabaseDataService.getTeams(false, true),
      this.supabaseDataService.getPerformanceEnablements(undefined, true),
    ]);
    const activeByTeam = new Map<string, PerformanceEnablement>();
    const enablements = cycles.map(({ cycleStatus, ...enablement }) => {
      if (
        cycleStatus &&
        OPEN_PERFORMANCE_CYCLE_STATUSES.includes(cycleStatus) &&
        !activeByTeam.has(enablement.teamId)
      ) {
        activeByTeam.set(enablement.teamId, enablement);
      }
      return enablement;
    });

    const teamSummaries = await Promise.all(
      teams.map(async (team) => {
        const active = activeByTeam.get(team.id);
        const [members, history] = await Promise.all([
          this.supabaseDataService.getEvaluationMembers(team.id),
          this.supabaseDataService.getPerformanceHistory(team.id, !!active),
        ]);
        const evaluableMembers = members.filter((member) => member.evaluable);
        if (active) {
          const cycleEvaluations = history.filter(
            (evaluation) => evaluation.cycleId === active.id,
          );
          const pending = pendingPerformanceMembers(
            evaluableMembers,
            cycleEvaluations.map((evaluation) => evaluation.employeeId),
          ).length;
          active.evaluatedCount = cycleEvaluations.length;
          active.totalExpected = active.evaluatedCount + pending;
          for (const evaluation of history) delete evaluation.cycleId;
          return {
            team,
            enablement: active,
            members,
            evaluations: history,
            totalMembers: evaluableMembers.length,
            totalEvaluations: active.evaluatedCount,
            pendingEvaluations: pending,
          };
        }
        const evaluations = history;
        const enablement =
          enablements.find(
            (item) =>
              item.teamId === team.id &&
              ['Habilitada', 'En proceso', 'Completado', 'Pendiente'].includes(
                item.status,
              ),
          ) ?? null;
        const periodEvaluations = enablement
          ? evaluations.filter(
              (evaluation) =>
                new Date(evaluation.date).getTime() >=
                new Date(enablement.enabledAt).getTime(),
            )
          : evaluations;
        const evaluatedNames = new Set(
          periodEvaluations.map((evaluation) =>
            evaluation.engineerName.toLowerCase(),
          ),
        );
        return {
          team,
          enablement,
          members,
          evaluations,
          totalMembers: evaluableMembers.length,
          totalEvaluations: periodEvaluations.length,
          pendingEvaluations: evaluableMembers.filter(
            (member) =>
              !member.name || !evaluatedNames.has(member.name.toLowerCase()),
          ).length,
        };
      }),
    );

    return { teams, enablements, teamSummaries };
  }
}
