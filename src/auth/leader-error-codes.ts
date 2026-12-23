import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

const leaderErrorCodes = {
  PERSON_IS_LEADER: 409,
  ROLE_CHANGED: 409,
  PROFILE_CHANGED: 409,
  LEADER_CHANGED: 409,
  LEADER_IS_ADMIN: 409,
  TEAM_WITHOUT_PROJECT: 409,
  TEAM_NOT_MEMBER: 400,
  INVALID_DESIGNATION: 400,
  INVALID_ROLE: 400,
  TEAM_REQUIRED: 400,
  EMPLOYEE_NOT_FOUND: 404,
} as const;

export function leaderExceptionFromSupabase(error: {
  code: string;
  details: string;
  message: string;
}) {
  if (
    error.code !== 'P0001' ||
    !Object.prototype.hasOwnProperty.call(leaderErrorCodes, error.details)
  )
    return undefined;

  const code = error.details as keyof typeof leaderErrorCodes;
  const statusCode = leaderErrorCodes[code];
  const Exception = {
    400: BadRequestException,
    404: NotFoundException,
    409: ConflictException,
  }[statusCode];
  return new Exception({ code, message: error.message, statusCode });
}
