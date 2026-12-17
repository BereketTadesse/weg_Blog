import multer from "multer";
import { extname } from "node:path";
import { AppError } from "./errorHandler.js";
import { IMAGE_MAX_BYTES, IMAGE_MIME_TYPES, IMAGE_EXTENSIONS, POST_IMAGE_MIME_TYPES, POST_IMAGE_EXTENSIONS } from "../utils/validationRules.js";

const MAX_MB = IMAGE_MAX_BYTES / (1024 * 1024);
const IMAGE_KINDS = "JPG or PNG";
const POST_IMAGE_KINDS = "JPG, PNG, WebP or GIF";
export const UNSUPPORTED_IMAGE_MESSAGE = `Unsupported file type. Upload a ${IMAGE_KINDS} image`;
export const IMAGE_TOO_LARGE_MESSAGE = `Image is too large. Maximum size is ${MAX_MB} MB`;

export const UNSUPPORTED_POST_IMAGE_MESSAGE = `Unsupported file type. Upload a ${POST_IMAGE_KINDS} image`;

// Mimetype and filename are client-supplied, so this is a fast pre-check;
// the storage provider still verifies the actual image content.
const imageFilter = ({ mimeTypes, extensions, message }) => (req, file, cb) => {
    const ext = extname(file.originalname || "").toLowerCase();
    if (mimeTypes.includes(file.mimetype) && extensions.includes(ext)) return cb(null, true);
    cb(new AppError(415, message));
};

function toPublicError(error, field, kinds) {
    if (error instanceof AppError) return error;
    if (error?.name === "MulterError") {
        switch (error.code) {
            case "LIMIT_FILE_SIZE": return new AppError(413, IMAGE_TOO_LARGE_MESSAGE);
            case "LIMIT_FILE_COUNT": return new AppError(400, "Only one image can be uploaded");
            case "LIMIT_UNEXPECTED_FILE": return new AppError(400, `Upload the image in the "${field}" field`);
            default: return new AppError(400, "Invalid file upload");
        }
    }
    // Cloudinary rejects content it cannot read as an allowed image with HTTP 400.
    if (error?.http_code === 400) return new AppError(415, `Unsupported or unreadable image. Upload a valid ${kinds}`);
    return error;
}

// Returns an object exposing .single(field), like a Multer instance, whose errors
// are converted to safe AppErrors with specific status codes.
// Default: JPG/PNG (profile pictures). Post images pass the wider list.
export const POST_IMAGE_OPTIONS = Object.freeze({
    mimeTypes: POST_IMAGE_MIME_TYPES, extensions: POST_IMAGE_EXTENSIONS,
    message: UNSUPPORTED_POST_IMAGE_MESSAGE, kinds: POST_IMAGE_KINDS,
});

export function createImageUpload(storage, {
    mimeTypes = IMAGE_MIME_TYPES, extensions = IMAGE_EXTENSIONS, message = UNSUPPORTED_IMAGE_MESSAGE, kinds = IMAGE_KINDS,
} = {}) {
    // Busboy flags a file whose size *equals* the limit as truncated, so allow one
    // extra byte to accept files of exactly IMAGE_MAX_BYTES.
    const limits = { fileSize: IMAGE_MAX_BYTES + 1, files: 1 };
    const multerUpload = multer({ storage, fileFilter: imageFilter({ mimeTypes, extensions, message }), limits });
    return {
        single: (field) => {
            const handler = multerUpload.single(field);
            return (req, res, next) => handler(req, res, (error) => next(error && toPublicError(error, field, kinds)));
        },
    };
}
