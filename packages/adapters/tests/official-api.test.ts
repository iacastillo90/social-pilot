import { describe, expect, it } from "vitest";

import { NotImplementedError } from "@social-pilot/core";

import { DEFAULT_LINKEDIN_API_VERSION, BrowserAdapterImpl, OfficialApiAdapterImpl } from "@social-pilot/adapters";

describe("BrowserAdapter", () => {
  describe("read", () => {
    it("throws NotImplementedError (phase B is disabled)", async () => {
      const adapter = new BrowserAdapterImpl();

      await expect(adapter.read("https://linkedin.com")).rejects.toThrow(
        new NotImplementedError("BrowserAdapter.read (phase B is disabled)"),
      );
    });
  });

  describe("act", () => {
    it("throws NotImplementedError (phase B is disabled)", async () => {
      const adapter = new BrowserAdapterImpl();

      await expect(adapter.act("click button")).rejects.toThrow(
        new NotImplementedError("BrowserAdapter.act (phase B is disabled)"),
      );
    });
  });
});

describe("OfficialApiAdapterImpl", () => {
  describe("publishPost", () => {
    it("successfully publishes post to the LinkedIn REST Posts API", async () => {
      const calls: Array<{ url: string; options: RequestInit }> = [];
      const mockFetch = async (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
        calls.push({ url: String(input), options: init ?? {} });
        return new Response(JSON.stringify({ id: "urn:li:share:987654321" }), {
          status: 201,
          headers: {
            "content-type": "application/json",
            "x-restli-id": "urn:li:share:987654321",
          },
        });
      };

      const adapter = new OfficialApiAdapterImpl({
        accessToken: "test-token",
        apiVersion: "202611",
        authorUrn: "urn:li:person:12345",
        fetchFn: mockFetch as typeof fetch,
      });

      const result = await adapter.publishPost({
        text: "Hello world",
        visibility: "PUBLIC",
      });

      expect(result).toEqual({ postUrn: "urn:li:share:987654321" });
      expect(calls).toHaveLength(1);
      const call0 = calls[0];
      expect(call0).toBeDefined();
      expect(call0!.url).toBe("https://api.linkedin.com/rest/posts");
      expect(call0!.options.method).toBe("POST");
      const headers = call0!.options.headers as Record<string, string>;
      expect(headers["Authorization"]).toBe("Bearer test-token");
      expect(headers["Content-Type"]).toBe("application/json");
      expect(headers["X-Restli-Protocol-Version"]).toBe("2.0.0");
      expect(headers["Linkedin-Version"]).toBe("202611");

      const body = JSON.parse(String(call0!.options.body));
      expect(body).toEqual({
        author: "urn:li:person:12345",
        commentary: "Hello world",
        visibility: "PUBLIC",
        distribution: {
          feedDistribution: "MAIN_FEED",
          targetEntities: [],
          thirdPartyDistributionChannels: [],
        },
        lifecycleState: "PUBLISHED",
        isReshareDisabledByAuthor: false,
      });
    });

    it("uploads an image first and references its URN in the post", async () => {
      const calls: Array<{ url: string; options: RequestInit }> = [];
      const mockFetch = async (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
        const url = String(input);
        calls.push({ url, options: init ?? {} });
        if (url.endsWith("/rest/images?action=initializeUpload")) {
          return new Response(
            JSON.stringify({ value: { uploadUrl: "https://upload.linkedin.test/dms/abc", image: "urn:li:image:ABC" } }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url === "https://upload.linkedin.test/dms/abc") {
          return new Response(null, { status: 201 });
        }
        return new Response(null, { status: 201, headers: { "x-restli-id": "urn:li:share:777" } });
      };

      const adapter = new OfficialApiAdapterImpl({
        accessToken: "test-token",
        apiVersion: "202611",
        authorUrn: "urn:li:person:12345",
        fetchFn: mockFetch as typeof fetch,
      });

      const result = await adapter.publishPost({
        text: "Con imagen",
        visibility: "PUBLIC",
        image: { bytes: new Uint8Array([1, 2, 3]), contentType: "image/png", altText: "Gráfico" },
      });

      expect(result).toEqual({ postUrn: "urn:li:share:777" });
      expect(calls.map((c) => `${c.options.method} ${c.url}`)).toEqual([
        "POST https://api.linkedin.com/rest/images?action=initializeUpload",
        "PUT https://upload.linkedin.test/dms/abc",
        "POST https://api.linkedin.com/rest/posts",
      ]);

      const initBody = JSON.parse(String(calls[0]!.options.body));
      expect(initBody).toEqual({ initializeUploadRequest: { owner: "urn:li:person:12345" } });

      const uploadHeaders = calls[1]!.options.headers as Record<string, string>;
      expect(uploadHeaders["Content-Type"]).toBe("image/png");
      expect(uploadHeaders["Authorization"]).toBe("Bearer test-token");

      const postBody = JSON.parse(String(calls[2]!.options.body));
      expect(postBody.content).toEqual({ media: { id: "urn:li:image:ABC", altText: "Gráfico" } });
    });

    it("refreshes access token automatically on 401 Unauthorized and retries post", async () => {
      const calls: Array<{ url: string; options: RequestInit }> = [];
      const mockFetch = async (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
        const url = String(input);
        calls.push({ url, options: init ?? {} });

        if (url.includes("/oauth/v2/accessToken")) {
          return new Response(
            JSON.stringify({
              access_token: "new-access-token",
              refresh_token: "new-refresh-token",
              expires_in: 5184000,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }

        const headers = (init?.headers ?? {}) as Record<string, string>;
        if (headers["Authorization"] === "Bearer expired-token") {
          return new Response(JSON.stringify({ message: "Expired token" }), { status: 401 });
        }

        if (headers["Authorization"] === "Bearer new-access-token") {
          return new Response(JSON.stringify({ id: "urn:li:share:111222333" }), {
            status: 201,
            headers: { "x-restli-id": "urn:li:share:111222333" },
          });
        }

        return new Response(JSON.stringify({ message: "Unauthorized" }), { status: 401 });
      };

      const adapter = new OfficialApiAdapterImpl({
        accessToken: "expired-token",
        refreshToken: "test-refresh-token",
        clientId: "test-client-id",
        clientSecret: "test-client-secret",
        apiVersion: "202611",
        authorUrn: "urn:li:person:12345",
        fetchFn: mockFetch as typeof fetch,
      });

      const result = await adapter.publishPost({
        text: "Refreshing token test",
        visibility: "PUBLIC",
      });

      expect(result).toEqual({ postUrn: "urn:li:share:111222333" });
      expect(calls).toHaveLength(3);
      const [c0, c1, c2] = calls;
      expect(c0?.url).toBe("https://api.linkedin.com/rest/posts");
      expect(c1?.url).toBe("https://www.linkedin.com/oauth/v2/accessToken");
      expect(c2?.url).toBe("https://api.linkedin.com/rest/posts");
      expect((c2?.options.headers as Record<string, string>)["Authorization"]).toBe(
        "Bearer new-access-token",
      );
    });

    it("handles 429 rate limiting with backoff retry", async () => {
      let attempts = 0;
      const mockFetch = async (_input: Parameters<typeof fetch>[0], _init?: RequestInit): Promise<Response> => {
        attempts++;
        if (attempts === 1) {
          return new Response(JSON.stringify({ message: "Rate limit exceeded" }), {
            status: 429,
            headers: { "retry-after": "0" },
          });
        }
        return new Response(JSON.stringify({ id: "urn:li:share:429retry" }), {
          status: 201,
          headers: { "x-restli-id": "urn:li:share:429retry" },
        });
      };

      const adapter = new OfficialApiAdapterImpl({
        accessToken: "test-token",
        apiVersion: "202611",
        authorUrn: "urn:li:person:12345",
        fetchFn: mockFetch as typeof fetch,
        backoffDelayMs: 1,
      });

      const result = await adapter.publishPost({
        text: "Rate limit test",
        visibility: "PUBLIC",
      });

      expect(result).toEqual({ postUrn: "urn:li:share:429retry" });
      expect(attempts).toBe(2);
    });

    it("retries 409 CONFLICT with backoff", async () => {
      let attempts = 0;
      const mockFetch = async (): Promise<Response> => {
        attempts++;
        if (attempts === 1) {
          return new Response(JSON.stringify({ message: "Write conflict" }), { status: 409 });
        }
        return new Response(JSON.stringify({ id: "urn:li:share:409retry" }), {
          status: 201,
          headers: { "x-restli-id": "urn:li:share:409retry" },
        });
      };

      const adapter = new OfficialApiAdapterImpl({
        accessToken: "test-token",
        apiVersion: "202611",
        authorUrn: "urn:li:person:12345",
        fetchFn: mockFetch as typeof fetch,
        backoffDelayMs: 1,
      });

      const result = await adapter.publishPost({ text: "Conflict test", visibility: "PUBLIC" });

      expect(result).toEqual({ postUrn: "urn:li:share:409retry" });
      expect(attempts).toBe(2);
    });

    it("uses the default API version when none is configured", async () => {
      const saved = process.env.LINKEDIN_API_VERSION;
      delete process.env.LINKEDIN_API_VERSION;
      let version: string | undefined;
      const mockFetch = async (_input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
        version = (init?.headers as Record<string, string>)["Linkedin-Version"];
        return new Response("{}", { status: 201, headers: { "x-restli-id": "urn:li:share:1" } });
      };

      try {
        const adapter = new OfficialApiAdapterImpl({
          accessToken: "test-token",
          authorUrn: "urn:li:person:12345",
          fetchFn: mockFetch as typeof fetch,
        });
        await adapter.publishPost({ text: "Default version", visibility: "PUBLIC" });
        expect(version).toBe(DEFAULT_LINKEDIN_API_VERSION);
      } finally {
        if (saved !== undefined) process.env.LINKEDIN_API_VERSION = saved;
      }
    });

    it("honors LINKEDIN_API_VERSION from the environment", async () => {
      const saved = process.env.LINKEDIN_API_VERSION;
      process.env.LINKEDIN_API_VERSION = "202601";
      let version: string | undefined;
      const mockFetch = async (_input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
        version = (init?.headers as Record<string, string>)["Linkedin-Version"];
        return new Response("{}", { status: 201, headers: { "x-restli-id": "urn:li:share:1" } });
      };

      try {
        const adapter = new OfficialApiAdapterImpl({
          accessToken: "test-token",
          authorUrn: "urn:li:person:12345",
          fetchFn: mockFetch as typeof fetch,
        });
        await adapter.publishPost({ text: "Env version", visibility: "PUBLIC" });
        expect(version).toBe("202601");
      } finally {
        if (saved === undefined) delete process.env.LINKEDIN_API_VERSION;
        else process.env.LINKEDIN_API_VERSION = saved;
      }
    });

    it("rejects a non-YYYYMM version before calling LinkedIn", async () => {
      let called = false;
      const mockFetch = async (): Promise<Response> => {
        called = true;
        return new Response("{}", { status: 201 });
      };

      const adapter = new OfficialApiAdapterImpl({
        accessToken: "test-token",
        apiVersion: "v2",
        authorUrn: "urn:li:person:12345",
        fetchFn: mockFetch as typeof fetch,
      });

      await expect(adapter.publishPost({ text: "Bad version", visibility: "PUBLIC" })).rejects.toThrow(
        'Invalid LinkedIn API version "v2": expected YYYYMM (e.g. 202611).',
      );
      expect(called).toBe(false);
    });

    it("throws visible error on 400 Bad Request", async () => {
      const mockFetch = async (): Promise<Response> => {
        return new Response(JSON.stringify({ message: "Invalid payload format" }), { status: 400 });
      };

      const adapter = new OfficialApiAdapterImpl({
        accessToken: "test-token",
        apiVersion: "202611",
        authorUrn: "urn:li:person:12345",
        fetchFn: mockFetch as typeof fetch,
      });

      await expect(
        adapter.publishPost({
          text: "Bad request test",
          visibility: "PUBLIC",
        }),
      ).rejects.toThrow("LinkedIn API error (400): Invalid payload format");
    });

    it("throws visible error on 403 Forbidden", async () => {
      const mockFetch = async (): Promise<Response> => {
        return new Response(JSON.stringify({ message: "Insufficient permissions" }), { status: 403 });
      };

      const adapter = new OfficialApiAdapterImpl({
        accessToken: "test-token",
        apiVersion: "202611",
        authorUrn: "urn:li:person:12345",
        fetchFn: mockFetch as typeof fetch,
      });

      await expect(
        adapter.publishPost({
          text: "Forbidden test",
          visibility: "PUBLIC",
        }),
      ).rejects.toThrow("LinkedIn API error (403): Insufficient permissions");
    });
  });
});

describe("OfficialApiAdapterImpl with missing token", () => {
  it("throws explicit error when token is empty", async () => {
    const adapter = new OfficialApiAdapterImpl({
      accessToken: "",
      apiVersion: "202611",
    });

    await expect(
      adapter.publishPost({
        text: "Hello world",
        visibility: "PUBLIC",
      }),
    ).rejects.toThrow("Missing or empty OAuth access token. Set LINKEDIN_ACCESS_TOKEN environment variable.");
  });

  it("throws explicit error when token is whitespace only", async () => {
    const adapter = new OfficialApiAdapterImpl({
      accessToken: "   ",
      apiVersion: "202611",
    });

    await expect(
      adapter.publishPost({
        text: "Hello world",
        visibility: "PUBLIC",
      }),
    ).rejects.toThrow("Missing or empty OAuth access token. Set LINKEDIN_ACCESS_TOKEN environment variable.");
  });
});
describe("OfficialApiAdapterImpl author URN", () => {
  it("resolves the author URN from /v2/userinfo when none is configured", async () => {
    const saved = process.env.LINKEDIN_AUTHOR_URN;
    delete process.env.LINKEDIN_AUTHOR_URN;
    const calls: string[] = [];
    const bodies: unknown[] = [];
    const mockFetch = async (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith("/v2/userinfo")) {
        return new Response(JSON.stringify({ sub: "abc123" }), { status: 200 });
      }
      bodies.push(JSON.parse(String(init?.body)));
      return new Response("{}", { status: 201, headers: { "x-restli-id": "urn:li:share:1" } });
    };

    try {
      const adapter = new OfficialApiAdapterImpl({ accessToken: "t", fetchFn: mockFetch as typeof fetch });
      await adapter.publishPost({ text: "a", visibility: "PUBLIC" });
      await adapter.publishPost({ text: "b", visibility: "PUBLIC" });

      expect(calls.filter((c) => c.endsWith("/v2/userinfo"))).toHaveLength(1);
      expect(bodies).toHaveLength(2);
      expect((bodies[0] as { author: string }).author).toBe("urn:li:person:abc123");
    } finally {
      if (saved !== undefined) process.env.LINKEDIN_AUTHOR_URN = saved;
    }
  });

  it("fails visibly instead of using an invented URN when userinfo is not available", async () => {
    const saved = process.env.LINKEDIN_AUTHOR_URN;
    delete process.env.LINKEDIN_AUTHOR_URN;
    let posted = false;
    const mockFetch = async (input: Parameters<typeof fetch>[0]): Promise<Response> => {
      if (String(input).endsWith("/v2/userinfo")) {
        return new Response("{}", { status: 403 });
      }
      posted = true;
      return new Response("{}", { status: 201 });
    };

    try {
      const adapter = new OfficialApiAdapterImpl({ accessToken: "t", fetchFn: mockFetch as typeof fetch });
      await expect(adapter.publishPost({ text: "a", visibility: "PUBLIC" })).rejects.toThrow(
        "Cannot resolve author URN",
      );
      expect(posted).toBe(false);
    } finally {
      if (saved !== undefined) process.env.LINKEDIN_AUTHOR_URN = saved;
    }
  });
});
