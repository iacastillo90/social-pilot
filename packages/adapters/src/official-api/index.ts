import { NotImplementedError } from "@social-pilot/core";

import type { OfficialApiAdapter, PublishPostInput, PublishPostResult } from "../interfaces.js";

export type OfficialApiConfig = {
  accessToken: string;
  apiVersion: string;
};

export class OfficialApiAdapterImpl implements OfficialApiAdapter {
  constructor(private readonly config: OfficialApiConfig) {}

  async publishPost(_input: PublishPostInput): Promise<PublishPostResult> {
    void this.config;
    throw new NotImplementedError("OfficialApiAdapter.publishPost");
  }
}
