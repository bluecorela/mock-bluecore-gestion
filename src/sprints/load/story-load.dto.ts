import { OmitType, PartialType } from '@nestjs/mapped-types';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  Equals,
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

function requireNewStoryField(row: StoryLoadItemDto, value: unknown) {
  return (
    value !== undefined || !(row.code || row.externalKey || row.externalSource)
  );
}

export class StoryLoadItemDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  )
  @IsOptional()
  @IsString()
  @MaxLength(60)
  code?: string;

  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @ValidateIf((_, value) => value !== undefined)
  @IsIn(['jira', 'azure'])
  externalSource?: 'jira' | 'azure';

  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @Matches(/^\S+$/)
  @MaxLength(60)
  externalKey?: string;

  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  )
  @IsOptional()
  @IsString()
  @MaxLength(180)
  assigneeName?: string;

  @ValidateIf((_, value) => value !== undefined)
  @Equals(true)
  withoutAssignee?: true;

  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @ValidateIf(requireNewStoryField)
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  name?: string;

  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  )
  @IsOptional()
  @IsString()
  @MaxLength(50000)
  description?: string;

  @ValidateIf(requireNewStoryField)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(99999999)
  storyPoints?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(99999999)
  estimatedWorkDays?: number;

  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  )
  @IsOptional()
  @IsEmail()
  assigneeEmail?: string;

  @IsOptional()
  @IsIn(['planned', 'in_progress', 'blocked', 'completed'])
  status?: 'planned' | 'in_progress' | 'blocked' | 'completed';
}

export class StoryLoadDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => StoryLoadItemDto)
  stories: StoryLoadItemDto[];

  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  overwrite?: boolean;

  @IsOptional()
  @IsString()
  confirmationToken?: string;
}

export class UpdateStoryByCodeDto extends PartialType(
  OmitType(StoryLoadItemDto, ['code'] as const),
  { skipNullProperties: false },
) {
  @IsOptional()
  @IsString()
  confirmationToken?: string;
}
