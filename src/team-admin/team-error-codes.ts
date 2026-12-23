import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

const teamErrorCodes = {
  TEAM_NOT_FOUND: 404,
  TEAM_NAME_TAKEN: 409,
  SAME_TEAM: 409,
  TEAM_IS_POOL: 409,
  TEAM_HAS_OPEN_SPRINT: 409,
  TEAM_HAS_MEMBERS: 409,
  TEAM_INACTIVE: 409,
  MEMBERSHIP_CHANGED: 409,
  MEMBER_HAS_ACTIVE_STORIES: 409,
  MEMBER_ON_VACATION: 409,
  PERSON_IS_LEADER: 409,
  EMPLOYEE_NOT_FOUND: 404,
  MEMBER_NOT_FOUND: 404,
} as const;

export function teamExceptionFromSupabase(error: unknown) {
  if (
    !error ||
    typeof error !== 'object' ||
    !('code' in error) ||
    !('message' in error) ||
    typeof error.message !== 'string'
  )
    return undefined;

  if (error.code === 'PT400')
    return new BadRequestException({
      code: 'PT400',
      message: error.message,
      statusCode: 400,
    });

  if (error.code === '40001')
    return new ConflictException({
      code: error.code,
      message: error.message,
      statusCode: 409,
    });

  if (
    error.code !== 'P0001' ||
    !('details' in error) ||
    typeof error.details !== 'string' ||
    !Object.prototype.hasOwnProperty.call(teamErrorCodes, error.details)
  )
    return undefined;

  const code = error.details as keyof typeof teamErrorCodes;
  const statusCode = teamErrorCodes[code];
  const Exception = statusCode === 404 ? NotFoundException : ConflictException;
  return new Exception({ code, message: error.message, statusCode });
}
