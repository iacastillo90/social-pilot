import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// En desarrollo, /api se redirige a la API local (pnpm --filter @social-pilot/api start)
// y /voice al servidor de voz.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": process.env.API_URL ?? "http://127.0.0.1:8787",
      // Voz: corré el servidor de voz con VOICE_ALLOWED_ORIGINS=http://localhost:5173.
      "/voice": { target: process.env.VOICE_URL ?? "ws://127.0.0.1:8790", ws: true },
    },
  },
});
