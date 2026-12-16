import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { SupabaseModule } from '../supabase/supabase.module';
import { SprintsModule } from '../sprints/sprints.module';
import { UserAdminModule } from '../user-admin/user-admin.module';
import { TeamPlanRepository } from './team-plan.repository';
import { TeamPlanService } from './team-plan.service';
import { TeamAdminController } from './team-admin.controller';
import { TeamAdminService } from './team-admin.service';

@Module({
  imports: [AuthModule, SupabaseModule, SprintsModule, UserAdminModule],
  controllers: [TeamAdminController],
  providers: [TeamAdminService, TeamPlanRepository, TeamPlanService],
})
export class TeamAdminModule {}
