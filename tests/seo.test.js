import assert from "node:assert/strict";
import { test } from "node:test";
import { plainText, truncate, summarize } from "../src/utils/summary.js";
import { escape, shareImage } from "../src/controller/seo.controller.js";
import { DEFAULT_SHARE_IMAGE } from "../src/config/site.js";
import { suggestUsername } from "../scripts/checkUsernames.js";

test("plainText removes Markdown but keeps the words", () => {
    const markdown = "# Title\n\nSome **bold** and _italic_ text with a [link](https://x.y) and `code`.\n\n" +
        "![cover](https://img/x.png)\n\n```js\nconst hidden = 1;\n```\n\n> quoted\n- item one\n1. item two\n<b>html</b>";
    assert.equal(plainText(markdown), "Title Some bold and italic text with a link and code. quoted item one item two html");
});

test("truncate cuts at a word and adds an ellipsis; summarize prefers the writer's summary", () => {
    assert.equal(truncate("short"), "short");
    const long = "word ".repeat(60).trim();
    const cut = truncate(long);
    assert.ok(cut.length <= 160 && cut.endsWith("word…"), cut);
    assert.equal(summarize({ summary: "  Mine  ", content: "ignored" }), "Mine");
    assert.equal(summarize({ summary: "", content: "## Hello *world*" }), "Hello world");
});

test("escape makes database text safe inside HTML and XML", () => {
    assert.equal(escape(`"><script>alert('x')</script>&`), "&quot;&gt;&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;&amp;");
    assert.equal(escape("a\u0000b\u001Fc\nd"), "abc\nd");
});

test("shareImage resizes Cloudinary pictures and replaces missing ones", () => {
    const stored = "https://res.cloudinary.com/demo/image/upload/f_auto,q_auto/v1/weg_blog_posts/abc";
    assert.deepEqual(shareImage(stored), {
        url: "https://res.cloudinary.com/demo/image/upload/c_fill,g_auto,w_1200,h_630,q_auto,f_jpg/v1/weg_blog_posts/abc",
        sized: true, square: false,
    });
    assert.equal(shareImage("https://res.cloudinary.com/demo/image/upload/v17/weg_blog_profiles/me", { square: true }).url,
        "https://res.cloudinary.com/demo/image/upload/c_fill,g_auto,w_600,h_600,q_auto,f_jpg/v17/weg_blog_profiles/me");
    for (const missing of [undefined, "default-avatar.png", "https://via.placeholder.com/1200x600?text=No+Image+Provided"]) {
        assert.deepEqual(shareImage(missing), { url: DEFAULT_SHARE_IMAGE, sized: false });
    }
    assert.deepEqual(shareImage("https://example.com/pic.png"), { url: "https://example.com/pic.png", sized: false });
});

test("suggestUsername turns any old name into one that fits the rule", () => {
    for (const [from, to] of [["abebe kebede", "abebe_kebede"], ["José.María", "Jose_Maria"], ["ab", "ab_user"],
        ["ቡና", "user"], ["a--b  c!!", "a_b_c"], ["x".repeat(40), "x".repeat(30)]]) {
        assert.equal(suggestUsername(from), to, from);
    }
});
