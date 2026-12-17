import express from "express";
import cookieParser from "cookie-parser";
import cors from "cors";

import userRoutes from "./routes/user.route.js";
import postRoutes from "./routes/post.route.js";
import commentRoutes from "./routes/comment.route.js";
import docsRoutes from "./routes/docs.route.js";
import notificationRoutes from "./routes/notification.route.js";
import tagRoutes from "./routes/tag.route.js";
import seoRoutes from "./routes/seo.route.js";
import { notFound, errorHandler } from "./middleware/errorHandler.js";

// The Express app without a database connection or open port, so tests can use it.
const app = express();

app.use(express.json());
app.use(cookieParser());

const allowedOrigins = ["http://localhost:8080", "http://127.0.0.1:8080", "https://weg-blog-nine.vercel.app"];
app.use(
  cors({
    credentials: true,
    origin: allowedOrigins,
  })
);

app.use("/api/docs", docsRoutes);
app.use("/api/users", userRoutes);
app.use("/api/posts", postRoutes);
app.use("/api/comments", commentRoutes);
app.use("/api/notifications", notificationRoutes);
app.use("/api/tags", tagRoutes);
app.use("/", seoRoutes); // share previews, sitemap, RSS
app.use(notFound);
app.use(errorHandler);

export default app;
