export type ErrorCategory =
  | "reauth_required"
  | "profile_incomplete"
  | "validation_failed"
  | "version_conflict"
  | "upload_failed"
  | "package_failed"
  | "agentos_sync_failed"
  | "unknown";

export class AgentStoreError extends Error {
  readonly category: ErrorCategory;
  readonly code?: string;

  constructor(
    message: string,
    category: ErrorCategory = "unknown",
    code?: string,
  ) {
    super(message);
    this.name = "AgentStoreError";
    this.category = category;
    this.code = code;
  }
}

export class StoreApiError extends AgentStoreError {
  readonly status: number;

  constructor(
    message: string,
    status: number,
    code?: string,
  ) {
    super(message, mapApiCodeToCategory(code), code);
    this.name = "StoreApiError";
    this.status = status;
  }
}

export class AuthError extends AgentStoreError {
  constructor(
    message: string,
    category: ErrorCategory = "reauth_required",
    code?: string,
  ) {
    super(message, category, code);
    this.name = "AuthError";
  }
}

function mapApiCodeToCategory(code?: string): ErrorCategory {
  switch (code) {
    case "DEVELOPER_PROFILE_INCOMPLETE":
      return "profile_incomplete";
    case "VERSION_ALREADY_USED":
    case "VERSION_TOO_LOW":
      return "version_conflict";
    case "VALIDATION_FAILED":
    case "IDENTITY_REQUIRED":
    case "BUNDLE_ID_INVALID":
    case "BUNDLE_ID_CONFLICT":
      return "validation_failed";
    case "UPLOAD_OBJECT_NOT_FOUND":
    case "UPLOAD_SESSION_NOT_FOUND":
    case "UPLOAD_SESSION_EXPIRED":
    case "UPLOAD_SESSION_INVALID":
    case "SCREENSHOT_SIZE_EXCEEDED":
    case "MULTIPART_NOT_SUPPORTED":
    case "PAYLOAD_TOO_LARGE":
      return "upload_failed";
    case "AGENTOS_SYNC_FAILED":
    case "AGENTOS_REAUTH_REQUIRED":
      return "agentos_sync_failed";
    case "401":
      return "reauth_required";
    default:
      return "unknown";
  }
}
