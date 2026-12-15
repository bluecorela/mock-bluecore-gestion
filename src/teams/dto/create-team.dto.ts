import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, type TransformFnParams } from 'class-transformer';
import {
  IsNotEmpty,
  IsString,
  IsUUID,
  MaxLength,
  Validate,
  ValidateIf,
  type ValidationArguments,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
} from 'class-validator';

function trimString({ value }: TransformFnParams): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

@ValidatorConstraint({ name: 'teamProjectSelection' })
class TeamProjectSelection implements ValidatorConstraintInterface {
  validate(_name: unknown, { object }: ValidationArguments): boolean {
    const { projectId, projectName, clientId, clientName } =
      object as CreateTeamDto;
    if (projectId !== undefined) {
      return (
        projectName === undefined &&
        clientId === undefined &&
        clientName === undefined
      );
    }
    return (
      projectName !== undefined &&
      (clientId !== undefined) !== (clientName !== undefined)
    );
  }

  defaultMessage(): string {
    return 'Indica solo projectId o indica projectName con exactamente uno de clientId y clientName';
  }
}

export class CreateTeamDto {
  @ApiProperty({
    description: 'Nombre del equipo',
    example: 'SGB Evolución',
    maxLength: 150,
  })
  @Transform(trimString)
  @IsNotEmpty({ message: 'El nombre del equipo es obligatorio' })
  @IsString({ message: 'El nombre debe ser un texto' })
  @MaxLength(150, {
    message: 'El nombre del equipo admite hasta 150 caracteres',
  })
  @Validate(TeamProjectSelection)
  name: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Proyecto existente. Excluye projectName, clientId y clientName.',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsUUID(undefined, { message: 'projectId debe ser un UUID válido' })
  projectId?: string;

  @ApiPropertyOptional({
    maxLength: 150,
    description:
      'Proyecto nuevo. Requiere exactamente uno de clientId y clientName.',
  })
  @ValidateIf((_, value) => value !== undefined)
  @Transform(trimString)
  @IsString({ message: 'El nombre del proyecto debe ser un texto' })
  @IsNotEmpty({ message: 'El nombre del proyecto es obligatorio' })
  @MaxLength(150, {
    message: 'El nombre del proyecto admite hasta 150 caracteres',
  })
  projectName?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Cliente existente para un proyecto nuevo',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsUUID(undefined, { message: 'clientId debe ser un UUID válido' })
  clientId?: string;

  @ApiPropertyOptional({
    maxLength: 150,
    description: 'Nombre del cliente nuevo o del homónimo activo',
  })
  @ValidateIf((_, value) => value !== undefined)
  @Transform(trimString)
  @IsString({ message: 'El nombre del cliente debe ser un texto' })
  @IsNotEmpty({ message: 'El nombre del cliente es obligatorio' })
  @MaxLength(150, {
    message: 'El nombre del cliente admite hasta 150 caracteres',
  })
  clientName?: string;
}

export class TeamSummaryDto {
  @ApiProperty({ example: 'sgb-evolucion', description: 'Código del equipo' })
  id: string;

  @ApiProperty({ example: 'SGB Evolución' })
  name: string;
}
