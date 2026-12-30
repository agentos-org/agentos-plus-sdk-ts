/** 可上传素材。BANNER 由商店生成，不在此列 */
export type AssetType =
  | "ICON"
  | "SCREENSHOT"
  | "MAC_INSTALLER"
  | "WINDOWS_INSTALLER"
  | "LINUX_ARM64_INSTALLER"
  | "LINUX_X64_INSTALLER";

export type UploadProgress = {
  phase: "session" | "upload" | "complete" | "validation";
  loaded: number;
  total: number;
  part?: number;
  partCount?: number;
  validationStatus?: string;
};

export type UploadOptions = {
  onProgress?: (event: UploadProgress) => void;
  signal?: AbortSignal;
  contentType?: string;
  /** 安装包上传 complete 后触发校验并轮询（提交审核前须 PASSED） */
  installerValidation?: {
    appId: number | string;
  };
  onValidationUpdate?: (state: { validationStatus: string; errorCode?: string | null }) => void;
};