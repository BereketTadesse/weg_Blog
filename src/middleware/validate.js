import { AppError } from "./errorHandler.js";
import { pageOptions } from "../utils/pagination.js";
import { EMAIL_PATTERN, EMAIL_MAX_LENGTH, POST_CATEGORIES, POST_STATUSES, SEARCH_MAX_LENGTH, SLUG_MAX_LENGTH } from "../utils/validationRules.js";

const invalid = (message) => { throw new AppError(400, message); };
const objectIdPattern = /^[a-fA-F0-9]{24}$/;
const tokenPattern = /^[a-f0-9]{64}$/;

function validate(check) {
    return (req, res, next) => {
        try {
            check(req);
            return next();
        } catch (error) {
            return next(error);
        }
    };
}

function body(req) {
    if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
        invalid("Request body must be an object");
    }
    return req.body;
}

function text(value, field, { max, allowEmpty = false } = {}) {
    if (typeof value !== "string") invalid(`${field} must be a string`);
    const trimmed = value.trim();
    if (!allowEmpty && !trimmed) invalid(`${field} is required`);
    if (max !== undefined && trimmed.length > max) invalid(`${field} must not exceed ${max} characters`);
    return trimmed;
}

function email(data) {
    const normalized = text(data.email, "email", { max: EMAIL_MAX_LENGTH }).toLowerCase();
    if (!EMAIL_PATTERN.test(normalized)) invalid("A valid email address is required");
    data.email = normalized;
}

function password(data, newPassword = false) {
    // Passwords are never trimmed or normalized.
    if (typeof data.password !== "string" || data.password.length === 0) {
        invalid("password must be a non-empty string");
    }
    if (newPassword && data.password.length < 8) invalid("Password must be at least 8 characters");
    if (newPassword && Buffer.byteLength(data.password, "utf8") > 72) {
        invalid("Password must not exceed 72 UTF-8 bytes");
    }
}

export const validateRegistration = validate((req) => {
    const data = body(req);
    data.username = text(data.username, "username");
    email(data);
    password(data, true);
    // Client-supplied role is still ignored; registration always assigns user.
});

export const validateLogin = validate((req) => {
    const data = body(req);
    email(data);
    password(data);
});

export const validateEmail = validate((req) => email(body(req)));
export const validateResetPassword = validate((req) => password(body(req), true));

// Express router.param callbacks run before route middleware, including uploads.
export const validateObjectId = (req, res, next, value, name) => {
    if (typeof value !== "string" || !objectIdPattern.test(value)) {
        return next(new AppError(400, `${name} must be a valid MongoDB ID`));
    }
    return next();
};

export const validateToken = (req, res, next, value) => {
    if (typeof value !== "string" || !tokenPattern.test(value)) {
        return next(new AppError(400, "Invalid token format"));
    }
    return next();
};

export const validateSlug = (req, res, next, value) => {
    if (typeof value !== "string" || !value.trim() || value.length > SLUG_MAX_LENGTH) {
        return next(new AppError(400, `slug must be a non-empty string of at most ${SLUG_MAX_LENGTH} characters`));
    }
    return next();
};

function post(req, partial) {
    // Multer supplies an empty body for file-only multipart updates.
    const data = body(req);
    const fields = ["title", "content", "category", "status"];
    if (partial && !fields.some((field) => data[field] !== undefined) && !req.file) {
        invalid("Provide at least one field to update");
    }
    for (const field of fields) {
        if (partial && data[field] === undefined) continue;
        const value = text(data[field], field, field === "title" ? { max: 100 } : {});
        if (field === "category" && !POST_CATEGORIES.includes(value)) invalid("Invalid post category");
        if (field === "status" && !POST_STATUSES.includes(value)) invalid("Invalid post status");
        if (field !== "content") data[field] = value;
    }
}

export const validateCreatePost = validate((req) => post(req, false));
export const validateUpdatePost = validate((req) => post(req, true));
export const validateComment = validate((req) => {
    const data = body(req);
    data.content = text(data.content, "content", { max: 500 });
});

export const validateProfile = validate((req) => {
    const data = body(req);
    const fields = ["fullName", "bio", "birthDate", "location", "aboutMe"];
    if (!fields.some((field) => data[field] !== undefined) && !req.file) {
        invalid("Provide at least one profile field to update");
    }
    for (const field of ["fullName", "bio", "location", "aboutMe"]) {
        if (data[field] !== undefined) {
            data[field] = text(data[field], field, { allowEmpty: true, ...(field === "bio" ? { max: 500 } : {}) });
        }
    }
    if (data.birthDate === "" || data.birthDate === null) {
        data.birthDate = null;
    } else if (data.birthDate !== undefined) {
        const value = data.birthDate;
        if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
            invalid("birthDate must use YYYY-MM-DD format");
        }
        const date = new Date(`${value}T00:00:00.000Z`);
        if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
            invalid("birthDate must be a valid calendar date");
        }
    }
});

export const validatePostList = validate((req) => {
    pageOptions(req.query);
});

export const validatePagination = validatePostList;

export const validateNotificationList = validate((req) => {
    pageOptions(req.query);
    const { unread } = req.query;
    if (unread !== undefined && unread !== "true" && unread !== "false") invalid("unread must be true or false");
});

export const validateNewPosts = validate((req) => {
    if (typeof req.query.latestid !== "string" || !objectIdPattern.test(req.query.latestid)) {
        invalid("latestid must be a valid MongoDB ID");
    }
});

export const validateSearch = validate((req) => {
    const query = req.query.q;
    // Searched as plain text (special characters are escaped by the controller).
    text(query, "q", { max: SEARCH_MAX_LENGTH });
});
