// Shared by request validation and the database schema.
export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const EMAIL_MAX_LENGTH = 254;
export const POST_CATEGORIES = ["Technology", "Lifestyle", "Business", "Coding", "Other"];
export const POST_STATUSES = ["draft", "published"];
export const SEARCH_MAX_LENGTH = 100;
export const SLUG_MAX_LENGTH = 120;
export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const IMAGE_MIME_TYPES = ["image/jpeg", "image/png"];
export const IMAGE_EXTENSIONS = [".jpg", ".jpeg", ".png"];

// Notification types: the one place they are defined. Use the named keys in
// code (NOTIFICATION_TYPE.FOLLOW), never raw strings, so a typo is a crash at
// startup instead of a silently stored "folow" notification.
export const NOTIFICATION_TYPE = Object.freeze({
    FOLLOW: "follow",   // someone followed you
    LIKE: "like",       // someone liked your post
    COMMENT: "comment", // someone commented on your post
    REPLY: "reply",     // someone replied to your comment
});
export const NOTIFICATION_TYPES = Object.values(NOTIFICATION_TYPE);
