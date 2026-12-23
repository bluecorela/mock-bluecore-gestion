import { Type } from 'class-transformer';
import { StoryLoadItemDto } from '../load/story-load.dto';
import { MAX_SPRINT_DISPLAY_NUMBER } from '../sprint-number';
import {
  IntersectionType,
  OmitType,
  PartialType,
  PickType,
} from '@nestjs/mapped-types';
import {
  IsArray,
  ArrayMinSize,
  ArrayMaxSize,
  ValidateNested,
  ValidateIf,
  IsDateString,
  IsNumber,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  Max,
} from 'class-validator';

export class SprintConfigurationDto {
  @IsUUID()
  projectId!: string;

  // shortcut: front viejo manda name; quitar cuando el front nuevo esté en prod
  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;

  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsInt({ message: 'El número de sprint debe ser un entero' })
  @Min(1, { message: 'El número de sprint debe ser mayor que cero' })
  @Max(MAX_SPRINT_DISPLAY_NUMBER, {
    message: `El número de sprint no puede superar ${MAX_SPRINT_DISPLAY_NUMBER}`,
  })
  displayNumber?: number;

  @IsDateString()
  startDate!: string;

  @IsDateString()
  endDate!: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  committedPoints?: number;

  @IsOptional()
  @IsString()
  objective?: string;
}

export class CreateSprintDto extends SprintConfigurationDto {
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(200)
  userStoryCount?: number;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => StoryLoadItemDto)
  stories?: StoryLoadItemDto[];

  @IsOptional()
  @IsString()
  confirmationToken?: string;
}

export class PreviewSprintDto extends OmitType(CreateSprintDto, [
  'confirmationToken',
] as const) {}

export class UpdateSprintDto extends IntersectionType(
  PartialType(OmitType(SprintConfigurationDto, ['displayNumber'] as const)),
  PickType(SprintConfigurationDto, ['displayNumber'] as const),
) {}
