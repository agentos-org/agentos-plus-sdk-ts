import type { AppsApi } from "agentos-plus-sdk-ts/publish/store";

type PlatformVersionReviewStatusItem = Awaited<ReturnType<AppsApi["batchPlatformVersionReviewStatus"]>>[number];

const DEFAULT_INTERVAL_MS = 5_000;
const MAX_BACKOFF_INTERVAL_MS = 60_000;

const TERMINAL_STATUSES = new Set(["PUBLISHED", "REJECTED", "INVALIDATED"]);

export type ReviewPollTrack = {
  platformVersionId: number | string;
  appId?: number | string;
  platform?: string;
  version?: string;
};

export type ReviewPollOptions = {
  intervalMs?: number;
  /** 为 true 时间隔保持为 intervalMs，不做指数退避 */
  fixedInterval?: boolean;
  /** 正数表示最长轮询时长；未设置或 ≤0 表示无上限（直至终态或取消） */
  timeoutMs?: number | null;
  onProgress?: (message: string) => void;
  /** 某条 track 到达终态（或不存在）时立即回调，不必等全部结束 */
  onSettled?: (result: ReviewPollResult) => void;
  signal?: AbortSignal;
};

export type ReviewPollResult = {
  platformVersionId: number | string;
  appId?: number | string;
  platform?: string;
  version?: string;
  reviewStatus: string;
  reviewNote?: string | null;
  timedOut?: boolean;
};

export function reviewStatusLabel(status: string): string {
  switch (status) {
    case "PENDING_REVIEW":
      return "审核中";
    case "PUBLISHED":
      return "已通过（已上架）";
    case "REJECTED":
      return "已驳回";
    case "INVALIDATED":
      return "已撤销/失效";
    case "INEXISTENT":
      return "不存在或无权访问";
    default:
      return status || "未知";
  }
}

export function isTerminalReviewStatus(status: string): boolean {
  return TERMINAL_STATUSES.has(status);
}

function trackKey(track: ReviewPollTrack): string {
  return String(track.platformVersionId);
}

function statusItemForTrack(
  items: PlatformVersionReviewStatusItem[],
  track: ReviewPollTrack,
): PlatformVersionReviewStatusItem | undefined {
  const id = String(track.platformVersionId);
  return items.find((item) => String(item.platformVersionId) === id);
}

function toPollResult(track: ReviewPollTrack, item: PlatformVersionReviewStatusItem): ReviewPollResult {
  return {
    platformVersionId: track.platformVersionId,
    appId: item.appId ?? track.appId,
    platform: item.platform ?? track.platform,
    version: item.version ?? track.version,
    reviewStatus: item.reviewStatus,
    reviewNote: item.reviewNote ?? null,
  };
}

function formatTrackLabel(track: ReviewPollTrack): string {
  const platform = track.platform?.trim();
  const version = track.version?.trim();
  if (platform && version) return `${platform} ${version}`;
  if (platform) return platform;
  return String(track.platformVersionId);
}

/**
 * 单条轮询：内部仍走批量接口（长度为 1）。
 */
export async function pollReviewStatus(
  apps: AppsApi,
  track: ReviewPollTrack,
  opts: ReviewPollOptions = {},
): Promise<ReviewPollResult> {
  const results = await pollReviewStatuses(apps, [track], opts);
  const result = results[0];
  if (!result) {
    throw new Error("审核状态轮询无结果");
  }
  return result;
}

/**
 * 多条 platformVersionId 并行等待：每次 tick 只发一次批量查询。
 */
export async function pollReviewStatuses(
  apps: AppsApi,
  tracks: ReviewPollTrack[],
  opts: ReviewPollOptions = {},
): Promise<ReviewPollResult[]> {
  if (tracks.length === 0) {
    throw new Error("至少需要一个 platformVersionId");
  }

  const baseIntervalMs = opts.intervalMs ?? DEFAULT_INTERVAL_MS;
  const timeoutMs = opts.timeoutMs;
  const hasTimeout =
    timeoutMs != null && Number.isFinite(timeoutMs) && timeoutMs > 0;
  const deadline = hasTimeout ? Date.now() + timeoutMs : null;
  const pending = new Map(tracks.map((track) => [trackKey(track), { track, lastStatus: "PENDING_REVIEW" }]));
  const finished = new Map<string, ReviewPollResult>();
  let backoffMs = baseIntervalMs;

  const sleep = (ms: number) =>
    new Promise<void>((resolve, reject) => {
      const signal = opts.signal;
      if (signal?.aborted) {
        reject(new Error("审核状态轮询已取消"));
        return;
      }
      const onAbort = () => {
        clearTimeout(timer);
        reject(new Error("审核状态轮询已取消"));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      signal?.addEventListener("abort", onAbort, { once: true });
    });

  while (pending.size > 0) {
    if (opts.signal?.aborted) {
      throw new Error("审核状态轮询已取消");
    }

    const timedOut = deadline != null && Date.now() >= deadline;
    const batchIds = [...pending.values()].map((entry) => entry.track.platformVersionId);
    const items = await apps.batchPlatformVersionReviewStatus(batchIds);

    for (const entry of pending.values()) {
      const item = statusItemForTrack(items, entry.track);
      const status = item?.reviewStatus?.trim() || entry.lastStatus;
      entry.lastStatus = status;
      const label = formatTrackLabel(entry.track);
      opts.onProgress?.(`审核状态 [${label}]: ${reviewStatusLabel(status)}`);

      if (item?.reviewStatus === "INEXISTENT") {
        const result: ReviewPollResult = {
          ...toPollResult(entry.track, item),
          timedOut: timedOut || undefined,
        };
        finished.set(trackKey(entry.track), result);
        opts.onSettled?.(result);
        continue;
      }

      if (item && isTerminalReviewStatus(item.reviewStatus)) {
        const result = toPollResult(entry.track, item);
        finished.set(trackKey(entry.track), result);
        opts.onSettled?.(result);
      }
    }

    for (const key of [...finished.keys()]) {
      pending.delete(key);
    }

    if (pending.size === 0) {
      break;
    }

    if (timedOut) {
      for (const entry of pending.values()) {
        finished.set(trackKey(entry.track), {
          platformVersionId: entry.track.platformVersionId,
          appId: entry.track.appId,
          platform: entry.track.platform,
          version: entry.track.version,
          reviewStatus: entry.lastStatus,
          timedOut: true,
        });
      }
      break;
    }

    await sleep(backoffMs);
    if (!opts.fixedInterval) {
      backoffMs = Math.min(Math.round(backoffMs * 1.5), MAX_BACKOFF_INTERVAL_MS);
    }
  }

  return tracks.map((track) => {
    const done = finished.get(trackKey(track));
    if (!done) {
      throw new Error(`审核状态轮询缺少结果: ${track.platformVersionId}`);
    }
    return done;
  });
}