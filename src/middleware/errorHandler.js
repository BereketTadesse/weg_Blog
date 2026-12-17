// Only explicitly authored application messages are safe to expose to clients.
export class AppError extends Error {
    constructor(statusCode, message) {
        super(message);
        this.name = "AppError";
        this.statusCode = statusCode;
    }
}

export const notFound = (req, res, next) => {
    next(new AppError(404, "Route not found"));
};

export const errorHandler = (error, req, res, next) => {
    if (res.headersSent) return next(error);

    let statusCode = 500;
    let message = "Internal server error";
    if (error instanceof AppError && Number.isInteger(error.statusCode) &&
        error.statusCode >= 400 && error.statusCode <= 599) {
        statusCode = error.statusCode;
        message = error.message;
    } else if (error?.code === 11000) {
        statusCode = 409;
        message = "A record with that unique value already exists";
    } else if (["ValidationError", "CastError"].includes(error?.name)) {
        statusCode = 400;
        message = "Invalid request data";
    } else if (error?.name === "VersionError") {
        statusCode = 409;
        message = "This record changed. Please retry your request";
    } else if (["MongoNetworkError", "MongoNetworkTimeoutError", "MongoServerSelectionError", "MongooseServerSelectionError"].includes(error?.name)) {
        statusCode = 503;
        message = "Database temporarily unavailable";
    } else if (error?.type === "entity.parse.failed") {
        statusCode = 400;
        message = "Invalid JSON request body";
    } else if (error?.type === "entity.too.large") {
        statusCode = 413;
        message = "Request body is too large";
    } else if (error?.name === "MulterError") {
        statusCode = 400;
        message = "Invalid file upload";
    } else if (["JsonWebTokenError", "TokenExpiredError", "NotBeforeError"].includes(error?.name)) {
        statusCode = 401;
        message = "Unauthorized";
    }

    if (statusCode >= 500) {
        // No request bodies, cookies, or URLs (which may contain tokens) in logs.
        console.error("Request failed:", error);
    }
    return res.status(statusCode).json({ success: false, message });
};
