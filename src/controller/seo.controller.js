// Pages for robots, not people: link previews (Telegram, WhatsApp, X, ...),
// the sitemap for search engines, and RSS feeds for feed readers.
// These robots do not run JavaScript, so they cannot read the React app;
// here every page already contains the post's or user's details.
import Post from "../models/post.model.js";
import User from "../models/user.model.js";
import { SITE_NAME, SITE_DESCRIPTION, DEFAULT_SHARE_IMAGE, siteLinks } from "../config/site.js";
import { summarize } from "../utils/summary.js";
import { normalizeTag } from "../utils/tags.js";
import { CASE_INSENSITIVE, USERNAME_PATTERN } from "../utils/validationRules.js";

const FEED_SIZE = 20;
const SITEMAP_MAX_POSTS = 40000; // one sitemap file may list at most 50,000 addresses
const CACHE = "public, max-age=600"; // robots and feed readers may keep a copy for 10 minutes

// ---------- helpers ----------

// Escapes text for HTML and XML, and removes control characters XML forbids.
// Everything from the database goes through this: a post title must never
// be able to add tags or scripts to these pages.
export const escape = (value) => String(value ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const isWebUrl = (value) => typeof value === "string" && /^https?:\/\//i.test(value);

/**
 * The picture a link preview shows. Cloudinary pictures are resized to
 * 1200x630 JPG (the size and format every app accepts). Missing pictures and
 * the old placeholder service fall back to the site's default image.
 */
export function shareImage(url, { square = false } = {}) {
    if (!isWebUrl(url) || url.includes("via.placeholder.com")) return { url: DEFAULT_SHARE_IMAGE, sized: false };
    const marker = "/image/upload/";
    const at = url.indexOf(marker);
    if (!url.includes("res.cloudinary.com") || at === -1) return { url, sized: false };
    // Drop earlier size/format settings (they come before the version "v123/").
    let rest = url.slice(at + marker.length);
    const version = rest.match(/(^|\/)(v\d+\/.*)$/);
    if (version) rest = version[2];
    const size = square ? "c_fill,g_auto,w_600,h_600" : "c_fill,g_auto,w_1200,h_630";
    return { url: `${url.slice(0, at)}${marker}${size},q_auto,f_jpg/${rest}`, sized: true, square };
}

const authorName = (author) => author?.profileDetail?.fullName?.trim() || author?.username || SITE_NAME;

function sharePage({ status = 200, title, description, url, image, type, extraMeta = [], heading }) {
    const fullTitle = title === SITE_NAME ? SITE_NAME : `${title} | ${SITE_NAME}`;
    const meta = [
        ["name", "description", description],
        ["property", "og:site_name", SITE_NAME],
        ["property", "og:type", type],
        ["property", "og:title", title],
        ["property", "og:description", description],
        ["property", "og:url", url],
        ["property", "og:image", image.url],
        ...(image.sized ? [
            ["property", "og:image:width", image.square ? "600" : "1200"],
            ["property", "og:image:height", image.square ? "600" : "630"],
        ] : []),
        ["property", "og:image:alt", title],
        ["name", "twitter:card", image.square ? "summary" : "summary_large_image"],
        ["name", "twitter:title", title],
        ["name", "twitter:description", description],
        ["name", "twitter:image", image.url],
        ...extraMeta,
    ];
    const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(fullTitle)}</title>
<link rel="canonical" href="${escape(url)}">
${meta.map(([attr, key, value]) => `<meta ${attr}="${key}" content="${escape(value)}">`).join("\n")}
<meta http-equiv="refresh" content="0; url=${escape(url)}">
</head>
<body>
<h1>${escape(heading ?? title)}</h1>
<p>${escape(description)}</p>
<p><a href="${escape(url)}">Open on ${escape(SITE_NAME)}</a></p>
</body>
</html>
`;
    return { status, html };
}

const notFoundPage = () => sharePage({
    status: 404, title: SITE_NAME, description: SITE_DESCRIPTION, url: siteLinks.home(),
    image: shareImage(null), type: "website",
});

const send = (res, { status, html }) => res.status(status).set("Cache-Control", CACHE).type("html").send(html);

const findUserByName = (username) => (typeof username === "string" && USERNAME_PATTERN.test(username)
    ? User.findOne({ username }, "username profileDetail", { collation: CASE_INSENSITIVE }).lean()
    : null);

// ---------- share previews ----------

// GET /share/post/:slug  -  does NOT count a view: robots are not readers.
const sharePost = async (req, res, next) => {
    try {
        const slug = String(req.params.slug).normalize("NFKC").toLowerCase();
        const post = await Post.findOne({ slug, status: "published" })
            .select("title content summary featuredImage tags slug createdAt updatedAt author")
            .populate("author", "username profileDetail.fullName").lean();
        if (!post) return send(res, notFoundPage());
        return send(res, sharePage({
            title: post.title,
            description: summarize(post),
            url: siteLinks.post(post.slug),
            image: shareImage(post.featuredImage),
            type: "article",
            extraMeta: [
                ["property", "article:published_time", post.createdAt?.toISOString()],
                ["property", "article:modified_time", post.updatedAt?.toISOString()],
                ["property", "article:author", authorName(post.author)],
                ...(post.tags ?? []).map((tag) => ["property", "article:tag", tag]),
            ],
        }));
    } catch (error) { return next(error); }
};

// GET /share/profile/:username
const shareProfile = async (req, res, next) => {
    try {
        const user = await findUserByName(req.params.username);
        if (!user) return send(res, notFoundPage());
        const name = authorName(user);
        const bio = user.profileDetail?.bio?.trim();
        const picture = shareImage(user.profileDetail?.profilePic, { square: true });
        return send(res, sharePage({
            title: name === user.username ? `@${user.username}` : `${name} (@${user.username})`,
            description: bio || `Read posts by ${name} on ${SITE_NAME}.`,
            url: siteLinks.profile(user.username),
            image: picture.sized ? picture : shareImage(null),
            type: "profile",
            extraMeta: [["property", "profile:username", user.username]],
        }));
    } catch (error) { return next(error); }
};

// ---------- sitemap ----------

// GET /sitemap.xml  -  every public page search engines should know about.
const sitemap = async (req, res, next) => {
    try {
        const posts = await Post.find({ status: "published" }).select("slug author tags updatedAt")
            .sort({ _id: -1 }).limit(SITEMAP_MAX_POSTS).lean();

        // Writers' profiles (latest change = their newest post update) and topics.
        const lastByAuthor = new Map();
        const lastByTag = new Map();
        const newer = (map, key, date) => { if (!map.has(key) || map.get(key) < date) map.set(key, date); };
        for (const post of posts) {
            newer(lastByAuthor, String(post.author), post.updatedAt);
            for (const tag of post.tags ?? []) newer(lastByTag, tag, post.updatedAt);
        }
        const authors = await User.find({ _id: { $in: [...lastByAuthor.keys()] } }).select("username").lean();

        const entries = [
            { loc: siteLinks.home(), lastmod: posts.reduce((latest, p) => (p.updatedAt > latest ? p.updatedAt : latest), null) },
            ...posts.map((post) => ({ loc: siteLinks.post(post.slug), lastmod: post.updatedAt })),
            ...authors.filter((user) => USERNAME_PATTERN.test(user.username))
                .map((user) => ({ loc: siteLinks.profile(user.username), lastmod: lastByAuthor.get(String(user._id)) })),
            ...[...lastByTag].map(([tag, lastmod]) => ({ loc: siteLinks.tag(tag), lastmod })),
        ];
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries.map(({ loc, lastmod }) => `<url><loc>${escape(loc)}</loc>${lastmod ? `<lastmod>${lastmod.toISOString()}</lastmod>` : ""}</url>`).join("\n")}
</urlset>
`;
        return res.status(200).set("Cache-Control", CACHE).type("application/xml").send(xml);
    } catch (error) { return next(error); }
};

// ---------- RSS ----------

function rss({ title, description, link, selfPath, posts }) {
    const items = posts.map((post) => {
        const url = siteLinks.post(post.slug);
        return `<item>
<title>${escape(post.title)}</title>
<link>${escape(url)}</link>
<guid isPermaLink="true">${escape(url)}</guid>
<pubDate>${post.createdAt.toUTCString()}</pubDate>
<dc:creator>${escape(authorName(post.author))}</dc:creator>
${(post.tags ?? []).map((tag) => `<category>${escape(tag)}</category>`).join("\n")}
<description>${escape(summarize(post))}</description>
</item>`;
    });
    return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/">
<channel>
<title>${escape(title)}</title>
<link>${escape(link)}</link>
<description>${escape(description)}</description>
<atom:link href="${escape(siteLinks.rss(selfPath))}" rel="self" type="application/rss+xml"/>
${posts[0] ? `<lastBuildDate>${posts[0].createdAt.toUTCString()}</lastBuildDate>` : ""}
${items.join("\n")}
</channel>
</rss>
`;
}

const latestPosts = (filter) => Post.find({ ...filter, status: "published" })
    .select("title slug content summary tags createdAt author")
    .populate("author", "username profileDetail.fullName")
    .sort({ _id: -1 }).limit(FEED_SIZE).lean();

const sendFeed = (res, feed) => res.status(200).set("Cache-Control", CACHE).type("application/rss+xml").send(rss(feed));

// GET /rss.xml  -  the newest posts on the site.
const siteFeed = async (req, res, next) => {
    try {
        return sendFeed(res, {
            title: SITE_NAME, description: SITE_DESCRIPTION, link: siteLinks.home(), selfPath: "/rss.xml",
            posts: await latestPosts({}),
        });
    } catch (error) { return next(error); }
};

// GET /rss/tag/:tag  -  the newest posts on one topic (an unused topic is an empty feed).
const tagFeed = async (req, res, next) => {
    try {
        const tag = normalizeTag(req.params.tag);
        if (!tag) return res.status(404).type("text").send("Not found");
        return sendFeed(res, {
            title: `${SITE_NAME}: #${tag}`, description: `The newest ${SITE_NAME} posts tagged ${tag}.`,
            link: siteLinks.tag(tag), selfPath: `/rss/tag/${encodeURIComponent(tag)}`,
            posts: await latestPosts({ tags: tag }),
        });
    } catch (error) { return next(error); }
};

// GET /rss/user/:username  -  the newest posts by one writer.
const userFeed = async (req, res, next) => {
    try {
        const user = await findUserByName(req.params.username);
        if (!user) return res.status(404).type("text").send("Not found");
        const name = authorName(user);
        return sendFeed(res, {
            title: `${name} on ${SITE_NAME}`, description: user.profileDetail?.bio?.trim() || `The newest posts by ${name}.`,
            link: siteLinks.profile(user.username), selfPath: `/rss/user/${encodeURIComponent(user.username)}`,
            posts: await latestPosts({ author: user._id }),
        });
    } catch (error) { return next(error); }
};

export { sharePost, shareProfile, sitemap, siteFeed, tagFeed, userFeed };
