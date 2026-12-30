import { createStoreConfig, type StoreClientOptions, type StoreConfig } from "./config/index.js";
import { HttpClient } from "./http/client.js";
import { DeveloperApi } from "./api/developer.js";
import { AppsApi } from "./api/apps.js";
import { WebOAuthApi } from "./api/web-oauth.js";
import { UploadClient } from "./upload/index.js";
import { PackageClient } from "./package/index.js";
import { StoreSubmission } from "./publish/index.js";

/** Agent Store 发布客户端：使用 AgentOS 用户令牌，经 Plus 提交商店审核 */
export class StoreClient {
  readonly config: StoreConfig;
  readonly developer: DeveloperApi;
  readonly apps: AppsApi;
  readonly webOAuth: WebOAuthApi;
  readonly upload: UploadClient;
  readonly package: PackageClient;
  readonly submission: StoreSubmission;

  private readonly http: HttpClient;
  private disposed = false;

  constructor(input: StoreClientOptions) {
    this.config = createStoreConfig(input);
    this.http = new HttpClient({ config: this.config });
    this.developer = new DeveloperApi(this.http);
    this.apps = new AppsApi(this.http);
    this.webOAuth = new WebOAuthApi(this.http);
    this.upload = new UploadClient(this.http);
    this.package = new PackageClient();
    this.submission = new StoreSubmission(this.developer, this.apps, this.upload, this.package, this.http);
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.http.dispose();
  }
}
