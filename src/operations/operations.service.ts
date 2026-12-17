import { Injectable } from '@nestjs/common';
import {
  DashboardSprint,
  PerformanceSummary,
  PerformanceTrend,
} from '../supabase/interfaces/supabase-interface';

export function lastPerformanceSprint<T extends DashboardSprint>(sprints: T[]) {
  const sorted = [...sprints].sort(
    (a, b) =>
      parseInt(a.id.replace('sprint-', ''), 10) -
      parseInt(b.id.replace('sprint-', ''), 10),
  );
  const latest = sorted.at(-1);
  return !latest?.sprintClosed && sorted.length > 1 ? sorted.at(-2) : latest;
}

export function trendSprints<T extends DashboardSprint>(sprints: T[]) {
  return [...sprints]
    .sort(
      (a, b) =>
        new Date(a.startDate ?? 0).getTime() -
        new Date(b.startDate ?? 0).getTime(),
    )
    .slice(-8);
}

@Injectable()
export class OperationsService {
  calculateLastClosedSprintPerformance(
    sprints: DashboardSprint[],
  ): PerformanceSummary | null {
    const sprintClosed = lastPerformanceSprint(sprints ?? []);
    if (!sprintClosed) return null;

    const members = sprintClosed.members ?? [];

    const evaluatedMembers = members.filter(
      (member) => member.rating !== 'Arquitecto',
    );

    const average =
      evaluatedMembers.reduce(
        (acc: number, i) => acc + (i.total_final || 0),
        0,
      ) / (evaluatedMembers.length || 1);

    const finalAverage = Math.round(average * 100) / 100;

    return {
      sprintId: sprintClosed.id,
      average: finalAverage,
      status: sprintClosed.sprintClosed ? 'Completado' : 'En proceso',
      rating: this.rate(finalAverage),
      totalEvaluated: evaluatedMembers.length,
    };
  }

  private rate(average: number): string {
    if (average >= 90) return '🌟 Rendimiento excelente';
    if (average >= 75) return '👍 Buen rendimiento';
    if (average >= 60) return '⚠️ Rendimiento moderado';
    return '🔴 Bajo rendimiento';
  }

  calculateSprintPerformance(
    sprints: DashboardSprint[],
  ): PerformanceTrend | null {
    if (!sprints?.length) return null;

    const labels: string[] = [];
    const values: number[] = [];
    for (const sprint of trendSprints(sprints)) {
      const members = sprint.members ?? [];
      const evaluatedMembers = members.filter(
        (member) => member.rating !== 'Arquitecto',
      );

      const average =
        evaluatedMembers.reduce(
          (acc: number, i) => acc + (i.total_final || 0),
          0,
        ) / (evaluatedMembers.length || 1);

      labels.push(sprint.id);
      values.push(Math.round(average * 100) / 100);
    }
    return {
      labels,
      values,
    };
  }
}
