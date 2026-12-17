import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";
import multer from "multer";
import { createImageUpload, POST_IMAGE_OPTIONS } from "../src/middleware/upload.js";
import { errorHandler } from "../src/middleware/errorHandler.js";
import { IMAGE_MAX_BYTES } from "../src/utils/validationRules.js";

async function startApp(t, storage = multer.memoryStorage(), options) {
    const app = express();
    const upload = createImageUpload(storage, options);
    app.put("/upload", upload.single("featuredImage"), (req, res) => res.json({ success: true, size: req.file?.size }));
    app.use(errorHandler);
    const server = await new Promise((resolve, reject) => {
        const listening = app.listen(0, "127.0.0.1", (error) => error ? reject(error) : resolve(listening));
    });
    t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
    return (form) => fetch(`http://127.0.0.1:${server.address().port}/upload`, { method: "PUT", body: form });
}

const image = (bytes, type = "image/png", name = "photo.png", field = "featuredImage") => {
    const form = new FormData();
    form.set(field, new Blob([new Uint8Array(bytes)], { type }), name);
    return form;
};

test("accepts JPG and PNG images up to the size limit", async (t) => {
    const send = await startApp(t);
    for (const [type, name] of [["image/png", "a.png"], ["image/jpeg", "b.JPG"], ["image/jpeg", "c.jpeg"]]) {
        const res = await send(image(IMAGE_MAX_BYTES, type, name));
        assert.equal(res.status, 200);
        assert.deepEqual(await res.json(), { success: true, size: IMAGE_MAX_BYTES });
    }
});

test("rejects images over the size limit with 413", async (t) => {
    const send = await startApp(t);
    const res = await send(image(IMAGE_MAX_BYTES + 1));
    assert.equal(res.status, 413);
    assert.deepEqual(await res.json(), { success: false, message: "Image is too large. Maximum size is 5 MB" });
});

for (const [type, name] of [["image/gif", "a.gif"], ["application/pdf", "a.pdf"], ["image/png", "a.exe"], ["text/plain", "a.png"]]) {
    test(`rejects unsupported file ${type} ${name} with 415`, async (t) => {
        const send = await startApp(t);
        const res = await send(image(10, type, name));
        assert.equal(res.status, 415);
        assert.deepEqual(await res.json(), { success: false, message: "Unsupported file type. Upload a JPG or PNG image" });
    });
}

test("rejects a wrong field name or a second file with 400", async (t) => {
    const send = await startApp(t);
    const wrongField = await send(image(10, "image/png", "a.png", "avatar"));
    assert.equal(wrongField.status, 400);
    assert.deepEqual(await wrongField.json(), { success: false, message: 'Upload the image in the "featuredImage" field' });
    const two = image(10);
    two.append("featuredImage", new Blob(["x"], { type: "image/png" }), "b.png");
    const twoFiles = await send(two);
    assert.equal(twoFiles.status, 400);
    assert.equal((await twoFiles.json()).success, false);
});

test("storage-provider content rejections become 415 without leaking provider details", async (t) => {
    const storage = {
        _handleFile: (req, file, cb) => { file.stream.resume(); cb({ http_code: 400, message: "Invalid image file (account xyz)" }); },
        _removeFile: (req, file, cb) => cb(null),
    };
    const send = await startApp(t, storage);
    const res = await send(image(10));
    assert.equal(res.status, 415);
    assert.deepEqual(await res.json(), { success: false, message: "Unsupported or unreadable image. Upload a valid JPG or PNG" });
});

test("post images also accept WebP and GIF; profile pictures do not", async (t) => {
    const posts = await startApp(t, multer.memoryStorage(), POST_IMAGE_OPTIONS);
    const profiles = await startApp(t);
    for (const [type, name] of [["image/webp", "a.webp"], ["image/gif", "b.GIF"], ["image/png", "c.png"]]) {
        assert.equal((await posts(image(10, type, name))).status, 200, name);
    }
    assert.equal((await profiles(image(10, "image/webp", "a.webp"))).status, 415);
    const svg = await posts(image(10, "image/svg+xml", "x.svg"));
    assert.equal(svg.status, 415);
    assert.deepEqual(await svg.json(), { success: false, message: "Unsupported file type. Upload a JPG, PNG, WebP or GIF image" });
});
