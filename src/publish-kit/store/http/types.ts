/** GET /categories 已启用应用分类 */
export type StoreCategory = {
  id: number;
  name: string;
  englishName: string;
  slug: string;
  sortOrder?: number;
};

export type DeveloperMe = {
  developerId?: number;
  id?: number;
  email?: string;
  displayName?: string;
  bundleIdPrefix?: string;
};

export type UploadMethod =
  | "BACKEND_MULTIPART"
  | "ALIYUN_OSS_STS_MULTIPART"
  | "ALIYUN_OSS_PRESIGNED_MULTIPART";

export type UploadSession = {
  uploadSessionId: string;
  objectKey: string;
  method: UploadMethod;
  uploadUrl?: string | null;
  bucket?: string | null;
  region?: string | null;
  endpoint?: string | null;
  expiresAt?: string;
  partSize?: number | null;
};

export type StoredObject = {
  objectKey: string;
  contentType?: string;
  sizeBytes: number;
  url?: string;
  validationStatus?: string | null;
};

export type PresignedMultipartInit = {
  uploadId: string;
  partSize: number;
  partCount: number;
  expiresAt: string;
};

export type PresignedPartUrl = {
  url: string;
  headers?: Record<string, string>;
  expiresAt?: string;
};

export type AppSummary = {
  id: number | string;
  appName?: string;
  name?: string;
  bundleId: string;
  [key: string]: unknown;
};