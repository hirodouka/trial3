import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from "@nestjs/common";
import type { SessionPayload } from "../common/session/session.types";
import { SupabaseService } from "../supabase/supabase.service";

type JobStatus = "available" | "in-progress" | "completed";
type ParcelStatus = "picked-up" | "out-for-delivery" | "delivered" | null;

type DriverJobRow = {
  id: string;
  job_number: string;
  pickup_address: string;
  dropoff_address: string;
  distance_text: string | null;
  earnings_amount: number | string | null;
  status: JobStatus;
  parcel_status: ParcelStatus;
  customer_name: string;
  package_size: "Small" | "Medium" | "Large";
  time_limit_text: string | null;
  customer_phone: string | null;
  package_description: string | null;
  special_instructions: string | null;
  rating: number | string | null;
  parcel_draft_id: string | null;
  driver_user_id: string | null;
  accepted_at: string | null;
  picked_up_at: string | null;
  delivered_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
};

type DriverSessionRow = {
  driver_user_id: string;
  is_online: boolean;
  current_session_started_at: string | null;
  accumulated_online_seconds: number | null;
  last_seen_at: string | null;
};

const VALID_PARCEL_STATUSES = new Set<Exclude<ParcelStatus, null>>([
  "picked-up",
  "out-for-delivery",
  "delivered",
]);
const PH_TIMEZONE_OFFSET_HOURS = 8;

function startOfPhilippineDay(now = new Date()) {
  const shifted = new Date(now.getTime() + PH_TIMEZONE_OFFSET_HOURS * 60 * 60 * 1000);
  shifted.setUTCHours(0, 0, 0, 0);
  return new Date(shifted.getTime() - PH_TIMEZONE_OFFSET_HOURS * 60 * 60 * 1000);
}

function asNumber(value: number | string | null | undefined) {
  const number = Number(value ?? 0);
  return Number.isFinite(number) ? number : 0;
}

function formatCurrency(value: number) {
  return new Intl.NumberFormat("en-PH", {
    style: "currency",
    currency: "PHP",
    maximumFractionDigits: 0,
  }).format(value);
}

function computeOnlineSeconds(session: DriverSessionRow | null, now = new Date()) {
  if (!session) return 0;

  const baseSeconds = Math.max(0, session.accumulated_online_seconds ?? 0);
  if (!session.is_online || !session.current_session_started_at) {
    return baseSeconds;
  }

  const sessionStart = new Date(session.current_session_started_at);
  if (Number.isNaN(sessionStart.getTime())) {
    return baseSeconds;
  }

  const liveSeconds = Math.max(0, Math.floor((now.getTime() - sessionStart.getTime()) / 1000));
  return baseSeconds + liveSeconds;
}

function mapJob(row: DriverJobRow) {
  const earningsAmount = asNumber(row.earnings_amount);
  return {
    id: row.id,
    jobNumber: row.job_number,
    pickup: row.pickup_address,
    dropoff: row.dropoff_address,
    distance: row.distance_text || "TBD",
    earningsAmount,
    earnings: formatCurrency(earningsAmount),
    status: row.status,
    parcelStatus: row.parcel_status,
    customerName: row.customer_name,
    packageSize: row.package_size,
    timeLimit: row.time_limit_text || undefined,
    customerPhone: row.customer_phone || undefined,
    packageDescription: row.package_description || undefined,
    specialInstructions: row.special_instructions || undefined,
    rating: row.rating === null ? null : asNumber(row.rating),
    parcelDraftId: row.parcel_draft_id,
    acceptedAt: row.accepted_at,
    pickedUpAt: row.picked_up_at,
    deliveredAt: row.delivered_at,
    completedAt: row.completed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

@Injectable()
export class DriverDashboardService {
  constructor(private readonly supabaseService: SupabaseService) {}

  private assertDriver(session: SessionPayload) {
    if (session.role !== "driver") {
      throw new ForbiddenException("Only drivers can access this dashboard.");
    }
  }

  private async ensureDriverSession(driverUserId: string) {
    const admin = this.supabaseService.createAdminClient();
    const existing = await admin
      .from("driver_sessions")
      .select(
        "driver_user_id, is_online, current_session_started_at, accumulated_online_seconds, last_seen_at",
      )
      .eq("driver_user_id", driverUserId)
      .maybeSingle<DriverSessionRow>();

    if (existing.error) {
      throw new InternalServerErrorException("Unable to load driver session details.");
    }

    if (existing.data) {
      return existing.data;
    }

    const inserted = await admin
      .from("driver_sessions")
      .insert({
        driver_user_id: driverUserId,
        is_online: false,
        accumulated_online_seconds: 0,
        last_seen_at: new Date().toISOString(),
      })
      .select(
        "driver_user_id, is_online, current_session_started_at, accumulated_online_seconds, last_seen_at",
      )
      .single<DriverSessionRow>();

    if (inserted.error || !inserted.data) {
      throw new InternalServerErrorException("Unable to initialize driver session details.");
    }

    return inserted.data;
  }

  private async listDashboardJobs(driverUserId: string) {
    const admin = this.supabaseService.createAdminClient();
    const [availableResult, assignedResult] = await Promise.all([
      admin
        .from("driver_jobs")
        .select("*")
        .eq("status", "available")
        .is("driver_user_id", null)
        .order("created_at", { ascending: false })
        .limit(25),
      admin
        .from("driver_jobs")
        .select("*")
        .eq("driver_user_id", driverUserId)
        .in("status", ["in-progress", "completed"])
        .order("updated_at", { ascending: false })
        .limit(50),
    ]);

    if (availableResult.error || assignedResult.error) {
      throw new InternalServerErrorException("Unable to load driver jobs.");
    }

    return [
      ...((availableResult.data ?? []) as DriverJobRow[]),
      ...((assignedResult.data ?? []) as DriverJobRow[]),
    ];
  }

  private async loadDriverMetrics(driverUserId: string, now: Date) {
    const admin = this.supabaseService.createAdminClient();
    const dayStart = startOfPhilippineDay(now).toISOString();

    const [completedTodayResult, deliveriesTodayResult, ratingsResult] = await Promise.all([
      admin
        .from("driver_jobs")
        .select("earnings_amount")
        .eq("driver_user_id", driverUserId)
        .eq("status", "completed")
        .gte("completed_at", dayStart),
      admin
        .from("driver_jobs")
        .select("id", { count: "exact", head: true })
        .eq("driver_user_id", driverUserId)
        .or(`accepted_at.gte.${dayStart},completed_at.gte.${dayStart}`),
      admin
        .from("driver_jobs")
        .select("rating")
        .eq("driver_user_id", driverUserId)
        .eq("status", "completed")
        .not("rating", "is", null),
    ]);

    if (
      completedTodayResult.error ||
      deliveriesTodayResult.error ||
      ratingsResult.error
    ) {
      throw new InternalServerErrorException("Unable to load driver metrics.");
    }

    const earnings = (completedTodayResult.data ?? []).reduce((total, row) => {
      return total + asNumber((row as { earnings_amount?: number | string | null }).earnings_amount);
    }, 0);

    const ratingValues = (ratingsResult.data ?? [])
      .map((row) => asNumber((row as { rating?: number | string | null }).rating))
      .filter((value) => value > 0);

    const ratingAverage =
      ratingValues.length > 0
        ? ratingValues.reduce((sum, value) => sum + value, 0) / ratingValues.length
        : null;

    return {
      todaysEarnings: earnings,
      deliveriesToday: deliveriesTodayResult.count ?? 0,
      ratingAverage,
    };
  }

  private async loadDashboardSnapshot(session: SessionPayload) {
    const now = new Date();
    const [jobs, driverSession, metrics] = await Promise.all([
      this.listDashboardJobs(session.userId),
      this.ensureDriverSession(session.userId),
      this.loadDriverMetrics(session.userId, now),
    ]);

    return {
      metrics: {
        todaysEarnings: metrics.todaysEarnings,
        todaysEarningsLabel: formatCurrency(metrics.todaysEarnings),
        deliveriesToday: metrics.deliveriesToday,
        ratingAverage: metrics.ratingAverage,
        onlineSeconds: computeOnlineSeconds(driverSession, now),
      },
      presence: {
        isOnline: driverSession.is_online,
        currentSessionStartedAt: driverSession.current_session_started_at,
        lastSeenAt: driverSession.last_seen_at,
      },
      jobs: jobs.map(mapJob),
      meta: {
        currency: "PHP",
        refreshedAt: now.toISOString(),
        source: "driver_jobs, driver_sessions",
      },
    };
  }

  async getDashboard(session: SessionPayload) {
    this.assertDriver(session);
    return this.loadDashboardSnapshot(session);
  }

  async updatePresence(session: SessionPayload, isOnline: boolean) {
    this.assertDriver(session);
    const admin = this.supabaseService.createAdminClient();
    const current = await this.ensureDriverSession(session.userId);
    const now = new Date();
    const updates: Record<string, unknown> = {
      is_online: isOnline,
      last_seen_at: now.toISOString(),
    };

    if (isOnline && !current.is_online) {
      updates.current_session_started_at = now.toISOString();
    }

    if (!isOnline && current.is_online) {
      updates.accumulated_online_seconds = computeOnlineSeconds(current, now);
      updates.current_session_started_at = null;
    }

    const result = await admin
      .from("driver_sessions")
      .update(updates)
      .eq("driver_user_id", session.userId);

    if (result.error) {
      throw new InternalServerErrorException("Unable to update driver availability.");
    }

    return this.loadDashboardSnapshot(session);
  }

  async acceptJob(session: SessionPayload, jobId: string) {
    this.assertDriver(session);
    const admin = this.supabaseService.createAdminClient();

    const [activeJobResult, jobResult] = await Promise.all([
      admin
        .from("driver_jobs")
        .select("id", { count: "exact", head: true })
        .eq("driver_user_id", session.userId)
        .eq("status", "in-progress"),
      admin
        .from("driver_jobs")
        .select("*")
        .eq("id", jobId)
        .maybeSingle<DriverJobRow>(),
    ]);

    if (activeJobResult.error || jobResult.error) {
      throw new InternalServerErrorException("Unable to accept this job right now.");
    }

    if ((activeJobResult.count ?? 0) > 0) {
      throw new BadRequestException("Complete your active delivery before accepting a new one.");
    }

    const job = jobResult.data;
    if (!job || job.status !== "available" || job.driver_user_id) {
      throw new NotFoundException("This delivery job is no longer available.");
    }

    const now = new Date().toISOString();
    const updateResult = await admin
      .from("driver_jobs")
      .update({
        driver_user_id: session.userId,
        status: "in-progress",
        accepted_at: now,
        updated_at: now,
      })
      .eq("id", jobId)
      .is("driver_user_id", null)
      .eq("status", "available");

    if (updateResult.error) {
      throw new InternalServerErrorException("Unable to assign the delivery job.");
    }

    await admin.from("driver_job_events").insert({
      job_id: jobId,
      driver_user_id: session.userId,
      event_type: "job_accepted",
      payload: { status: "in-progress" },
      created_at: now,
    });

    return this.loadDashboardSnapshot(session);
  }

  async updateParcelStatus(session: SessionPayload, jobId: string, parcelStatus: string) {
    this.assertDriver(session);

    if (!VALID_PARCEL_STATUSES.has(parcelStatus as Exclude<ParcelStatus, null>)) {
      throw new BadRequestException("Invalid parcel status.");
    }

    const admin = this.supabaseService.createAdminClient();
    const jobResult = await admin
      .from("driver_jobs")
      .select("*")
      .eq("id", jobId)
      .eq("driver_user_id", session.userId)
      .maybeSingle<DriverJobRow>();

    if (jobResult.error) {
      throw new InternalServerErrorException("Unable to update parcel status.");
    }

    const job = jobResult.data;
    if (!job) {
      throw new NotFoundException("Driver job not found.");
    }

    const now = new Date().toISOString();
    const updates: Record<string, unknown> = {
      parcel_status: parcelStatus,
      updated_at: now,
    };

    if (parcelStatus === "picked-up") {
      updates.picked_up_at = now;
    }

    if (parcelStatus === "delivered") {
      updates.status = "completed";
      updates.delivered_at = now;
      updates.completed_at = now;
    }

    const updateResult = await admin
      .from("driver_jobs")
      .update(updates)
      .eq("id", jobId)
      .eq("driver_user_id", session.userId);

    if (updateResult.error) {
      throw new InternalServerErrorException("Unable to save the parcel status.");
    }

    if (job.parcel_draft_id) {
      const parcelDraftStatus =
        parcelStatus === "picked-up"
          ? "picked_up"
          : parcelStatus === "out-for-delivery"
            ? "out_for_delivery"
            : "delivered";

      await admin
        .from("parcel_drafts")
        .update({
          status: parcelDraftStatus,
          updated_at: now,
        })
        .eq("id", job.parcel_draft_id);
    }

    await admin.from("driver_job_events").insert({
      job_id: jobId,
      driver_user_id: session.userId,
      event_type: "parcel_status_updated",
      payload: {
        parcelStatus,
        nextJobStatus: parcelStatus === "delivered" ? "completed" : "in-progress",
      },
      created_at: now,
    });

    return this.loadDashboardSnapshot(session);
  }
}
