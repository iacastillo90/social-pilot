import type { OfficialApiAdapter, PublishPostInput, PublishPostResult } from "../interfaces.js";

export class FakeAdapter implements OfficialApiAdapter {
  readonly calls: PublishPostInput[] = [];
  #counter = 0;

  async publishPost(input: PublishPostInput): Promise<PublishPostResult> {
    this.calls.push(input);
    this.#counter += 1;
    return { postUrn: `urn:li:share:fake-${this.#counter}` };
  }
}
