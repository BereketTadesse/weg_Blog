// The public website (the React frontend). Share pages, the sitemap and RSS
// link to these addresses, so they must match the frontend's routes.
// Change a path here (or set SITE_URL in .env) if the frontend uses another one.
export const SITE_URL = (process.env.SITE_URL || "https://weg-blog-nine.vercel.app").replace(/\/+$/, "");
export const SITE_NAME = "Weg Blog";
export const SITE_DESCRIPTION = "Stories, ideas and tutorials from writers on Weg Blog.";

// Used when a post has no cover picture or a profile has no photo.
// The frontend should serve a 1200x630 image at this address.
export const DEFAULT_SHARE_IMAGE = process.env.DEFAULT_SHARE_IMAGE || `${SITE_URL}/og-image.png`;

export const siteLinks = {
    home: () => `${SITE_URL}/`,
    post: (slug) => `${SITE_URL}/post/${encodeURIComponent(slug)}`,
    profile: (username) => `${SITE_URL}/@${encodeURIComponent(username)}`,
    tag: (tag) => `${SITE_URL}/tag/${encodeURIComponent(tag)}`,
    rss: (path = "/rss.xml") => `${SITE_URL}${path}`,
};
