export type PostVisibility = "PUBLIC" | "CONNECTIONS";

export type PublishPostImage = {
  /** Bytes del archivo, tal cual se suben a la URL firmada de LinkedIn. */
  bytes: Uint8Array;
  /** MIME del archivo: image/jpeg o image/png (la Images API no acepta webp). */
  contentType: string;
  altText?: string;
};

export type PublishPostInput = {
  text: string;
  visibility: PostVisibility;
  image?: PublishPostImage;
  /**
   * Referencia al medio almacenado. Si llega sin `image` resuelta, esta capa no
   * puede leerla: quien ejecuta (dashboard/API) debe adjuntar los bytes.
   */
  imageMediaId?: string;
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
