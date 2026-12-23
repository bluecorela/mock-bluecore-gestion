import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { LEADERSHIP_ROLES, type LeadershipRole } from '../leadership.types';

export class LeadershipOptionsQueryDto {
  @ApiProperty({ enum: LEADERSHIP_ROLES })
  @IsIn(LEADERSHIP_ROLES, {
    message: 'El rol debe ser Arquitecto o Scrum Master',
  })
  role!: LeadershipRole;

  @ApiPropertyOptional({
    description: 'Código del equipo que se añadirá al guardar',
  })
  @IsOptional()
  @IsString({ message: 'includeTeam debe ser un código de equipo' })
  @IsNotEmpty({ message: 'El código de equipo no puede estar vacío' })
  includeTeam?: string;
}
