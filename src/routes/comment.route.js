import { validatePagination, validateComment, validateObjectId } from "../middleware/validate.js";
import protect from "../middleware/auth.js";
import express from 'express';
import {
    createComment,
    editComment,
    deleteComment,
    getcomment,
    getCommentsByPost,
    getRepliesByComment,
    replyToComment,
    editReply,
    deleteReply
} from "../controller/comment.controller.js";

const router = express.Router();

router.param("postId", validateObjectId);
router.param("commentId", validateObjectId);

router.route("/createComment/:postId").post(protect, validateComment, createComment);
router.route("/editComment/:commentId").put(protect, validateComment, editComment);
router.route("/deleteComment/:commentId").delete(protect, deleteComment);
router.route("/getcomment/:commentId").get(protect, getcomment);
router.route("/getCommentsByPost/:postId").get(protect, validatePagination, getCommentsByPost);
router.route("/replyToComment/:commentId").post(protect, validateComment, replyToComment);
router.route("/getRepliesByComment/:commentId").get(protect, validatePagination, getRepliesByComment);
router.route("/editReply/:commentId").put(protect, validateComment, editReply);
router.route("/deleteReply/:commentId").delete(protect, deleteReply);


export default router;
