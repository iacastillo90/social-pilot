export type PostVisibility = "PUBLIC" | "CONNECTIONS";

export type PublishPostInput = {
  text: string;
  visibility: PostVisibility;
};

export type PublishPostResult = {
  postUrn: string;
};

export interface OfficialApiAdapter {
  publishPost(input: PublishPostInput): Promise<PublishPostResult>;
}

export interface BrowserAdapter {
  read(_target: string): Promise<never>;
  act(_target: string): Promise<never>;
}
