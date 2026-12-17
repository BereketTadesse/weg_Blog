export const SUMMARY_MAX_LENGTH = 200;   // a summary the writer types
const AUTO_SUMMARY_LENGTH = 160;          // what previews and search results show

/** Markdown -> plain readable text (no symbols, images, code or HTML). */
export function plainText(markdown) {
    return String(markdown ?? "")
        .replace(/```[\s\S]*?```/g, " ")              // code blocks
        .replace(/`([^`]*)`/g, "$1")                   // inline code: keep the words
        .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")         // images
        .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")       // links: keep the text
        .replace(/<[^>]+>/g, " ")                      // HTML tags
        .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "") // headings, quotes, list markers
        .replace(/(\*\*|__|\*|_|~~)(?=\S)([^\n]*?\S)\1/g, "$2") // bold, italic, strikethrough
        .replace(/^\s*([-*_]\s*){3,}$/gm, " ")         // horizontal rules
        .replace(/\s+/g, " ")
        .trim();
}

/** Cut at a word boundary and add "…" when the text is too long. */
export function truncate(text, max = AUTO_SUMMARY_LENGTH) {
    if (text.length <= max) return text;
    const cut = text.slice(0, max - 1);
    const lastSpace = cut.lastIndexOf(" ");
    return `${(lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).replace(/[\s.,;:!?-]+$/, "")}…`;
}

/** The writer's own summary, or one made from the start of the post. */
export const summarize = (post) => post.summary?.trim() || truncate(plainText(post.content));
