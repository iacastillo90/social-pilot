import { describe, expect, it } from "vitest";

import { CLIENT_HEADER, requestHeaders } from "../src/api";

describe("requestHeaders", () => {
  it("does not set Content-Type for FormData uploads (browser adds the multipart boundary)", () => {
    const headers = requestHeaders({ method: "POST", body: new FormData() });
    expect(headers["Content-Type"]).toBeUndefined();
  });

  it("sets JSON Content-Type only for string bodies", () => {
    expect(requestHeaders({ method: "POST", body: JSON.stringify({ a: 1 }) })["Content-Type"]).toBe("application/json");
    expect(requestHeaders({ method: "GET" })["Content-Type"]).toBeUndefined();
  });

  it("always sends the client header the API requires for uploads", () => {
    expect(requestHeaders({ method: "POST", body: new FormData() })[CLIENT_HEADER]).toBe("dashboard");
    expect(requestHeaders()[CLIENT_HEADER]).toBe("dashboard");
  });
});
