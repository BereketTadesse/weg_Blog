// Single place that loads configuration. Import this module first (index.js
// does), so every other module sees the variables when it is evaluated.
import dotenv from "dotenv";
import { fileURLToPath } from "node:url";

// Resolved from this file, so it works no matter which folder the app starts in.
// Variables already set by the host (e.g. in production) take precedence.
dotenv.config({ path: fileURLToPath(new URL("../.env", import.meta.url)), quiet: true });

export const REQUIRED_ENV = [
    "MONGODB_URI",
    "JWT_SECRET",
    "BREVO_API_KEY",
    "BREVO_SENDER_EMAIL",
    "CLOUDINARY_CLOUD_NAME",
    "CLOUDINARY_API_KEY",
    "CLOUDINARY_API_SECRET",
];

export function assertRequiredEnv(env = process.env) {
    const missing = REQUIRED_ENV.filter((name) => !env[name]?.trim());
    if (missing.length) {
        throw new Error(`Missing environment variables: ${missing.join(", ")}. Copy src/.env.example to src/.env and fill them in.`);
    }
}
