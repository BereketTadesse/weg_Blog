import { validateUsername, validateChangePassword, validateChangeEmail, validateDeleteAccount, validateTrending, validatePagination, validateRegistration, validateLogin, validateEmail, validateResetPassword, validateProfile, validateObjectId, validateToken } from "../middleware/validate.js";
import {createUser, loginuser,logoutuser,getuser,verifyUser,forgotPassword,resetPassword,
    updateProfile,followUser,unfollowUser,getFollowers,getFollowing,getUserProfile,resendVerification,
    changePassword,changeEmail,confirmEmail,deleteAccount,getUserProfileByUsername
} from "../controller/user.controller.js";

import express from "express";
import protect, { optionalAuth } from "../middleware/auth.js";
import { getTrendingWriters } from "../controller/trending.controller.js";
import  upload  from "../config/cloudinary.js";


const router = express.Router();

router.param("targetUserId", validateObjectId);
router.param("id", validateObjectId);
router.param("verificationToken", validateToken);
router.param("token", validateToken);
router.param("username", validateUsername);

router.route("/register").post(validateRegistration, createUser);
router.route("/resendVerification").post(validateEmail, resendVerification);
router.route("/login").post(validateLogin, loginuser);
router.route("/logout").post(logoutuser);
router.route("/me").get(protect,getuser);
router.route("/me").delete(protect, validateDeleteAccount, deleteAccount);
router.route("/trending").get(optionalAuth, validateTrending, getTrendingWriters);
router.route("/verify/:verificationToken").get(verifyUser);
router.route("/forgotPassword").post(validateEmail, forgotPassword);
router.route("/resetPassword/:token").post(validateResetPassword, resetPassword);
router.route("/changePassword").put(protect, validateChangePassword, changePassword);
router.route("/changeEmail").post(protect, validateChangeEmail, changeEmail);
router.route("/confirmEmail/:token").get(confirmEmail);
router.route("/updateProfile").put(protect,upload.single('profilePic'), validateProfile, updateProfile);
router.route("/follow/:targetUserId").post(protect, followUser);
router.route("/unfollow/:targetUserId").post(protect, unfollowUser);
router.route("/followers").get(protect, validatePagination, getFollowers);
router.route("/following").get(protect, validatePagination, getFollowing);
router.route("/profile/:id").get(protect, validatePagination, getUserProfile);
router.route("/by-username/:username").get(optionalAuth, validatePagination, getUserProfileByUsername);




export default router;
