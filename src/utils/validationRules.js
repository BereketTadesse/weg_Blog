// Shared by request validation and the database schema.
export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const EMAIL_MAX_LENGTH = 254;
export const POST_CATEGORIES = ["Technology", "Lifestyle", "Business", "Coding", "Other"];
export const POST_STATUSES = ["draft", "published"];
export const SEARCH_MAX_LENGTH = 100;
export const SLUG_MAX_LENGTH = 120;
// Usernames appear in profile links (/@username): 3-30 letters, numbers or _.
// Unique ignoring upper/lower case ("Abebe" and "abebe" are the same name).
export const USERNAME_PATTERN = /^[A-Za-z0-9_]{3,30}$/;
export const USERNAME_RULE_MESSAGE = "Username must be 3-30 characters: letters, numbers and _ only";
export const CASE_INSENSITIVE = Object.freeze({ locale: "en", strength: 2 });
export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const IMAGE_MIME_TYPES = ["image/jpeg", "image/png"];
export const IMAGE_EXTENSIONS = [".jpg", ".jpeg", ".png"];
// Pictures for posts (body images and featured image) may also be WebP or GIF.
export const POST_IMAGE_MIME_TYPES = [...IMAGE_MIME_TYPES, "image/webp", "image/gif"];
export const POST_IMAGE_EXTENSIONS = [...IMAGE_EXTENSIONS, ".webp", ".gif"];

// Tags (topics) on posts. Normalised by src/utils/tags.js.
export const TAG_MAX_LENGTH = 30;
export const MAX_TAGS_PER_POST = 5;
export const MAX_FOLLOWED_TAGS = 100;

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

// Post activity log (used for trending). A like or share, with the time it happened.
export const ACTIVITY_TYPE = Object.freeze({
    LIKE: "like",
    SHARE: "share",
});
export const ACTIVITY_TYPES = Object.values(ACTIVITY_TYPE);

// Trending: how much each action is worth, and which time windows exist.
export const TRENDING_WEIGHTS = Object.freeze({ [ACTIVITY_TYPE.LIKE]: 1, [ACTIVITY_TYPE.SHARE]: 3 });
const HOUR = 60 * 60 * 1000;
export const TRENDING_PERIODS = Object.freeze({ day: 24 * HOUR, week: 7 * 24 * HOUR, month: 30 * 24 * HOUR, all: null });
export const ACTIVITY_RETENTION_DAYS = 90; // longer than the longest window ("month")

// Trending writers: each published post in the period is worth this much,
// but only the first few count, so posting a lot cannot replace real likes.
export const TRENDING_POST_WEIGHT = 2;
export const TRENDING_MAX_COUNTED_POSTS = 5;
