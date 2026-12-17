import { POST_CATEGORIES, POST_STATUSES, SLUG_MAX_LENGTH } from "../utils/validationRules.js";
import mongoose from "mongoose";
import crypto from "node:crypto";

const postSchema = new mongoose.Schema({
    title: {
        type: String,
        required: [true, "Post title is required"],
        trim: true,
        maxlength: [100, "Title cannot be more than 100 characters"]
    },
    slug: {
        type: String,
        required: true,
        unique: true,
        lowercase: true,
        maxlength: SLUG_MAX_LENGTH
    },
    content: {
        type: String,
        required: [true, "Post content is required"]
    },
    featuredImage: {
        type: String, 
        default: "https://via.placeholder.com/1200x600?text=No+Image+Provided"
    },
    author: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User", 
        required: true
    },
    category: {
        type: String,
        enum: POST_CATEGORIES,
        default: "Other"
    },
    // We store User IDs in these arrays to track WHO liked/disliked
    likes: [
        {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User"
        }
    ],
    dislikes: [
        {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User"
        }
    ],
    status: {
        type: String,
        enum: POST_STATUSES,
        default: "draft"
    },
    views: {
        type: Number,
        default: 0
    },
    shareCount: {
        type: Number,
        default: 0
    }
}, { 
    timestamps: true,
    // These two lines are CRUCIAL for showing comments later
    toJSON: { virtuals: true },
    toObject: { virtuals: true }
});

/**
 * 1. SLUG GENERATION MIDDLEWARE
 * This runs automatically before the post is validated/saved.
 * It turns "My First Blog!" into "my-first-blog"
 */
postSchema.index({
   title : "text",
    content : "text",
    category : "text"
});
postSchema.index({ status: 1, _id: -1 });
postSchema.index({ author: 1, status: 1, _id: -1 });

/**
 * 1. SLUG GENERATION
 * Unicode-aware: "ሰላም ዓለም" -> "ሰላም-ዓለም", "Café au lait!" -> "café-au-lait".
 * The slug is created once, when the post is first saved. Later title edits
 * keep it, so shared links never break. Duplicate titles get a random suffix.
 */
export function slugify(text) {
    return String(text ?? "")
        .normalize("NFKC")
        .toLowerCase()
        .replace(/['\u2019]/g, "")              // "don't" -> "dont"
        .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")   // any other run of non-letters/digits -> "-"
        .replace(/^-+|-+$/g, "")
        .slice(0, 100)
        .replace(/-+$/, "") || "post";        // e.g. an emoji-only title
}

export const randomSlugSuffix = () => crypto.randomBytes(3).toString("hex");

postSchema.pre("validate", async function () {
    if (!this.isNew || this.slug || !this.title) return;
    const base = slugify(this.title);
    const taken = await this.constructor.exists({ slug: base });
    this.slug = taken ? `${base}-${randomSlugSuffix()}` : base;
});

/**
 * Saves a new post, retrying with a fresh slug suffix if another request
 * claimed the same slug between the check above and the insert.
 */
postSchema.methods.saveWithUniqueSlug = async function (attempts = 3) {
    for (let attempt = 1; ; attempt++) {
        try {
            return await this.save();
        } catch (error) {
            if (error?.code !== 11000 || !error.keyPattern?.slug || attempt >= attempts) throw error;
            this.slug = `${slugify(this.title)}-${randomSlugSuffix()}`;
        }
    }
};

/**
 * 2. VIRTUAL FOR COMMENTS
 * This tells Mongoose: "Go look in the Comment collection 
 * and find every comment where the 'post' ID matches my '_id'."
 */
postSchema.virtual('comments', {
    ref: 'Comment',
    foreignField: 'post',
    localField: '_id'
});

const Post = mongoose.model("Post", postSchema);
export default Post;
