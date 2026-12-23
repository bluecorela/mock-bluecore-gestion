import type { TeamLeaders } from '../../organization/interfaces/organization.interface';
import type { SupabaseClient } from '../supabase.client';

type Database = ReturnType<SupabaseClient['getV2Client']>;

export async function readEvaluationCoveragePeriods(
  db: Database,
  from: string | null,
  through: string,
  teamId?: string,
  employeeId?: string,
) {
  const query = db
    .from('team_coverage_assignments')
    .select(
      'id,employee_id,team_id,start_date,end_date,team:teams!team_coverage_assignments_team_id_fkey(code,name)',
    )
    .is('cancelled_at', null)
    .lte('start_date', through)
    .order('start_date');
  if (from) query.gte('end_date', from);
  if (teamId) query.eq('team_id', teamId);
  if (employeeId) query.eq('employee_id', employeeId);
  const { data, error } = await query.returns<
    {
      id: string;
      employee_id: string;
      team_id: string;
      start_date: string;
      end_date: string;
      team: { code: string; name: string };
    }[]
  >();
  if (error) throw error;
  return data ?? [];
}

export async function mapEvaluationCoverages(
  db: Database,
  periods: Awaited<ReturnType<typeof readEvaluationCoveragePeriods>>,
  findLeaders: (teamId: string) => Promise<TeamLeaders>,
) {
  const teamIds = [...new Set(periods.map(({ team_id }) => team_id))];
  const leaders = new Map(
    await Promise.all(
      teamIds.map(
        async (id) => [id, (await findLeaders(id)).architect] as const,
      ),
    ),
  );
  return Promise.all(
    periods.map(async (row) => {
      const { data, error } = await db
        .from('sprint_user_stories')
        .select(
          'id,code,name,status,story_points,sprint:sprints!sprint_user_stories_sprint_id_fkey!inner(id,name,sprint_number)',
        )
        .eq('assigned_employee_id', row.employee_id)
        .eq('sprint.team_id', row.team_id)
        .lte('sprint.start_date', row.end_date)
        .gte('sprint.end_date', row.start_date)
        .neq('status', 'cancelled')
        .order('code')
        .returns<
          {
            id: string;
            code: string;
            name: string;
            status: string;
            story_points: number;
            sprint: { id: string; name: string; sprint_number: number };
          }[]
        >();
      if (error) throw error;
      const architect = leaders.get(row.team_id);
      const stories = (data ?? []).map((story) => ({
        id: story.id,
        code: story.code,
        name: story.name,
        status: story.status,
        points: Number(story.story_points),
        sprint: {
          id: story.sprint.id,
          name: story.sprint.name,
          sprintNumber: story.sprint.sprint_number,
        },
      }));
      const completed = stories.filter((story) => story.status === 'completed');
      return {
        id: row.id,
        employeeId: row.employee_id,
        team: { id: row.team_id, ...row.team },
        startDate: row.start_date,
        endDate: row.end_date,
        architect: architect
          ? { employeeId: architect.id, name: architect.fullName }
          : null,
        assignedStories: stories.length,
        completedStories: completed.length,
        assignedPoints: stories.reduce((sum, story) => sum + story.points, 0),
        completedPoints: completed.reduce(
          (sum, story) => sum + story.points,
          0,
        ),
        stories,
      };
    }),
  );
}
