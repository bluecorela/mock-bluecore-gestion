import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsNotEmpty,
  IsString,
  IsObject,
  IsNumber,
  IsInt,
  IsUUID,
  Min,
  IsNotEmptyObject,
  IsOptional,
  IsBoolean,
  ValidateIf,
} from 'class-validator';

export class QuestionAnswerDto {
  @ApiProperty({ description: 'Puntaje de la pregunta', example: 4 })
  @IsNumber()
  @IsNotEmpty()
  score: number;

  @ApiProperty({
    description: 'Comentario de la pregunta',
    example: 'Buen desempeño',
    required: false,
  })
  @IsString()
  @IsOptional()
  comment?: string;
}

export class PerformanceEvaluationAnswersDto {
  @ApiProperty({
    description: 'UUID del ciclo de referencia que vio el usuario',
    format: 'uuid',
  })
  @IsUUID()
  cycleId: string;

  @ApiProperty({
    description: 'Periodo de evaluación',
    example: 'Performance Anual',
  })
  @IsString()
  @IsNotEmpty()
  period: string;

  @ApiProperty({
    description: 'Respuestas a las preguntas',
    type: 'object',
    additionalProperties: true,
  })
  @IsObject()
  @IsNotEmptyObject()
  answers: { [key: string]: QuestionAnswerDto };

  @ApiProperty({
    description: 'Logros destacados',
    example: 'Completó todos los sprints',
  })
  @IsString()
  @IsNotEmpty()
  achievements: string;

  @ApiProperty({
    description: 'Observaciones adicionales',
    example: 'Excelente actitud',
  })
  @IsString()
  @IsNotEmpty()
  additionalObservations: string;

  @ApiProperty({ description: 'Potencial de crecimiento', example: 'Alto' })
  @IsString()
  @IsNotEmpty()
  growthPotential: string;

  @ApiProperty({ description: 'Confirma retroalimentación', example: true })
  @IsBoolean()
  @IsNotEmpty()
  feedbackConfirmed: boolean;

  @ApiProperty({
    description: 'Número de evaluación (1, 2, etc.)',
    example: 1,
    required: false,
  })
  @IsInt()
  @Min(1)
  @IsOptional()
  evaluationNumber?: number;
}

export class CreatePerformanceEvaluationDto extends PerformanceEvaluationAnswersDto {
  @ApiProperty({ description: 'ID del equipo', example: 'sgb-evolucion' })
  @IsString()
  @IsNotEmpty()
  teamId: string;

  @ApiProperty({ description: 'Nombre del evaluador', example: 'Luis Salgado' })
  @IsString()
  @IsNotEmpty()
  evaluatorName: string;

  @ApiProperty({
    description: 'Nombre del ingeniero evaluado',
    example: 'Juan Pérez',
  })
  @IsString()
  @IsNotEmpty()
  engineerName: string;
}

export class CreateCoverageEvaluationDto extends PerformanceEvaluationAnswersDto {
  @ApiProperty({ description: 'UUID del reemplazo' })
  @IsUUID()
  employeeId: string;
}

export class CoverageEvaluationQueryDto {
  @ApiProperty({ description: 'UUID del equipo destino' })
  @IsUUID()
  teamId: string;
}

export class EnablePerformanceDto {
  @ApiPropertyOptional({
    description:
      'UUID del ciclo de referencia. Obligatorio si confirmNew es true.',
    format: 'uuid',
  })
  @ValidateIf(
    (body: EnablePerformanceDto, value) =>
      body.confirmNew === true || value !== undefined,
  )
  @IsUUID()
  cycleId?: string;

  @ApiProperty({ description: 'Código del equipo', example: 'sgb-evolucion' })
  @IsString()
  @IsNotEmpty()
  teamId: string;

  @ApiProperty({
    description: 'Confirmar una nueva habilitación',
    required: false,
  })
  @IsOptional()
  @IsBoolean()
  confirmNew?: boolean;
}
