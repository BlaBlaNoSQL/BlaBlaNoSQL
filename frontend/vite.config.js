import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// https://vite.dev/config/
export default defineConfig({
    plugins: [react()],
    // One .env for the whole project, at the repository root (see .env.example).
    // Only the variables prefixed with VITE_ end up in the bundle.
    envDir: "..",
});
