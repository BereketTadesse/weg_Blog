import { validatePagination, validateCreatePost, validateUpdatePost, validatePostList, validateNewPosts, validateSearch, validateObjectId, validateSlug } from "../middleware/validate.js";
import express from 'express';
import { createPost ,updatePost, deletePost,
getAllPosts, getPostsByAuthor, toggleLike, toggleDislike, incrementShare   ,
getPostBySlug, searchPosts,
getdraftPosts,checkNewPosts
} from '../controller/post.controller.js';
import protect from '../middleware/auth.js';
import upload from '../config/cloudinary.js';

const router = express.Router();

router.param("postId", validateObjectId);
router.param("authorId", validateObjectId);
router.param("slug", validateSlug);

router.route("/createBlog").post(protect,upload.single('featuredImage'), validateCreatePost, createPost);
router.route("/updateBlog/:postId").put(protect, upload.single('featuredImage'), validateUpdatePost, updatePost);
router.route("/deleteBlog/:postId").delete(protect, deletePost);
router.route("/getAllBlogs").get(validatePostList, getAllPosts);
router.route("/getdraftBlogs").get(protect, validatePagination, getdraftPosts);
router.route("/getdraftBlogs/:authorId").get(protect, validatePagination, getdraftPosts);
router.route("/user/:authorId").get(validatePagination, getPostsByAuthor);
router.route("/toggleLike/:postId").post(protect, toggleLike);
router.route("/toggleDislike/:postId").post(protect, toggleDislike);
router.route("/incrementShare/:postId").post(protect, incrementShare);
router.route("/getPostBySlug/:slug").get(getPostBySlug);
router.route("/search").get(validateSearch, validatePagination, searchPosts);
router.route("/checkNewPosts").get(protect, validateNewPosts, checkNewPosts);

export default router;
