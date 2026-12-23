import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { OrganizationModule } from '../organization/organization.module';
import {
  AbsencesController,
  CoveragesController,
} from './coverages.controller';
import { CoveragesService } from './coverages.service';

@Module({
  imports: [OrganizationModule, AuthModule],
  controllers: [CoveragesController, AbsencesController],
  providers: [CoveragesService],
})
export class CoveragesModule {}
