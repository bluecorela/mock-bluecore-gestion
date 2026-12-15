import { ApiProperty } from '@nestjs/swagger';
import { TeamSummaryDto } from '../../teams/dto/create-team.dto';
import type { RecordStatus } from '../interfaces/organization.interface';

export class ProjectOverviewDto {
  @ApiProperty({ format: 'uuid' })
  projectId: string;

  @ApiProperty()
  projectName: string;

  @ApiProperty()
  projectCode: string;

  @ApiProperty({ enum: ['planned', 'active'] })
  status: 'planned' | 'active';

  @ApiProperty({ type: [TeamSummaryDto] })
  teams: TeamSummaryDto[];
}

export class ClientProjectsOverviewDto {
  @ApiProperty({ format: 'uuid' })
  clientId: string;

  @ApiProperty()
  clientName: string;

  @ApiProperty()
  clientCode: string;

  @ApiProperty({ enum: ['active', 'inactive'] })
  clientStatus: RecordStatus;

  @ApiProperty({ type: [ProjectOverviewDto] })
  projects: ProjectOverviewDto[];
}
