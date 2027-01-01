import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// In dev, the Vite server forwards API and WebSocket traffic to the signalling server on :8080.
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/api": "http://localhost:8080",
      "/ws": { target: "ws://localhost:8080", ws: true },
    },
  },
});
