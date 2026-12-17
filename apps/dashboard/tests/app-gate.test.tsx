// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "../src/App";
import { getToken } from "../src/api";

const TOKEN = "clave-de-prueba-1234567890";

/** Backend falso: sin la clave correcta todo da 401; con ella, respuestas vacías. */
function fakeBackend() {
  const seen: Array<{ path: string; auth: string | null }> = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const auth = new Headers(init?.headers).get("authorization");
    seen.push({ path: url.pathname, auth });
    if (auth !== `Bearer ${TOKEN}`) {
      return new Response(JSON.stringify({ error: "Falta la clave de acceso." }), { status: 401, headers: { "content-type": "application/json" } });
    }
    if (url.pathname === "/api/config") {
      return Response.json({ timezone: "America/Santiago", actionTtlMinutes: 1440, publishingEnabled: false, authRequired: true, networks: {} });
    }
    return Response.json([]);
  });
  return { fetchMock, seen };
}

beforeEach(() => {
  localStorage.clear();
  window.location.hash = "";
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("App access gate", () => {
  it("asks for the access key on 401 and enters once it is right", async () => {
    const { fetchMock, seen } = fakeBackend();
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);
    const input = await screen.findByLabelText("Clave de acceso");
    expect(seen.find((call) => call.path === "/api/config")).toMatchObject({ auth: null });

    fireEvent.change(input, { target: { value: `  ${TOKEN}  ` } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Entrar" }));
    });

    expect(getToken()).toBe(TOKEN);
    await vi.waitFor(() => expect(screen.queryByLabelText("Clave de acceso")).toBeNull());
    expect(seen.filter((call) => call.path === "/api/config").at(-1)?.auth).toBe(`Bearer ${TOKEN}`);
  });

  it("keeps the key out of the URL and only in local storage", async () => {
    const { fetchMock, seen } = fakeBackend();
    vi.stubGlobal("fetch", fetchMock);
    localStorage.setItem("social-pilot.token", TOKEN);
    render(<App />);
    await vi.waitFor(() => expect(seen.some((call) => call.path === "/api/config")).toBe(true));
    expect(seen.every((call) => call.auth === `Bearer ${TOKEN}`)).toBe(true);
    expect(screen.queryByLabelText("Clave de acceso")).toBeNull();
    expect(seen.every((call) => !call.path.includes(TOKEN))).toBe(true);
    expect(window.location.href).not.toContain(TOKEN);
  });
});
