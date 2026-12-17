import type {
  LedTeam,
  TeamLeaderRole,
} from '../organization/interfaces/organization.interface';
import { ApiError } from './internal-api';

export function assertMcpTeamAccess(
  ledTeams: readonly LedTeam[] | null,
  teamId: string,
  role?: TeamLeaderRole,
  message?: string,
): void {
  if (
    ledTeams &&
    !ledTeams.some(
      (team) =>
        team.id.toLowerCase() === teamId.toLowerCase() &&
        (!role || team.role === role),
    )
  ) {
    throw new ApiError(
      403,
      message ??
        (role === 'ARCHITECT'
          ? 'Solo el Arquitecto del equipo puede crear sprints'
          : 'No tienes acceso a este equipo'),
    );
  }
}
