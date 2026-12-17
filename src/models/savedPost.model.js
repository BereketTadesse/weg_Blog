import mongoose from "mongoose";

// One document = one user saved one post "for later".
const savedPostSchema = new mongoose.Schema({
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    post: { type: mongoose.Schema.Types.ObjectId, ref: "Post", required: true },
}, { timestamps: { createdAt: true, updatedAt: false } });

// Saving twice keeps one entry. Also serves "is this post saved by me?".
savedPostSchema.index({ user: 1, post: 1 }, { unique: true });
// "My saved posts, newest saved first" with cursor pagination.
savedPostSchema.index({ user: 1, _id: -1 });
// "Delete all saves of a post" when the post is deleted.
savedPostSchema.index({ post: 1 });

const SavedPost = mongoose.model("SavedPost", savedPostSchema);
export default SavedPost;
