// Robot-facing pages, at the root (not under /api): the frontend's vercel.json
// forwards /sitemap.xml, /rss.xml, /rss/... and link-preview robots here.
import express from "express";
import { validateSlug } from "../middleware/validate.js";
import { sharePost, shareProfile, sitemap, siteFeed, tagFeed, userFeed } from "../controller/seo.controller.js";

const router = express.Router();

router.param("slug", validateSlug);

router.route("/share/post/:slug").get(sharePost);
router.route("/share/profile/:username").get(shareProfile);
router.route("/sitemap.xml").get(sitemap);
router.route("/rss.xml").get(siteFeed);
router.route("/rss/tag/:tag").get(tagFeed);
router.route("/rss/user/:username").get(userFeed);

export default router;
