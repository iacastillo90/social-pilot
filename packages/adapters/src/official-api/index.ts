import { NotImplementedError } from "@social-pilot/core";

import type { OfficialApiAdapter, PublishPostInput, PublishPostResult } from "../interfaces.js";

export type OfficialApiConfig = {
  accessToken: string;
  apiVersion: string;
};

export class OfficialApiAdapterImpl implements OfficialApiAdapter {
  constructor(private readonly config: OfficialApiConfig) {}

  private validateConfig(): void {
    if (!this.config.accessToken || this.config.accessToken.trim() === "") {
      throw new Error("Missing or empty OAuth access token. Set ACCESS_TOKEN environment variable.");
    }
  }

  async publishPost(_input: PublishPostInput): Promise<PublishPostResult> {
    this.validateConfig();
    void this.config;
    throw new NotImplementedError("OfficialApiAdapter.publishPost");
  }
}
