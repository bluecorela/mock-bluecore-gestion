export type SprintStatus =
  | 'planned'
  | 'in_progress'
  | 'completed'
  | 'cancelled';

export interface Sprint {
  id: string;
  teamId: string;
  projectId: string;
  sprintNumber: number;
  displayNumber: number;
  name: string;
  objective: string | null;
  status: SprintStatus;
  startDate: string;
  endDate: string;
  committedPoints: number;
  completedPoints: number;
  closedScopePoints: number | null;
  wipStories: number;
  scrumMasterId: string | null;
  architectId: string | null;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
}
