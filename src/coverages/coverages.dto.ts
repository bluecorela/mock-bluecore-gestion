import { Type } from 'class-transformer';
import {
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  ValidateNested,
  ValidateIf,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';

function DateOnly() {
  return function (target: object, key: string) {
    ApiProperty({ type: String, format: 'date' })(target, key);
    Matches(/^(?!0000)\d{4}-\d{2}-\d{2}$/)(target, key);
    IsDateString({ strict: true })(target, key);
  };
}

export class CoverageTeamQuery {
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Obligatorio para usuarios que no son Admin',
  })
  @IsOptional()
  @IsUUID()
  teamId?: string;
}

export class CoverageOptionsQuery {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  teamId: string;

  @DateOnly()
  from: string;

  @DateOnly()
  to: string;

  @ApiPropertyOptional({ enum: ['true'] })
  @IsOptional()
  @IsIn(['true'])
  forPlanning?: 'true';
}

export class CoverageDatesDto {
  @DateOnly()
  startDate: string;

  @DateOnly()
  endDate: string;
}

export class CoverageInputDto extends CoverageDatesDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  teamId: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  employeeId: string;
}

export class PlanCoverageDto {
  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  absenceId?: string | null;

  @ApiProperty({ type: [CoverageInputDto] })
  @IsArray()
  @ArrayNotEmpty()
  @ValidateNested({ each: true })
  @Type(() => CoverageInputDto)
  coverages: CoverageInputDto[];
}

export class RegisterAbsenceDto extends CoverageDatesDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  employeeId: string;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  teamId?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @IsString()
  reason?: string | null;

  @ApiPropertyOptional({ type: [CoverageInputDto] })
  @ValidateIf((_object, value) => value !== undefined)
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CoverageInputDto)
  coverages?: CoverageInputDto[];
}

export class EndCoverageDto {
  @DateOnly()
  lastDay: string;
}

export class EndAbsenceDto extends EndCoverageDto {
  @ApiPropertyOptional({ default: false })
  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  keepCoverages?: boolean;
}

export class CoverageResponseDto extends CoverageInputDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  absenceId: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  cancelledAt: string | null;

  @ApiProperty({ enum: ['planned', 'active', 'completed', 'cancelled'] })
  status: string;
}

export class AbsenceResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ format: 'uuid' })
  employeeId: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  teamId: string | null;

  @ApiProperty({ type: String, format: 'date', nullable: true })
  startDate: string | null;

  @ApiProperty({ type: String, format: 'date', nullable: true })
  endDate: string | null;

  @ApiProperty({ type: String, nullable: true })
  reason: string | null;

  @ApiProperty({ enum: ['planned', 'active', 'completed', 'cancelled'] })
  status: string;
}

export class CoverageListItemDto extends CoverageResponseDto {
  @ApiProperty()
  employeeName: string;

  @ApiProperty()
  teamName: string;
}

export class CoverageWarningDto {
  @ApiProperty() teamId: string;
  @ApiProperty() sprintId: string;
  @ApiProperty() sprintName: string;
  @ApiProperty() storyId: string;
  @ApiProperty() storyCode: string;
  @ApiProperty() storyName: string;
  @ApiProperty() employeeId: string;
  @ApiProperty() employeeName: string;
  @ApiProperty({ type: String, format: 'date', nullable: true })
  coverageUntil: string | null;

  @ApiProperty({ enum: ['ended', 'cancelled', 'outside_sprint'] })
  reason: 'ended' | 'cancelled' | 'outside_sprint';
}

export class CoverageListDto {
  @ApiProperty({ type: [CoverageListItemDto] })
  coverages: CoverageListItemDto[];

  @ApiProperty({ type: [CoverageWarningDto] })
  warnings: CoverageWarningDto[];
}

export class AbsenceListItemDto extends AbsenceResponseDto {
  @ApiProperty({ type: String, nullable: true })
  teamName: string | null;

  @ApiProperty()
  employeeName: string;
}

export class OpenVacationDto extends OmitType(AbsenceResponseDto, [
  'reason',
] as const) {
  @ApiProperty()
  employeeName: string;
}

export class CoveragePersonDto {
  @ApiProperty() id: string;
  @ApiProperty() name: string;
  @ApiPropertyOptional({ type: String, nullable: true })
  email?: string | null;
}

export class PoolOptionDto extends CoveragePersonDto {
  @ApiProperty() available: boolean;
  @ApiProperty({
    enum: ['MEMBER_ON_VACATION', 'COVERAGE_OVERLAP'],
    nullable: true,
  })
  reason: string | null;
}

export class CoverageOptionsDto {
  @ApiProperty()
  teamName: string;

  @ApiProperty({ type: [PoolOptionDto] })
  pool: PoolOptionDto[];

  @ApiPropertyOptional({ type: [CoveragePersonDto] })
  members?: CoveragePersonDto[];

  @ApiProperty({ type: [OpenVacationDto] })
  absences: OpenVacationDto[];
}
