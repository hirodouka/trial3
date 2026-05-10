import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from "@nestjs/common";
import type { SessionPayload } from "../common/session/session.types";
import { CustomerNotificationsService } from "../customer-notifications/customer-notifications.service";
import { ParcelDraftsRepository } from "../parcel-drafts/parcel-drafts.repository";
import { SupabaseService } from "../supabase/supabase.service";

type HubAssignmentRow = {
  hub_id: string;
};

type ParcelHubRecordRow = {
  parcel_drafts?: {
    user_id?: string | null;
  } | null;
};

type MonetaryRow = {
  amount: number | string | null;
};

type ParcelDraftLookupRow = {
  id: string;
  tracking_number: string | null;
  sender_name: string | null;
  receiver_name: string | null;
  status: string;
};

type ParcelHubRecordLookupRow = {
  id: string;
  hub_id: string;
  status: string;
  storage_location: string | null;
  received_at: string | null;
  picked_up_at?: string | null;
  parcel_drafts?:
    | {
        id: string;
        user_id?: string | null;
        tracking_number?: string | null;
        sender_name?: string | null;
        receiver_name?: string | null;
        tracking_progress_label?: string | null;
        tracking_progress_percentage?: number | string | null;
        tracking_current_location?: string | null;
      }
    | Array<{
        id: string;
        user_id?: string | null;
        tracking_number?: string | null;
        sender_name?: string | null;
        receiver_name?: string | null;
        tracking_progress_label?: string | null;
        tracking_progress_percentage?: number | string | null;
        tracking_current_location?: string | null;
      }>
    | null;
};

type HubParcelRow = {
  id: string;
  hub_id: string;
  status: string;
  storage_location: string | null;
  received_at: string | null;
  picked_up_at?: string | null;
  parcel_drafts?:
    | {
        id: string;
        user_id?: string | null;
        tracking_number?: string | null;
        sender_name?: string | null;
        receiver_name?: string | null;
        tracking_progress_label?: string | null;
        tracking_progress_percentage?: number | string | null;
        tracking_current_location?: string | null;
      }
    | Array<{
        id: string;
        user_id?: string | null;
        tracking_number?: string | null;
        sender_name?: string | null;
        receiver_name?: string | null;
        tracking_progress_label?: string | null;
        tracking_progress_percentage?: number | string | null;
        tracking_current_location?: string | null;
      }>
    | null;
};
const PH_TIMEZONE_OFFSET_HOURS = 8;

function startOfPhilippineDay(now = new Date()) {
  const shifted = new Date(now.getTime() + PH_TIMEZONE_OFFSET_HOURS * 60 * 60 * 1000);
  shifted.setUTCHours(0, 0, 0, 0);
  return new Date(shifted.getTime() - PH_TIMEZONE_OFFSET_HOURS * 60 * 60 * 1000);
}

function startOfPhilippineWeek(now = new Date()) {
  const dayStart = startOfPhilippineDay(now);
  const shifted = new Date(dayStart.getTime() + PH_TIMEZONE_OFFSET_HOURS * 60 * 60 * 1000);
  const dayOfWeek = shifted.getUTCDay();
  const diffToMonday = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
  shifted.setUTCDate(shifted.getUTCDate() - diffToMonday);
  shifted.setUTCHours(0, 0, 0, 0);
  return new Date(shifted.getTime() - PH_TIMEZONE_OFFSET_HOURS * 60 * 60 * 1000);
}

function startOfPhilippineMonth(now = new Date()) {
  const shifted = new Date(now.getTime() + PH_TIMEZONE_OFFSET_HOURS * 60 * 60 * 1000);
  shifted.setUTCDate(1);
  shifted.setUTCHours(0, 0, 0, 0);
  return new Date(shifted.getTime() - PH_TIMEZONE_OFFSET_HOURS * 60 * 60 * 1000);
}

function sumAmounts(rows: MonetaryRow[] | null | undefined) {
  return (rows ?? []).reduce((total, row) => {
    const amount = Number(row.amount ?? 0);
    return total + (Number.isFinite(amount) ? amount : 0);
  }, 0);
}

function addDays(value: Date, days: number) {
  return new Date(value.getTime() + days * 24 * 60 * 60 * 1000);
}

function createEmptyDashboard(reason: string) {
  return {
    kpis: {
      incomingToday: 0,
      currentlyStored: 0,
      pickedUpToday: 0,
      customersServed: 0,
    },
    earnings: {
      totalEarned: 0,
      weeklyIncrease: 0,
      incentives: 0,
      bonusesEarned: 0,
    },
    meta: {
      currency: "PHP",
      timeframe: "month_to_date",
      derivedFrom: reason,
    },
  };
}

function formatRelayBookingRows(
  rows: Array<{
    id: string;
    tracking_number?: string | null;
    pickup_address?: string | null;
    delivery_address?: string | null;
    status?: string | null;
    created_at?: string | null;
    receiver_name?: string | null;
    service_id?: string | null;
    delivery_mode?: string | null;
    is_bulk?: boolean | null;
    drop_off_point_id?: string | null;
    drop_off_point_name?: string | null;
    drop_off_point_address?: string | null;
    tracking_current_location?: string | null;
    tracking_progress_label?: string | null;
    tracking_progress_percentage?: number | string | null;
    parcel_draft_items?: Array<{ quantity?: number | null; item_type?: string | null }> | null;
  }>,
) {
  return rows.map((row) => ({
    draftId: row.id,
    trackingNumber: row.tracking_number,
    pickupAddress: row.pickup_address,
    deliveryAddress: row.delivery_address,
    receiverName: row.receiver_name,
    status: row.status,
    serviceId: row.service_id,
    deliveryMode: row.delivery_mode,
    isBulk: Boolean(row.is_bulk),
    totalParcels: (row.parcel_draft_items ?? []).reduce(
      (sum, item) => sum + Number(item.quantity ?? 0),
      0,
    ),
    currentLocation: row.tracking_current_location || row.pickup_address,
    progressLabel: row.tracking_progress_label || "Awaiting operator processing",
    progressPercentage: Number(row.tracking_progress_percentage ?? 0),
    dropOffPoint: row.drop_off_point_id
      ? {
          id: row.drop_off_point_id,
          name: row.drop_off_point_name,
          address: row.drop_off_point_address,
        }
      : null,
    createdAt: row.created_at,
  }));
}

function formatTimeLabel(value?: string | null) {
  if (!value) return undefined;

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;

  return date.toLocaleTimeString("en-PH", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function getParcelDraftRelation(
  value: HubParcelRow["parcel_drafts"] | ParcelHubRecordLookupRow["parcel_drafts"],
) {
  if (Array.isArray(value)) {
    return value[0] ?? null;
  }

  return value ?? null;
}

function mapParcelStatus(value: string) {
  if (value === "picked_up") return "picked-up";
  return value;
}

function mapParcelStatusToDatabase(value: string) {
  if (value === "picked-up") return "picked_up";
  return value;
}

function formatHubParcelRow(row: HubParcelRow) {
  const draft = getParcelDraftRelation(row.parcel_drafts);
  return {
    id: row.id,
    trackingNumber: draft?.tracking_number || row.id,
    sender: draft?.sender_name || "Unknown Sender",
    recipient: draft?.receiver_name || "Unknown Recipient",
    status: mapParcelStatus(row.status),
    arrivalTime: formatTimeLabel(row.received_at),
    pickupTime: formatTimeLabel(row.picked_up_at),
    storageLocation: row.storage_location,
    progressLabel: draft?.tracking_progress_label || null,
    progressPercentage: Number(draft?.tracking_progress_percentage ?? 0),
    currentLocation: draft?.tracking_current_location || null,
  };
}

@Injectable()
export class OperatorDashboardService {
  constructor(
    private readonly supabaseService: SupabaseService,
    private readonly parcelDraftsRepository: ParcelDraftsRepository,
    private readonly customerNotificationsService: CustomerNotificationsService,
  ) {}

  private async findActiveHubId(operatorUserId: string) {
    const admin = this.supabaseService.createAdminClient();
    const { data, error } = await admin
      .from("operator_hub_assignments")
      .select("hub_id")
      .eq("operator_user_id", operatorUserId)
      .eq("is_active", true)
      .limit(1)
      .maybeSingle<HubAssignmentRow>();

    if (error) {
      throw new InternalServerErrorException("Unable to load operator dashboard metrics.");
    }

    return data?.hub_id ?? null;
  }

  private ensureOperator(session: SessionPayload) {
    if (session.role !== "operator") {
      throw new ForbiddenException("Only operators can access this dashboard.");
    }
  }

  private async requireActiveHubId(session: SessionPayload) {
    this.ensureOperator(session);
    const hubId = await this.findActiveHubId(session.userId);

    if (!hubId) {
      throw new BadRequestException("Assign this operator to a hub before using this feature.");
    }

    return hubId;
  }

  private async listHubParcelRows(hubId: string) {
    const admin = this.supabaseService.createAdminClient();
    const { data, error } = await admin
      .from("parcel_hub_records")
      .select(
        `
          id,
          hub_id,
          status,
          storage_location,
          received_at,
          picked_up_at,
          parcel_drafts!inner (
            id,
            user_id,
            tracking_number,
            sender_name,
            receiver_name,
            tracking_progress_label,
            tracking_progress_percentage,
            tracking_current_location
          )
        `,
      )
      .eq("hub_id", hubId)
      .order("received_at", { ascending: false })
      .limit(50);

    if (error) {
      throw new InternalServerErrorException("Unable to load operator parcels.");
    }

    return (data ?? []) as HubParcelRow[];
  }

  private async loadKpiMetrics(hubId: string, dayStart: Date) {
    const admin = this.supabaseService.createAdminClient();
    const dayEnd = addDays(dayStart, 1);

    const [
      incomingTodayResult,
      currentlyStoredResult,
      pickedUpTodayResult,
      customersServedResult,
    ] = await Promise.all([
      admin
        .from("parcel_hub_records")
        .select("id", { count: "exact", head: true })
        .eq("hub_id", hubId)
        .gte("received_at", dayStart.toISOString())
        .lt("received_at", dayEnd.toISOString()),
      admin
        .from("parcel_hub_records")
        .select("id", { count: "exact", head: true })
        .eq("hub_id", hubId)
        .eq("status", "stored"),
      admin
        .from("parcel_hub_records")
        .select("id", { count: "exact", head: true })
        .eq("hub_id", hubId)
        .gte("picked_up_at", dayStart.toISOString())
        .lt("picked_up_at", dayEnd.toISOString()),
      admin
        .from("parcel_hub_records")
        .select("parcel_drafts!inner(user_id)")
        .eq("hub_id", hubId)
        .gte("received_at", dayStart.toISOString())
        .lt("received_at", dayEnd.toISOString()),
    ]);

    if (
      incomingTodayResult.error ||
      currentlyStoredResult.error ||
      pickedUpTodayResult.error ||
      customersServedResult.error
    ) {
      throw new InternalServerErrorException("Unable to load operator dashboard metrics.");
    }

    const customersServedRows = (customersServedResult.data ?? []) as ParcelHubRecordRow[];
    const customersServed = new Set(
      customersServedRows
        .map((row) => row.parcel_drafts?.user_id ?? null)
        .filter((value): value is string => Boolean(value)),
    ).size;

    return {
      incomingToday: incomingTodayResult.count ?? 0,
      currentlyStored: currentlyStoredResult.count ?? 0,
      pickedUpToday: pickedUpTodayResult.count ?? 0,
      customersServed,
    };
  }

  private async loadEarningsMetrics(
    operatorUserId: string,
    hubId: string,
    weekStart: Date,
    monthStart: Date,
  ) {
    const admin = this.supabaseService.createAdminClient();

    const [monthlyEarningsResult, weeklyEarningsResult, incentivesResult] = await Promise.all([
      admin
        .from("operator_earnings")
        .select("amount")
        .eq("operator_user_id", operatorUserId)
        .eq("hub_id", hubId)
        .gte("earned_at", monthStart.toISOString()),
      admin
        .from("operator_earnings")
        .select("amount")
        .eq("operator_user_id", operatorUserId)
        .eq("hub_id", hubId)
        .gte("earned_at", weekStart.toISOString()),
      admin
        .from("operator_incentives")
        .select("amount", { count: "exact" })
        .eq("operator_user_id", operatorUserId)
        .eq("hub_id", hubId)
        .gte("awarded_at", monthStart.toISOString()),
    ]);

    if (
      monthlyEarningsResult.error ||
      weeklyEarningsResult.error ||
      incentivesResult.error
    ) {
      throw new InternalServerErrorException("Unable to load operator dashboard metrics.");
    }

    return {
      totalEarned: sumAmounts(monthlyEarningsResult.data as MonetaryRow[] | null),
      weeklyIncrease: sumAmounts(weeklyEarningsResult.data as MonetaryRow[] | null),
      incentives: sumAmounts(incentivesResult.data as MonetaryRow[] | null),
      bonusesEarned: incentivesResult.count ?? 0,
    };
  }

  async registerManualEntry(session: SessionPayload, trackingNumber: string) {
    if (session.role !== "operator") {
      throw new ForbiddenException("Only operators can register parcels manually.");
    }

    const normalizedTrackingNumber = trackingNumber.trim();
    if (!normalizedTrackingNumber) {
      throw new BadRequestException("Tracking number is required.");
    }

    const hubId = await this.findActiveHubId(session.userId);
    if (!hubId) {
      throw new BadRequestException("Assign this operator to a hub before using manual entry.");
    }

    const admin = this.supabaseService.createAdminClient();

    const { data: parcelDraft, error: parcelDraftError } = await admin
      .from("parcel_drafts")
      .select("id, tracking_number, sender_name, receiver_name, status")
      .eq("tracking_number", normalizedTrackingNumber)
      .eq("status", "submitted")
      .maybeSingle<ParcelDraftLookupRow>();

    if (parcelDraftError) {
      throw new InternalServerErrorException("Unable to validate the tracking number.");
    }

    if (!parcelDraft) {
      throw new NotFoundException("No submitted parcel was found for that tracking number.");
    }

    const { data: existingRecord, error: existingRecordError } = await admin
      .from("parcel_hub_records")
      .select("id, hub_id, status, storage_location, received_at")
      .eq("parcel_draft_id", parcelDraft.id)
      .maybeSingle<ParcelHubRecordLookupRow>();

    if (existingRecordError) {
      throw new InternalServerErrorException("Unable to check existing parcel hub records.");
    }

    let parcelRecord = existingRecord;

    if (existingRecord) {
      if (existingRecord.hub_id !== hubId) {
        throw new BadRequestException("This parcel is already registered at a different hub.");
      }
    } else {
      const nowIso = new Date().toISOString();
      const { data: createdRecord, error: createError } = await admin
        .from("parcel_hub_records")
        .insert({
          parcel_draft_id: parcelDraft.id,
          hub_id: hubId,
          operator_user_id: session.userId,
          status: "incoming",
          received_at: nowIso,
        })
        .select("id, hub_id, status, storage_location, received_at")
        .single<ParcelHubRecordLookupRow>();

      if (createError || !createdRecord) {
        throw new InternalServerErrorException("Unable to register the parcel at this hub.");
      }

      parcelRecord = createdRecord;
    }

    return {
      parcel: {
        id: parcelRecord.id,
        trackingNumber: parcelDraft.tracking_number || normalizedTrackingNumber,
        sender: parcelDraft.sender_name || "Unknown Sender",
        recipient: parcelDraft.receiver_name || "Unknown Recipient",
        status: mapParcelStatus(parcelRecord.status),
        arrivalTime: formatTimeLabel(parcelRecord.received_at),
        storageLocation: parcelRecord.storage_location,
      },
    };
  }
  async getDashboard(session: SessionPayload) {
    this.ensureOperator(session);

    const now = new Date();
    const dayStart = startOfPhilippineDay(now);
    const weekStart = startOfPhilippineWeek(now);
    const monthStart = startOfPhilippineMonth(now);

    const hubId = await this.findActiveHubId(session.userId);
    if (!hubId) {
      return createEmptyDashboard("operator hub tables");
    }

    const [kpis, earnings] = await Promise.all([
      this.loadKpiMetrics(hubId, dayStart),
      this.loadEarningsMetrics(session.userId, hubId, weekStart, monthStart),
    ]);

    return {
      kpis,
      earnings,
      meta: {
        currency: "PHP",
        timeframe: "month_to_date",
        derivedFrom: "operator hub records and payout tables",
      },
    };
  }

  async getParcels(session: SessionPayload) {
    const hubId = await this.findActiveHubId(session.userId);
    if (!hubId) {
      return { parcels: [], meta: { hubId: null } };
    }
    const rows = await this.listHubParcelRows(hubId);

    return {
      parcels: rows.map(formatHubParcelRow),
      meta: {
        hubId,
      },
    };
  }

  async getReports(session: SessionPayload) {
    const hubId = await this.findActiveHubId(session.userId);
    if (!hubId) {
      return { reports: [], meta: { hubId: null } };
    }
    const rows = await this.listHubParcelRows(hubId);

    return {
      reports: rows
        .map((row) => ({
          row,
          draft: getParcelDraftRelation(row.parcel_drafts),
        }))
        .filter(({ draft }) =>
          (draft?.tracking_progress_label || "").toLowerCase().startsWith("lost parcel reported"),
        )
        .map(({ row, draft }) => ({
          id: row.id,
          trackingNumber: draft?.tracking_number || row.id,
          status: mapParcelStatus(row.status),
          details: draft?.tracking_progress_label || "Lost parcel reported",
          reportedAt: row.received_at,
        })),
      meta: {
        hubId,
      },
    };
  }

  async updateParcelStatus(session: SessionPayload, recordId: string, nextStatus: string) {
    const hubId = await this.requireActiveHubId(session);
    const normalizedStatus = nextStatus.trim();
    const supportedStatuses = new Set(["incoming", "stored", "picked-up", "dispatched"]);

    if (!supportedStatuses.has(normalizedStatus)) {
      throw new BadRequestException("Unsupported parcel status.");
    }

    const admin = this.supabaseService.createAdminClient();
    const { data: record, error: recordError } = await admin
      .from("parcel_hub_records")
      .select(
        `
          id,
          hub_id,
          status,
          storage_location,
          received_at,
          picked_up_at,
          parcel_drafts!inner (
            id,
            user_id,
            tracking_number,
            sender_name,
            receiver_name,
            tracking_progress_label,
            tracking_progress_percentage,
            tracking_current_location
          )
        `,
      )
      .eq("id", recordId)
      .eq("hub_id", hubId)
      .maybeSingle<ParcelHubRecordLookupRow>();

    if (recordError) {
      throw new InternalServerErrorException("Unable to load the parcel record.");
    }

    if (!record) {
      throw new NotFoundException("Parcel record not found.");
    }
    const recordDraft = getParcelDraftRelation(record.parcel_drafts);

    const nowIso = new Date().toISOString();
    const databaseStatus = mapParcelStatusToDatabase(normalizedStatus);
    const parcelRecordPatch: Record<string, unknown> = {
      status: databaseStatus,
    };

    if (databaseStatus === "picked_up") {
      parcelRecordPatch.picked_up_at = nowIso;
    }

    const { error: updateRecordError } = await admin
      .from("parcel_hub_records")
      .update(parcelRecordPatch)
      .eq("id", recordId)
      .eq("hub_id", hubId);

    if (updateRecordError) {
      throw new InternalServerErrorException("Unable to update parcel status.");
    }

    const trackingProgressMap = {
      incoming: {
        currentLocation: "Drop-off point receiving area",
        progressLabel: "Parcel received at drop-off point",
        progressPercentage: 40,
      },
      stored: {
        currentLocation: record.storage_location || "Drop-off point storage shelf",
        progressLabel: "Parcel stored at drop-off point",
        progressPercentage: 55,
      },
      "picked-up": {
        currentLocation: "Picked up by recipient",
        progressLabel: "Parcel picked up by recipient",
        progressPercentage: 100,
      },
      dispatched: {
        currentLocation: "Dispatched from drop-off point",
        progressLabel: "Parcel dispatched from drop-off point",
        progressPercentage: 80,
      },
    } as const;

    const { error: updateDraftError } = await admin
      .from("parcel_drafts")
      .update({
        tracking_current_location: trackingProgressMap[normalizedStatus as keyof typeof trackingProgressMap].currentLocation,
        tracking_progress_label: trackingProgressMap[normalizedStatus as keyof typeof trackingProgressMap].progressLabel,
        tracking_progress_percentage:
          trackingProgressMap[normalizedStatus as keyof typeof trackingProgressMap].progressPercentage,
      })
      .eq("id", recordDraft?.id ?? "");

    if (updateDraftError) {
      throw new InternalServerErrorException("Unable to update parcel tracking progress.");
    }

    if (normalizedStatus === "picked-up" && recordDraft?.user_id) {
      await this.customerNotificationsService.createNotification(
        recordDraft.user_id,
        "delivery",
        "Parcel picked up",
        `Your parcel ${recordDraft.tracking_number || ""} was picked up successfully.`,
      );
    }

    const refreshedRows = await this.listHubParcelRows(hubId);
    const refreshed = refreshedRows.find((item) => item.id === recordId);

    if (!refreshed) {
      throw new InternalServerErrorException("Unable to load the updated parcel status.");
    }

    return {
      parcel: formatHubParcelRow(refreshed),
    };
  }

  async reportLostParcel(session: SessionPayload, trackingNumber: string, details: string) {
    const hubId = await this.requireActiveHubId(session);
    const normalizedTrackingNumber = trackingNumber.trim();

    if (!normalizedTrackingNumber) {
      throw new BadRequestException("Tracking number is required.");
    }

    const admin = this.supabaseService.createAdminClient();
    const { data: record, error: recordError } = await admin
      .from("parcel_hub_records")
      .select(
        `
          id,
          hub_id,
          status,
          storage_location,
          received_at,
          picked_up_at,
          parcel_drafts!inner (
            id,
            user_id,
            tracking_number,
            sender_name,
            receiver_name,
            tracking_progress_label,
            tracking_progress_percentage,
            tracking_current_location
          )
        `,
      )
      .eq("hub_id", hubId)
      .eq("parcel_drafts.tracking_number", normalizedTrackingNumber)
      .maybeSingle<ParcelHubRecordLookupRow>();

    if (recordError) {
      throw new InternalServerErrorException("Unable to load the parcel for reporting.");
    }

    if (!record) {
      throw new NotFoundException("No parcel was found for that tracking number at this hub.");
    }
    const recordDraft = getParcelDraftRelation(record.parcel_drafts);

    if (!recordDraft?.id) {
      throw new NotFoundException("No parcel was found for that tracking number at this hub.");
    }

    const label = details.trim()
      ? `Lost parcel reported: ${details.trim()}`
      : "Lost parcel reported by operator";

    const { error: updateDraftError } = await admin
      .from("parcel_drafts")
      .update({
        status: "lost",
        tracking_current_location: record.storage_location || "Operator hub investigation queue",
        tracking_progress_label: label,
        tracking_progress_percentage: Number(
          recordDraft.tracking_progress_percentage ?? 0,
        ),
      })
      .eq("id", recordDraft.id);

    if (updateDraftError) {
      throw new InternalServerErrorException("Unable to save the lost parcel report.");
    }

    if (recordDraft.user_id) {
      await this.customerNotificationsService.createNotification(
        recordDraft.user_id,
        "delivery",
        "Lost parcel report submitted",
        `A report was filed for parcel ${normalizedTrackingNumber}. Our team is now investigating.`,
      );
    }

    return {
      report: {
        id: record.id,
        trackingNumber: normalizedTrackingNumber,
        details: label,
        status: mapParcelStatus(record.status),
      },
    };
  }

  async getRelayBookings(session: SessionPayload) {
    this.ensureOperator(session);

    const hubId = await this.findActiveHubId(session.userId);
    const primaryResult = hubId
      ? await this.parcelDraftsRepository.listRelayBookingsForHub(hubId)
      : null;

    if (primaryResult?.error) {
      throw new InternalServerErrorException("Unable to load relay bookings.");
    }

    const matchedRows = primaryResult?.data ?? [];
    if (matchedRows.length > 0) {
      return {
        bookings: formatRelayBookingRows(matchedRows),
        meta: {
          hubId,
          matchedBy: "active_hub",
        },
      };
    }

    const fallbackResult = await this.parcelDraftsRepository.listRecentRelayBookings();
    if (fallbackResult.error) {
      throw new InternalServerErrorException("Unable to load relay bookings.");
    }

    return {
      bookings: formatRelayBookingRows(fallbackResult.data ?? []),
      meta: {
        hubId,
        matchedBy: hubId ? "fallback_recent_relay_bookings" : "no_active_hub_fallback",
      },
    };
  }

  async updateRelayBookingStatus(
    session: SessionPayload,
    draftId: string,
    input: {
      currentLocation?: unknown;
      progressLabel?: unknown;
      progressPercentage?: unknown;
    },
  ) {
    this.ensureOperator(session);

    const relayBooking = await this.parcelDraftsRepository.findRelayBookingById(draftId);
    if (relayBooking.error || !relayBooking.data) {
      throw new NotFoundException("Relay booking not found.");
    }

    const currentLocation = String(
      input.currentLocation ??
        relayBooking.data.tracking_current_location ??
        relayBooking.data.drop_off_point_id ??
        "Drop-off point",
    ).trim();
    const progressLabel = String(
      input.progressLabel ?? relayBooking.data.tracking_progress_label ?? "Parcel received at drop-off point",
    ).trim();
    const progressPercentage = Number(
      input.progressPercentage ?? relayBooking.data.tracking_progress_percentage ?? 50,
    );

    if (!currentLocation || !progressLabel) {
      throw new BadRequestException("Current location and progress label are required.");
    }

    if (!Number.isFinite(progressPercentage) || progressPercentage < 0 || progressPercentage > 100) {
      throw new BadRequestException("Progress percentage must be between 0 and 100.");
    }

    const updateResult = await this.parcelDraftsRepository.updateRelayBookingTracking(draftId, {
      tracking_current_location: currentLocation,
      tracking_progress_label: progressLabel,
      tracking_progress_percentage: progressPercentage,
    });

    if (updateResult.error || !updateResult.data) {
      throw new InternalServerErrorException("Unable to update relay booking status.");
    }

    await this.customerNotificationsService.createNotification(
      relayBooking.data.user_id,
      "delivery",
      "Parcel status updated",
      `${progressLabel}. Current location: ${currentLocation}.`,
    );

    return {
      draftId,
      trackingNumber: updateResult.data.tracking_number,
      currentLocation: updateResult.data.tracking_current_location,
      progressLabel: updateResult.data.tracking_progress_label,
      progressPercentage: Number(updateResult.data.tracking_progress_percentage ?? 0),
    };
  }
}
