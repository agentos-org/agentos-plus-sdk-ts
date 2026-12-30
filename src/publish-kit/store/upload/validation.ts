import type { HttpClient } from "../http/client.js";
import type { AssetType } from "./types.js";
import { AgentStoreError } from "../errors/index.js";

export type InstallerValidationStatus =
  | "NONE"
  | "QUEUED"
  | "RUNNING"
  | "PASSED"
  | "SKIPPED_DISABLED"
  | "FAILED"
  | "ABORTED"
  | "TIMEOUT"
  | string;

export type InstallerValidationResponse = {
  validationStatus: InstallerValidationStatus;
  errorCode?: string | null;
  validationCheckedAt?: string | null;
  validationGeneration: number;
  uploadSessionId?: string | null;
};

export type InstallerValidationState = {
  validationStatus: InstallerValidationStatus;
  errorCode?: string | null;
  validationGeneration?: number;
};

const INSTALLER_ASSET_TYPES = new Set<string>([
  "MAC_INSTALLER",
  "WINDOWS_INSTALLER",
  "LINUX_ARM64_INSTALLER",
  "LINUX_X64_INSTALLER",
]);

const POLLABLE: InstallerValidationStatus[] = ["QUEUED", "RUNNING"];

const POLL_INTERVAL_MS = 3000;
const POLL_BACKOFF_MAX_MS = 30_000;
const POLL_BACKOFF_AFTER_MS = 60_000;
const POLL_AFTER_POST_MS = 1500;

export function platformSlotFromAssetType(assetType: AssetType): string | null {
  switch (assetType) {
    case "MAC_INSTALLER":
      return "MAC_ARM64";
    case "WINDOWS_INSTALLER":
      return "WINDOWS_X64";
    case "LINUX_ARM64_INSTALLER":
      return "LINUX_ARM64";
    case "LINUX_X64_INSTALLER":
      return "LINUX_X64";
    default:
      return null;
  }
}

/** @deprecated 使用 {@link installerRequiresBackendPolling} */
export function installerRequiresValidation(filename: string): boolean {
  const name = filename.trim().toLowerCase();
  return name.endsWith(".zip") || name.endsWith(".agt");
}

/**
 * 仅以下安装包在上传 complete 后需要 POST validate + 轮询：
 * - Mac / Windows 的 zip
 * - AgentOS（Linux 槽位）的 .agt
 * dmg / exe、图片等不轮询。
 */
export function installerRequiresBackendPolling(assetType: AssetType, filename: string): boolean {
  const lower = filename.trim().toLowerCase();
  if (lower.endsWith(".dmg") || lower.endsWith(".exe")) {
    return false;
  }
  if (assetType === "MAC_INSTALLER" || assetType === "WINDOWS_INSTALLER") {
    return lower.endsWith(".zip");
  }
  if (assetType === "LINUX_ARM64_INSTALLER" || assetType === "LINUX_X64_INSTALLER") {
    return lower.endsWith(".agt");
  }
  return false;
}

function isAgtFilename(filename: string): boolean {
  return filename.trim().toLowerCase().endsWith(".agt");
}

function normalizeValidationResponse(response: InstallerValidationResponse): InstallerValidationResponse {
  if (
    POLLABLE.includes(response.validationStatus) &&
    response.errorCode &&
    response.validationCheckedAt
  ) {
    return { ...response, validationStatus: "FAILED" };
  }
  return response;
}

function mapState(response: InstallerValidationResponse): InstallerValidationState {
  const n = normalizeValidationResponse(response);
  return {
    validationStatus: n.validationStatus,
    errorCode: n.errorCode,
    validationGeneration: n.validationGeneration,
  };
}

function terminalFailed(status: InstallerValidationStatus): boolean {
  return status === "FAILED" || status === "TIMEOUT" || status === "ABORTED";
}

export type WaitInstallerValidationOptions = {
  appId: number | string;
  uploadSessionId: string;
  objectKey: string;
  assetType: AssetType;
  filename: string;
  intervalMs?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  onUpdate?: (state: InstallerValidationState) => void;
};

async function getValidation(http: HttpClient, uploadSessionId: string): Promise<InstallerValidationResponse> {
  return http.fetchApi<InstallerValidationResponse>(
    `/dev/files/upload-sessions/${uploadSessionId}/validation`,
    { method: "GET" },
  );
}

async function postValidate(
  http: HttpClient,
  appId: number | string,
  objectKey: string,
  platformSlot: string,
): Promise<InstallerValidationResponse> {
  return http.fetchApi<InstallerValidationResponse>(`/dev/apps/${appId}/installers/validate`, {
    method: "POST",
    body: { objectKey, platform: platformSlot },
  });
}

/**
 * 上传 complete 之后：触发校验（如需）并轮询，直至 PASSED 或失败。
 * 与网站 {@link installer-validation.ts} 行为对齐。
 */
export async function waitInstallerValidation(
  http: HttpClient,
  opts: WaitInstallerValidationOptions,
): Promise<InstallerValidationState> {
  if (!INSTALLER_ASSET_TYPES.has(opts.assetType)) {
    return { validationStatus: "PASSED", validationGeneration: 0 };
  }
  if (!installerRequiresBackendPolling(opts.assetType, opts.filename)) {
    return { validationStatus: "PASSED", validationGeneration: 0 };
  }

  const platformSlot = platformSlotFromAssetType(opts.assetType);
  if (!platformSlot) {
    throw new AgentStoreError("无法解析安装包校验平台槽位", "upload_failed");
  }

  const deadline = Date.now() + (opts.timeoutMs ?? 30 * 60 * 1000);
  let pollingStartedAt: number | null = null;
  let backoffDelayMs = opts.intervalMs ?? POLL_INTERVAL_MS;
  let pendingPostDelay = false;

  const emit = (state: InstallerValidationState) => {
    opts.onUpdate?.(state);
  };

  const sleep = (ms: number) =>
    new Promise<void>((resolve, reject) => {
      const signal = opts.signal;
      if (signal?.aborted) {
        reject(new Error("安装包校验已取消"));
        return;
      }
      const onAbort = () => {
        clearTimeout(timer);
        reject(new Error("安装包校验已取消"));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      signal?.addEventListener("abort", onAbort, { once: true });
    });

  const ensureDeadline = () => {
    if (Date.now() >= deadline) {
      throw new AgentStoreError("安装包校验超时", "upload_failed", "INSTALLER_VALIDATION_TIMEOUT");
    }
  };

  const kickstartIfNeeded = async (initial: InstallerValidationResponse): Promise<InstallerValidationResponse> => {
    const status = initial.validationStatus;
    if (status === "NONE" || status === "SKIPPED_DISABLED") {
      pendingPostDelay = true;
      return postValidate(http, opts.appId, opts.objectKey, platformSlot);
    }
    if (
      status === "FAILED" &&
      initial.errorCode === "INSTALLER_VALIDATION_REQUIRED" &&
      isAgtFilename(opts.filename)
    ) {
      pendingPostDelay = true;
      return postValidate(http, opts.appId, opts.objectKey, platformSlot);
    }
    return initial;
  };

  let current = normalizeValidationResponse(await getValidation(http, opts.uploadSessionId));
  current = normalizeValidationResponse(await kickstartIfNeeded(current));
  emit(mapState(current));

  if (current.validationStatus === "PASSED") {
    return mapState(current);
  }
  if (terminalFailed(current.validationStatus)) {
    throw validationError(mapState(current));
  }

  if (pendingPostDelay) {
    await sleep(POLL_AFTER_POST_MS);
  }

  while (true) {
    ensureDeadline();
    opts.signal?.throwIfAborted();

    if (pollingStartedAt === null) {
      pollingStartedAt = Date.now();
    }

    let delayMs: number;
    if (pendingPostDelay) {
      delayMs = POLL_AFTER_POST_MS;
      pendingPostDelay = false;
    } else {
      const elapsed = Date.now() - (pollingStartedAt ?? Date.now());
      if (elapsed < POLL_BACKOFF_AFTER_MS) {
        delayMs = opts.intervalMs ?? POLL_INTERVAL_MS;
      } else {
        delayMs = backoffDelayMs;
        backoffDelayMs = Math.min(backoffDelayMs * 2, POLL_BACKOFF_MAX_MS);
      }
    }

    await sleep(delayMs);
    ensureDeadline();

    try {
      current = normalizeValidationResponse(await getValidation(http, opts.uploadSessionId));
    } catch {
      continue;
    }
    const state = mapState(current);
    emit(state);

    if (state.validationStatus === "PASSED") {
      return state;
    }
    if (terminalFailed(state.validationStatus)) {
      throw validationError(state);
    }
    if (!POLLABLE.includes(state.validationStatus)) {
      if (state.validationStatus === "NONE" || state.validationStatus === "SKIPPED_DISABLED") {
        current = normalizeValidationResponse(
          await postValidate(http, opts.appId, opts.objectKey, platformSlot),
        );
        pendingPostDelay = true;
        emit(mapState(current));
        if (current.validationStatus === "PASSED") {
          return mapState(current);
        }
        if (terminalFailed(current.validationStatus)) {
          throw validationError(mapState(current));
        }
        continue;
      }
      throw new AgentStoreError(
        `未知的安装包校验状态: ${state.validationStatus}`,
        "upload_failed",
        "INSTALLER_VALIDATION_REQUIRED",
      );
    }
  }
}

function validationError(state: InstallerValidationState): AgentStoreError {
  const codes = state.errorCode?.trim();
  return new AgentStoreError(
    codes ? `安装包校验未通过 (${codes})` : "安装包校验未通过",
    "upload_failed",
    codes ?? "VALIDATION_FAILED",
  );
}