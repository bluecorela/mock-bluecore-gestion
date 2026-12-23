import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type, type TransformFnParams } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsObject,
  IsString,
  IsUUID,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  assignableRoles,
  type AssignableRole,
} from '../user-admin/user-admin.types';
import type { TeamStatus } from './team-admin.dto';

const optional = () => ValidateIf((_, value) => value !== undefined);
const trim = () =>
  Transform(({ value }: TransformFnParams) =>
    typeof value === 'string' ? value.trim() : value,
  );
const operations = ['team_create', 'team_edit'] as const;
export type TeamOperation = (typeof operations)[number];

class PersonReferenceDto {
  @ApiPropertyOptional()
  @optional()
  @trim()
  @IsEmail({}, { message: 'El correo debe ser válido' })
  @MaxLength(254)
  correo?: string;

  @ApiPropertyOptional({ maxLength: 150 })
  @optional()
  @trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  nombre?: string;
}

class TeamPlanMemberDto extends PersonReferenceDto {
  @ApiPropertyOptional({ enum: assignableRoles })
  @optional()
  @IsIn(assignableRoles, { message: 'Indica un rol asignable' })
  rol?: AssignableRole;

  @ApiPropertyOptional()
  @optional()
  @IsBoolean()
  cambiar_rol?: boolean;

  @ApiPropertyOptional()
  @optional()
  @IsBoolean()
  pasa_definitivo?: boolean;

  @ApiPropertyOptional({ format: 'uuid' })
  @optional()
  @IsUUID()
  equipo_origen_id?: string;

  @ApiPropertyOptional()
  @optional()
  @IsBoolean()
  designar_como_lider?: boolean;

  @ApiPropertyOptional()
  @optional()
  @IsBoolean()
  reemplazar?: boolean;
}

class OutsideMemberDto extends PersonReferenceDto {
  @ApiProperty({ enum: ['quitar', 'mantener'] })
  @IsIn(['quitar', 'mantener'])
  accion: 'quitar' | 'mantener';
}

class TeamPlanProjectDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @optional()
  @IsUUID()
  proyecto_id?: string;

  @ApiPropertyOptional({ maxLength: 150 })
  @optional()
  @trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  nombre?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @optional()
  @IsUUID()
  cliente_id?: string;

  @ApiPropertyOptional({ maxLength: 150 })
  @optional()
  @trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  cliente_nombre?: string;
}

export class TeamPlanInputDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @optional()
  @IsUUID()
  equipo_id?: string;

  @ApiPropertyOptional({ maxLength: 150 })
  @optional()
  @trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  nombre?: string;

  @ApiPropertyOptional({ type: TeamPlanProjectDto })
  @optional()
  @IsObject()
  @ValidateNested()
  @Type(() => TeamPlanProjectDto)
  proyecto?: TeamPlanProjectDto;

  @ApiPropertyOptional({ type: [TeamPlanMemberDto], maxItems: 15 })
  @optional()
  @IsArray()
  @ArrayMaxSize(15)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => TeamPlanMemberDto)
  miembros?: TeamPlanMemberDto[];

  @ApiPropertyOptional({ type: [OutsideMemberDto], maxItems: 15 })
  @optional()
  @IsArray()
  @ArrayMaxSize(15)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => OutsideMemberDto)
  miembros_fuera?: OutsideMemberDto[];

  @ApiPropertyOptional({ enum: ['active', 'inactive'] })
  @optional()
  @IsIn(['active', 'inactive'])
  estado?: TeamStatus;
}

export class TeamPreviewDto {
  @ApiProperty({ enum: operations })
  @IsIn(operations)
  operation: TeamOperation;

  @ApiProperty({ type: TeamPlanInputDto })
  @IsObject()
  @ValidateNested()
  @Type(() => TeamPlanInputDto)
  input: TeamPlanInputDto;
}

export class TeamApplyDto extends TeamPreviewDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(2048)
  confirmationToken: string;
}

export class TeamPreviewRowDto {
  @ApiProperty()
  persona: string;

  @ApiPropertyOptional()
  correo?: string;

  @ApiProperty({ type: [String] })
  cambios: string[];

  @ApiProperty({ type: [String] })
  avisos: string[];

  @ApiProperty({ type: [String] })
  preguntas: string[];

  @ApiProperty({ type: [String] })
  errores: string[];
}

export class TeamPreviewResultDto {
  @ApiProperty()
  resumen: string;

  @ApiProperty({ type: [String] })
  ejemplos: string[];

  @ApiProperty({ type: [String] })
  avisos: string[];

  @ApiProperty({ type: [String] })
  errores: string[];

  @ApiProperty({ type: [TeamPreviewRowDto] })
  filas: TeamPreviewRowDto[];

  @ApiProperty({ type: String, nullable: true })
  confirmationToken: string | null;

  @ApiProperty({ type: String, nullable: true })
  expiresAt: string | null;
}

class TeamApplyRowDto {
  @ApiProperty()
  persona: string;

  @ApiPropertyOptional()
  correo?: string;

  @ApiProperty({ type: [String] })
  aplicados: string[];

  @ApiProperty({ type: [String] })
  avisos: string[];

  @ApiPropertyOptional()
  error?: string;

  @ApiPropertyOptional()
  reintentar?: string;
}

export class TeamApplyResultDto {
  @ApiProperty({ format: 'uuid' })
  equipo_id: string;

  @ApiProperty()
  resumen: string;

  @ApiProperty({ type: [TeamApplyRowDto] })
  filas: TeamApplyRowDto[];
}
