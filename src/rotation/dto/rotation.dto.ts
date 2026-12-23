import { IsString, IsNotEmpty } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class RotatePersonnelDto {
  @ApiProperty({
    description: 'ID del personal a rotar',
    example: 'person-123',
  })
  @IsString()
  @IsNotEmpty()
  personnelId: string;

  @ApiProperty({ description: 'ID del equipo destino', example: 'team-456' })
  @IsString()
  @IsNotEmpty()
  destinationTeamId: string;

  @ApiProperty({ description: 'ID del equipo origen', example: 'team-789' })
  @IsString()
  @IsNotEmpty()
  sourceTeamId: string;
}
