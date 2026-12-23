import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsNotEmpty, IsString, MaxLength } from 'class-validator';

const statuses = ['active', 'inactive'] as const;
export type TeamStatus = (typeof statuses)[number];

export class TeamStatusDto {
  @ApiProperty({ enum: statuses })
  @IsIn(statuses, { message: 'El estado debe ser active o inactive' })
  status: TeamStatus;
}

export class RenameTeamDto {
  @ApiProperty({ maxLength: 150, example: 'SGB Evolución' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: 'El nombre debe ser un texto' })
  @IsNotEmpty({ message: 'El nombre del equipo es obligatorio' })
  @MaxLength(150, {
    message: 'El nombre del equipo admite hasta 150 caracteres',
  })
  name: string;
}

export class AdminTeamSummaryDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  code: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ enum: statuses })
  status: TeamStatus;
}

class TeamPersonDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  name: string;
}

class AdminTeamMemberDto extends TeamPersonDto {
  @ApiProperty()
  isMember: boolean;

  @ApiProperty({ type: String, nullable: true })
  role: string | null;

  @ApiProperty({ enum: ['Arquitecto', 'Scrum Master'], nullable: true })
  leaderRole: 'Arquitecto' | 'Scrum Master' | null;

  @ApiProperty()
  onVacation: boolean;

  @ApiProperty()
  covering: boolean;
}

export class AdminTeamDto extends AdminTeamSummaryDto {
  @ApiProperty()
  isPool: boolean;

  @ApiProperty({ type: [AdminTeamMemberDto] })
  members: AdminTeamMemberDto[];
}

export class SetTeamStatusResultDto extends AdminTeamSummaryDto {
  @ApiProperty({ type: [TeamPersonDto] })
  movedToPool: TeamPersonDto[];
}

export class RemoveMemberResultDto {
  @ApiProperty({ format: 'uuid' })
  employeeId: string;

  @ApiProperty()
  movedToPool: boolean;
}

export class TeamErrorDto {
  @ApiProperty()
  code: string;

  @ApiProperty()
  message: string;

  @ApiProperty()
  statusCode: number;
}
