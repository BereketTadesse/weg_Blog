import { AppError } from "../middleware/errorHandler.js";
import { TAG_MAX_LENGTH, MAX_TAGS_PER_POST } from "./validationRules.js";

export const TAGS_MESSAGE = `Tags must be 1-${TAG_MAX_LENGTH} characters, at most ${MAX_TAGS_PER_POST} per post`;

/**
 * One tag, the same way for every client:
 * "React JS" -> "react-js", "#Node.js" -> "nodejs", "  AI  " -> "ai".
 * Returns "" when nothing is left (the caller decides if that is an error).
 */
export function normalizeTag(value) {
    return String(value ?? "")
        .trim()
        .toLowerCase()
        .replace(/[\s_]+/g, "-")      // spaces and underscores become "-"
        .replace(/[^a-z0-9-]/g, "")   // keep only a-z, 0-9 and "-"
        .replace(/-+/g, "-")          // "a--b" -> "a-b"
        .replace(/^-|-$/g, "");       // no "-" at the ends
}

/** A single tag from a URL (`/api/tags/:tag`, `?tag=`). Throws 400 if it is not usable. */
export function parseTag(value) {
    const tag = normalizeTag(value);
    if (!tag || tag.length > TAG_MAX_LENGTH) throw new AppError(400, `A tag must be 1-${TAG_MAX_LENGTH} characters (a-z, 0-9, -)`);
    return tag;
}

/**
 * The `tags` field of create/update. Accepts an array, a JSON array string
 * ('["react","hooks"]', what multipart forms send) or "react, hooks".
 * Returns a clean, de-duplicated list; throws 400 on anything else.
 */
export function parseTags(input) {
    let list = input;
    if (typeof input === "string") {
        const text = input.trim();
        if (text.startsWith("[")) {
            try { list = JSON.parse(text); } catch { throw new AppError(400, "tags must be a JSON array or a comma-separated list"); }
        } else {
            list = text ? text.split(",") : [];
        }
    }
    if (!Array.isArray(list) || list.some((tag) => typeof tag !== "string")) {
        throw new AppError(400, "tags must be a list of strings");
    }
    const tags = [...new Set(list.map(normalizeTag).filter(Boolean))];
    if (tags.length > MAX_TAGS_PER_POST || tags.some((tag) => tag.length > TAG_MAX_LENGTH)) {
        throw new AppError(400, TAGS_MESSAGE);
    }
    return tags;
}
