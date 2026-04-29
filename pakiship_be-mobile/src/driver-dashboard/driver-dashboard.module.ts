import { Module } from "@nestjs/common";
import { SupabaseModule } from "../supabase/supabase.module";
import { DriverDashboardController } from "./driver-dashboard.controller";
import { DriverDashboardService } from "./driver-dashboard.service";

@Module({
  imports: [SupabaseModule],
  controllers: [DriverDashboardController],
  providers: [DriverDashboardService],
})
export class DriverDashboardModule {}
