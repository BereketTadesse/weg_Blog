import express from "express";
import protect, { optionalAuth } from "../middleware/auth.js";
import { validatePopularTags, validateTag } from "../middleware/validate.js";
import { getTag, getPopularTags, getFollowedTags, followTag, unfollowTag } from "../controller/tag.controller.js";

const router = express.Router();

router.param("tag", validateTag);

// Fixed paths first, so "popular" and "following" are not read as tag names.
router.route("/popular").get(validatePopularTags, getPopularTags);
router.route("/following").get(protect, getFollowedTags);
router.route("/:tag").get(optionalAuth, getTag);
router.route("/:tag/follow").post(protect, followTag);
router.route("/:tag/follow").delete(protect, unfollowTag);

export default router;
