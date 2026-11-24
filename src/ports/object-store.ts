/** Where exports are kept: S3 in production, SeaweedFS in development. */
export interface ObjectStore {
  put(key: string, body: string, contentType: string): Promise<void>;
  /** A GET URL that stops working after the given seconds. */
  signedGetUrl(key: string, seconds: number): Promise<string>;
}
