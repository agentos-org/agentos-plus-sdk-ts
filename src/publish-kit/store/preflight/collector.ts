import { AgentStoreError } from "../errors/index.js";
import { codeForBackendMessage, type PublishApiErrorCode } from "./codes.js";

export type PreflightIssue = {
  message: string;
  code: string;
  platform?: string;
  field?: string;
};

export class PreflightCollector {
  readonly issues: PreflightIssue[] = [];

  add(message: string, explicitCode?: PublishApiErrorCode | string, meta?: { platform?: string; field?: string }): void {
    const code = explicitCode ?? codeForBackendMessage(message);
    this.issues.push({
      message,
      code,
      platform: meta?.platform,
      field: meta?.field,
    });
  }

  addIf(condition: boolean, message: string, code?: PublishApiErrorCode | string, meta?: { platform?: string; field?: string }): void {
    if (condition) {
      this.add(message, code, meta);
    }
  }

  get hasIssues(): boolean {
    return this.issues.length > 0;
  }

  throwIfIssues(): void {
    if (!this.hasIssues) {
      return;
    }
    throw new PreflightFailedError(this.issues);
  }
}

export class PreflightFailedError extends AgentStoreError {
  readonly issues: readonly PreflightIssue[];

  constructor(issues: readonly PreflightIssue[]) {
    const primaryCode = issues.find((i) => i.code)?.code ?? "VALIDATION_FAILED";
    super(formatPreflightSummary(issues), "validation_failed", primaryCode);
    this.name = "PreflightFailedError";
    this.issues = issues;
  }
}

const INSTALLER_SCOPE_PREFIX =
  /^(AgentOS (?:arm64|x64) 安装包|macOS 安装包|Windows 安装包|安装包|AgentOS (?:arm64|x64) installer|macOS installer|Windows installer|Installer package)：/u;

function issueAlreadyScoped(message: string): boolean {
  return INSTALLER_SCOPE_PREFIX.test(message.trim());
}

export function formatPreflightSummary(issues: readonly PreflightIssue[]): string {
  return issues
    .map((i) => {
      if (issueAlreadyScoped(i.message)) {
        return i.message;
      }
      return i.platform ? `[${i.platform}] ${i.message}` : i.message;
    })
    .join("；");
}