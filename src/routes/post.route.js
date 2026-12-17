import { validatePagination, validateCreatePost, validateUpdatePost, validatePostList, validateNewPosts, validateSearch, validateObjectId, validateSlug, validateTrending } from "../middleware/validate.js";
import express from 'express';
import { createPost ,updatePost, deletePost,
getAllPosts, getPostsByAuthor, toggleLike, toggleDislike, incrementShare   ,
getPostBySlug, searchPosts,
getdraftPosts,checkNewPosts, getTrendingPosts,
getFollowingFeed, uploadPostImage, savePost, unsavePost, getSavedPosts, getSavedPostIds
} from '../controller/post.controller.js';
import protect from '../middleware/auth.js';
import { postImageUpload } from '../config/cloudinary.js';

const router = express.Router();

router.param("postId", validateObjectId);
router.param("authorId", validateObjectId);
router.param("slug", validateSlug);

router.route("/createBlog").post(protect, postImageUpload.single('featuredImage'), validateCreatePost, createPost);
router.route("/updateBlog/:postId").put(protect, postImageUpload.single('featuredImage'), validateUpdatePost, updatePost);
router.route("/uploadImage").post(protect, postImageUpload.single('image'), uploadPostImage);
router.route("/deleteBlog/:postId").delete(protect, deletePost);
router.route("/getAllBlogs").get(validatePostList, getAllPosts);
router.route("/trending").get(validateTrending, getTrendingPosts);
router.route("/following").get(protect, validatePagination, getFollowingFeed);
router.route("/saved").get(protect, validatePagination, getSavedPosts);
router.route("/saved/ids").get(protect, getSavedPostIds);
router.route("/save/:postId").post(protect, savePost);
router.route("/save/:postId").delete(protect, unsavePost);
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
