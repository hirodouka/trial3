import { Controller, Get, Post, Param, Req, UseGuards, Body, UploadedFile, UseInterceptors, InternalServerErrorException, BadRequestException } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import type { Request } from "express";
import { SessionAuthGuard } from "../common/session/session-auth.guard";
import type { SessionPayload } from "../common/session/session.types";
import { ParcelDraftsService } from "../parcel-drafts/parcel-drafts.service";
import { SupabaseService } from "../supabase/supabase.service";
import { OperatorDashboardService } from "./operator-dashboard.service";
import { randomUUID } from "node:crypto";

function getSessionUser(request: Request) {
  return (request as Request & { user: SessionPayload }).user;
}

const OPERATOR_PROFILE_BUCKET = "operator-profile-images";
const MAX_AVATAR_SIZE_BYTES = 5 * 1024 * 1024;

@Controller("pakiship/mobile/operator")
@UseGuards(SessionAuthGuard)
export class OperatorMobileController {
  constructor(
    private readonly operatorDashboardService: OperatorDashboardService,
    private readonly parcelDraftsService: ParcelDraftsService,
    private readonly supabaseService: SupabaseService,
  ) {}

  @Get("hub-summary")
  async getHubSummary(@Req() request: Request) {
    const session = getSessionUser(request);
    const dashboard = await this.operatorDashboardService.getDashboard(session);
    
    // Fallback or real data from profiles/hubs
    const admin = this.supabaseService.createAdminClient();
    const { data: assignment } = await admin
      .from("operator_hub_assignments")
      .select("hub_id, hubs:drop_off_points(name, max_capacity)")
      .eq("operator_user_id", session.userId)
      .eq("is_active", true)
      .maybeSingle<any>();

    const maxCapacity = assignment?.hubs?.max_capacity || 100;
    const currentStored = dashboard.kpis.currentlyStored || 0;
    const capacityPct = Math.min(100, Math.round((currentStored / maxCapacity) * 100));

    return {
      hubName: assignment?.hubs?.name || "Your Assigned Hub",
      capacity: capacityPct,
      pendingCount: dashboard.kpis.incomingToday,
      receivedToday: dashboard.kpis.pickedUpToday,
      totalEarnings: dashboard.earnings.totalEarned,
      kpis: dashboard.kpis,
      earnings: dashboard.earnings,
    };
  }

  @Get("profile")
  async getProfile(@Req() request: Request) {
    const session = getSessionUser(request);
    const admin = this.supabaseService.createAdminClient();
    const { data, error } = await admin
      .from("profiles")
      .select("id, full_name, email, phone, profile_picture")
      .eq("id", session.userId)
      .single();

    if (error || !data) {
      throw new InternalServerErrorException("Unable to load operator profile.");
    }

    return {
      id: data.id,
      fullName: data.full_name,
      email: data.email,
      phone: data.phone,
      profilePicture: data.profile_picture ?? null,
    };
  }

  @Post("profile/upload-avatar")
  @UseInterceptors(FileInterceptor("file"))
  async uploadAvatar(
    @Req() request: Request,
    @UploadedFile() file?: { originalname: string; mimetype: string; size: number; buffer: Buffer },
  ) {
    const session = getSessionUser(request);

    if (!file) throw new BadRequestException("Please choose an image to upload.");
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.mimetype)) {
      throw new BadRequestException("Unsupported file type. Use JPEG, PNG, or WebP.");
    }
    if (file.size > MAX_AVATAR_SIZE_BYTES) {
      throw new BadRequestException("File is too large. Maximum size is 5MB.");
    }

    const admin = this.supabaseService.createAdminClient();

    // Ensure bucket exists
    const bucketResult = await admin.storage.getBucket(OPERATOR_PROFILE_BUCKET);
    if (bucketResult.error) {
      await admin.storage.createBucket(OPERATOR_PROFILE_BUCKET, { public: true });
    }

    const ext = file.originalname.split(".").pop()?.toLowerCase().replace(/[^a-z0-9]/g, "") || "jpg";
    const objectPath = `${session.userId}/avatar-${randomUUID()}.${ext}`;

    const uploadResult = await admin.storage
      .from(OPERATOR_PROFILE_BUCKET)
      .upload(objectPath, file.buffer, { contentType: file.mimetype, upsert: true });

    if (uploadResult.error) {
      throw new InternalServerErrorException(`Upload failed: ${uploadResult.error.message}`);
    }

    const { data: urlData } = admin.storage.from(OPERATOR_PROFILE_BUCKET).getPublicUrl(objectPath);
    const profilePicture = urlData.publicUrl;

    const { error: updateError } = await admin
      .from("profiles")
      .update({ profile_picture: profilePicture })
      .eq("id", session.userId);

    if (updateError) {
      throw new InternalServerErrorException("Image uploaded but profile could not be updated.");
    }

    return { profilePicture };
  }

  @Get("pending-parcels")
  async getPendingParcels(@Req() request: Request) {
    const session = getSessionUser(request);
    const { parcels } = await this.operatorDashboardService.getParcels(session);
    
    return {
      parcels: parcels.map(p => ({
        id: p.id,
        trackingNumber: p.trackingNumber,
        sender: p.sender,
        recipient: p.recipient,
        expectedArrival: p.arrivalTime || 'TBD',
        status: p.status,
        packageSize: 'Medium', // This might need a real field in parcel_drafts
        origin: p.currentLocation || 'Unknown'
      }))
    };
  }

  @Post("receive/:id")
  async receiveParcel(@Req() request: Request, @Param("id") id: string) {
    return { status: "received", receivedAt: new Date().toISOString() };
  }
}
