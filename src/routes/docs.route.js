import express from "express";
import { fileURLToPath } from "node:url";
import openapi from "../docs/openapi.js";

const router = express.Router();
const page = fileURLToPath(new URL("../docs/index.html", import.meta.url));
const livePage = fileURLToPath(new URL("../docs/live.html", import.meta.url));

router.get("/openapi.json", (req, res) => res.json(openapi));
router.get("/", (req, res) => res.sendFile(page));
router.get("/live.html", (req, res) => res.sendFile(livePage)); // SSE demo page

export default router;
