import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsOptional,
  IsObject,
  IsString,
  MinLength,
  IsUUID,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { AUTH_ROLES, type AuthRole } from '../auth.constants';

import type { LeadershipSelection } from '../leadership.types';

export class DesignateLeaderDto implements LeadershipSelection {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('all', { message: 'El equipo de la designación debe ser un UUID' })
  teamId!: string;

  @ApiProperty()
  @IsBoolean({ message: 'replace debe ser booleano' })
  replace!: boolean;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  @ValidateIf((_, value) => value !== null)
  @IsUUID('all', { message: 'expectedLeaderId debe ser un UUID o null' })
  expectedLeaderId!: string | null;
}

export class UpdateAuthUserDto {
  @ApiPropertyOptional({ type: DesignateLeaderDto })
  @ValidateIf((_, value) => value !== undefined)
  @IsObject({ message: 'designate debe ser un objeto' })
  @ValidateNested()
  @Type(() => DesignateLeaderDto)
  designate?: DesignateLeaderDto;

  @ApiPropertyOptional({
    description: 'Nombre del usuario',
    example: 'Juan Pérez',
  })
  @IsOptional()
  @IsString()
  name?: string;

  @ApiPropertyOptional({
    description: 'Correo electrónico',
    example: 'juan@example.com',
  })
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiPropertyOptional({
    description: 'Nueva contraseña',
    example: 'Cambiar123!',
    minLength: 8,
  })
  @IsOptional()
  @IsString()
  @MinLength(8)
  password?: string;

  @ApiPropertyOptional({
    description: 'Rol del usuario',
    enum: [...AUTH_ROLES],
    example: 'Ingeniero de Software',
  })
  @IsOptional()
  @IsString()
  @IsIn([...AUTH_ROLES])
  role?: AuthRole;

  @ApiPropertyOptional({
    description: 'ID del equipo. Enviar null para quitar equipo.',
    example: 'sgb-evolucion',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  teamId?: string | null;

  @ApiPropertyOptional({
    description: 'Estado del usuario',
    enum: ['activo', 'inactivo'],
    example: 'activo',
  })
  @IsOptional()
  @IsString()
  @IsIn(['activo', 'inactivo'])
  status?: 'activo' | 'inactivo';

  @ApiPropertyOptional({
    description:
      'Confirmar automáticamente el correo si se cambia en Supabase Auth',
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  emailConfirm?: boolean;

  @ApiPropertyOptional({
    description:
      'Enviar correo con contraseña temporal si se actualiza la contraseña',
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  sendPasswordEmail?: boolean;
}
