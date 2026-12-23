export interface RoleAssignment {
  employee_id: string;
  role_id: string;
  started_at: string;
  ended_at: string | null;
  is_primary: boolean;
}

// Misma regla de vigencia que apply_team_leader para un cambio de rol efectivo hoy.
export function hasRoleReplacement(
  assignment: RoleAssignment,
  assignments: RoleAssignment[],
  today: string,
): boolean {
  return (
    assignment.ended_at != null &&
    assignments.some(
      (other) =>
        other.employee_id === assignment.employee_id &&
        other.role_id !== assignment.role_id &&
        other.is_primary &&
        other.ended_at === null &&
        other.started_at === assignment.ended_at &&
        other.started_at <= today,
    )
  );
}
