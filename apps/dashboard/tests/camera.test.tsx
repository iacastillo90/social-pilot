// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../src/api";
import { cameraError, fitWithin, snapPhoto } from "../src/camera/camera";
import { addPerson, loadGreeting, loadPeople, saveGreeting, setGreetingByVoice } from "../src/camera/faces";
import { CameraIndicator, useFaceGreeting } from "../src/camera/greeting";
import { ChatView } from "../src/Chat";
import { CameraTab } from "../src/settings/Camera";
import type { ToastFn } from "../src/ui";

const detect = vi.hoisted(() => vi.fn());
vi.mock("../src/camera/face-engine", () => ({ loadFaceEngine: async () => ({ detect }) }));

const face = (value: number) => Object.assign(new Float32Array(128), { 0: value });
const getUserMedia = vi.fn();
const tracks: { stop: ReturnType<typeof vi.fn>; readyState: string }[] = [];

function setHidden(hidden: boolean) {
  Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  localStorage.clear();
  tracks.length = 0;
  detect.mockReset().mockResolvedValue([]);
  getUserMedia.mockReset().mockImplementation(async () => {
    const track = { readyState: "live", stop: vi.fn(() => void (track.readyState = "ended")) };
    tracks.push(track);
    return { getTracks: () => [track], getVideoTracks: () => [track] };
  });
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
  Object.defineProperty(HTMLMediaElement.prototype, "srcObject", { configurable: true, writable: true, value: null });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  setHidden(false);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const live = () => tracks.filter((t) => t.readyState === "live").length;

function Greeting({ toast }: { toast: ToastFn }) {
  return <CameraIndicator status={useFaceGreeting(true, toast)} />;
}

describe("saludo por cara", () => {
  it("apagado no toca la cámara, tampoco si está encendido y no hay caras", async () => {
    addPerson("Ana", [face(0)]);
    const { unmount } = render(<Greeting toast={vi.fn()} />);
    unmount();
    localStorage.clear();
    saveGreeting({ enabled: true, speak: false });
    render(<Greeting toast={vi.fn()} />);
    await act(async () => undefined);
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("saluda una vez, muestra el aviso, cierra la cámara al ocultar la pestaña y al apagarlo", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    addPerson("Ana", [face(0)]);
    saveGreeting({ enabled: true, speak: false });
    detect.mockResolvedValue([face(0.1), face(5)]);
    const toast = vi.fn<ToastFn>();
    render(<Greeting toast={toast} />);
    await screen.findByText("Cámara encendida");
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast.mock.calls[0]?.[0]).toMatch(/^Buen[oa]s .+, Ana$/);
    expect(live()).toBe(1);

    act(() => setHidden(true));
    expect(screen.getByText("Cámara en pausa")).toBeTruthy();
    expect(live()).toBe(0);
    const looks = detect.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(detect.mock.calls.length).toBe(looks);

    act(() => setHidden(false));
    await screen.findByText("Cámara encendida");
    expect(live()).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Apagar el saludo por cara" }));
    expect(live()).toBe(0);
    expect(loadGreeting().enabled).toBe(false);
    expect(screen.queryByText(/Cámara/)).toBeNull();
  });

  it("sin permiso se apaga solo y lo dice", async () => {
    addPerson("Ana", [face(0)]);
    saveGreeting({ enabled: true, speak: false });
    getUserMedia.mockRejectedValue(new DOMException("no", "NotAllowedError"));
    const toast = vi.fn<ToastFn>();
    render(<Greeting toast={toast} />);
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.stringContaining("No hay permiso"), expect.anything()));
    expect(loadGreeting().enabled).toBe(false);
  });
});

describe("Ajustes > Cámara", () => {
  it("pide permiso, junta las muestras de una sola cara, apaga la cámara y permite borrarla", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // Primero nadie, después dos personas: ninguna de esas miradas cuenta.
    detect.mockResolvedValueOnce([]).mockResolvedValueOnce([face(0), face(3)]).mockResolvedValue([face(0)]);
    render(<CameraTab toast={vi.fn()} />);
    expect((screen.getByLabelText("Saludarme cuando me vea") as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Registrar una cara" }));
    fireEvent.change(screen.getByLabelText("Nombre"), { target: { value: "Ana" } });
    const start = screen.getByRole("button", { name: "Registrar con la cámara" }) as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/me dio permiso/));
    fireEvent.click(start);
    await act(() => vi.advanceTimersByTimeAsync(6_000));

    expect(loadPeople()).toMatchObject([{ name: "Ana" }]);
    expect(loadPeople()[0]?.samples).toHaveLength(5);
    expect(detect).toHaveBeenCalledTimes(7);
    expect(live()).toBe(0);

    fireEvent.click(screen.getByLabelText("Saludarme cuando me vea"));
    expect(loadGreeting().enabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Borrar la cara de Ana" }));
    expect(loadPeople()).toEqual([]);
    expect(loadGreeting().enabled).toBe(false);
  });
});

describe("foto en el chat", () => {
  it("abre la cámara con un clic, la apaga al sacar la foto y la manda con la pregunta", async () => {
    vi.spyOn(api.chat, "list").mockResolvedValue([]);
    vi.spyOn(api, "actions").mockResolvedValue([]);
    vi.spyOn(api.chat, "get").mockRejectedValue(new Error("no hace falta"));
    const send = vi.spyOn(api.chat, "send").mockResolvedValue(undefined);
    // happy-dom no trae las medidas del video.
    Object.defineProperties(HTMLVideoElement.prototype, {
      videoWidth: { configurable: true, value: 2560 },
      videoHeight: { configurable: true, value: 1440 },
    });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: vi.fn() } as never);
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/jpeg;base64,/9j/AAAA");
    HTMLElement.prototype.scrollIntoView = vi.fn();

    render(<ChatView sub="" toast={vi.fn()} onChanged={vi.fn()} />);
    await act(async () => undefined);
    expect(getUserMedia).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Sacar una foto" }));
    const shoot = screen.getByRole("button", { name: "Sacar foto" }) as HTMLButtonElement;
    await waitFor(() => expect(shoot.disabled).toBe(false));
    fireEvent.click(shoot);
    expect(screen.getByAltText("Foto que vas a enviar")).toBeTruthy();
    expect(live()).toBe(0);
    expect(send).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]?.[0]).toEqual({ message: "¿Qué es esto?", photo: "/9j/AAAA" });
  });

  it("la foto pedida hablando abre la cámara, la apaga y nunca se saca con la pestaña oculta", async () => {
    Object.defineProperties(HTMLVideoElement.prototype, {
      videoWidth: { configurable: true, value: 1280 },
      videoHeight: { configurable: true, value: 720 },
    });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: vi.fn() } as never);
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/jpeg;base64,/9j/AAAA");
    expect((await snapPhoto()).data).toBe("/9j/AAAA");
    expect(tracks).toHaveLength(1);
    expect(live()).toBe(0);

    setHidden(true);
    await expect(snapPhoto()).rejects.toThrow(/a la vista/);
    expect(tracks).toHaveLength(1);
  });

  it("el saludo se enciende hablando solo si hay una cara registrada", () => {
    expect(() => setGreetingByVoice(true)).toThrow(/registra tu cara/);
    addPerson("Ana", [face(0)]);
    setGreetingByVoice(true);
    expect(loadGreeting().enabled).toBe(true);
    setGreetingByVoice(false);
    expect(loadGreeting().enabled).toBe(false);
  });

  it("achica la foto sin deformarla y explica los errores de la cámara", () => {
    expect(fitWithin(2560, 1440)).toEqual({ width: 1280, height: 720 });
    expect(fitWithin(640, 480)).toEqual({ width: 640, height: 480 });
    expect(cameraError(new DOMException("", "NotFoundError"))).toMatch(/ninguna cámara/);
    expect(cameraError(new DOMException("", "NotReadableError"))).toMatch(/Otra aplicación/);
  });
});
