import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeTag, parseTag, parseTags, TAGS_MESSAGE } from "../src/utils/tags.js";

test("normalizeTag follows the agreed rules", () => {
    for (const [input, expected] of [
        ["React JS", "react-js"], ["#Node.js", "nodejs"], ["  AI  ", "ai"], ["web_dev", "web-dev"],
        ["--a  --  b--", "a-b"], ["C++", "c"], ["!!!", ""], ["ቡና", ""],
    ]) assert.equal(normalizeTag(input), expected, input);
});

test("parseTags accepts an array, a JSON array string and a comma list", () => {
    assert.deepEqual(parseTags(["React", "react", " Hooks "]), ["react", "hooks"]); // duplicates dropped
    assert.deepEqual(parseTags('["react","web-dev","hooks"]'), ["react", "web-dev", "hooks"]);
    assert.deepEqual(parseTags("react, web-dev, hooks"), ["react", "web-dev", "hooks"]);
    assert.deepEqual(parseTags("react, , !!!"), ["react"]);                            // empty ones dropped
    assert.deepEqual(parseTags(""), []);
    assert.deepEqual(parseTags("[]"), []);
});

test("parseTags rejects more than 5 tags, long tags and wrong types", () => {
    const fails = (input, message) => assert.throws(() => parseTags(input), (error) =>
        error.statusCode === 400 && (!message || error.message === message));
    fails("a,b,c,d,e,f", TAGS_MESSAGE);
    fails(["x".repeat(31)], TAGS_MESSAGE);
    fails("[not json");
    fails([1, 2]);
    fails({ tag: "react" });
    assert.deepEqual(parseTags(["x".repeat(30), "a,b"]), ["x".repeat(30), "ab"]);
});

test("parseTag needs something usable", () => {
    assert.equal(parseTag("React JS"), "react-js");
    assert.throws(() => parseTag("!!!"), { statusCode: 400 });
    assert.throws(() => parseTag("x".repeat(31)), { statusCode: 400 });
});
