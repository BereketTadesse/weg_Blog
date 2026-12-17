import { findPage } from "../utils/pagination.js";
import { AppError } from "../middleware/errorHandler.js";
import User from "../models/user.model.js";
import Post from "../models/post.model.js";
import crypto from "crypto";
import jwt from "jsonwebtoken";
import bcrypt from "bcrypt";
import sendEmail from "../utils/sendEmails.js";
import { getUploadedFileUrl } from "../config/cloudinary.js";
import { notify, removeNotification, disconnectUser, NOTIFICATION_TYPE } from "../services/notification.service.js";

const authCookieOptions = { httpOnly: true, secure: true, sameSite: "none", path: "/" };

const verificationEmail = (user, verificationToken) => {
    const verificationUrl = `https://weg-blog-nine.vercel.app/verify/${verificationToken}`;
    return {
      email: user.email,
      subject: "Verify your Weg Blog account",
      html: `
        <div style="margin:0;padding:24px;background:#F4F6F8;font-family:Arial,sans-serif;color:#0F172A;">
          <div style="max-width:640px;margin:0 auto;background:#ffffff;border:1px solid #DDE3EA;border-radius:14px;padding:28px;">
            <p style="margin:0 0 14px;font-size:24px;line-height:1.2;font-weight:700;color:#0F172A;">Weg Blog</p>
            <h1 style="margin:0 0 8px;font-size:26px;line-height:1.25;color:#0F172A;">Welcome to Weg Blog</h1>
            <p style="margin:0 0 18px;font-size:15px;line-height:1.55;color:#475569;">Hi ${user.username}, your account is almost ready.</p>
            <p style="margin:0 0 12px;font-size:15px;line-height:1.7;color:#0F172A;">Thanks for joining Weg Blog. Please verify your email to activate your account and start posting.</p>
            <div style="margin:24px 0;">
              <a href="${verificationUrl}" style="display:inline-block;background:#0F8A5F;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:10px;font-weight:700;">
                Verify Email
              </a>
            </div>
            <p style="margin:0 0 8px;font-size:13px;color:#475569;word-break:break-all;">
              If the button does not work, use this link:
              <a href="${verificationUrl}" style="color:#0F8A5F;">${verificationUrl}</a>
            </p>
            <hr style="border:0;border-top:1px solid #DDE3EA;margin:20px 0;" />
            <p style="margin:0;font-size:13px;color:#475569;">This verification link expires in 1 hour.</p>
          </div>
        </div>
      `,
      text: `Welcome to Weg Blog, ${user.username}.

Please verify your account using this link:
${verificationUrl}

This verification link expires in 1 hour.`,
    };
};

const createUser = async (req, res, next) => {
  let session;
  let emailFailed = false;
  try {
    const { username, email, password } = req.body || {};
    if (!username || !email || !password) {
      return next(new AppError(400, "All fields are required"));
    }
    const userExists = await User.findOne({ email });
    if (userExists) {
      return next(new AppError(409, "User with this email already exists"));
    }

    const verificationToken = crypto.randomBytes(32).toString("hex");
    session = await User.startSession();
    // Use explicit transaction control: automatically retrying the whole
    // transaction callback could send the verification email multiple times.
    session.startTransaction();
    const [user] = await User.create([{
      username,
      email,
      password,
      role: "user",
      verificationToken,
      verificationEmailRequestedAt: new Date(),
      verificationTokenExpires: Date.now() + 3600000,
    }], { session });

    try {
      await sendEmail(verificationEmail(user, verificationToken));
    } catch (error) {
      emailFailed = true;
      throw error;
    }
    await session.commitTransaction();
    return res.status(201).json({
      message: "User created successfully",
      user: { username: user.username, email: user.email },
    });
  } catch (error) {
    if (session?.inTransaction()) {
      try {
        await session.abortTransaction();
      } catch {
        console.error("Unable to abort registration transaction");
      }
    }
    if (emailFailed) {
      return next(new AppError(503, "Verification email could not be sent. Account was not registered. Please try registering again."));
    }
    if (error.code === 11000) {
      return next(new AppError(409, "Username or email already exists"));
    }
    if (error.name === "ValidationError") {
      return next(new AppError(400, "Invalid registration details"));
    }
    return next(error);
  } finally {
    if (session) {
      try {
        await session.endSession();
      } catch {
        console.error("Unable to close registration session");
      }
    }
  }
};

const resendVerification = async (req, res, next) => {
  const email = req.body?.email;
  if (typeof email !== "string" || email.trim().length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
    return next(new AppError(400, "A valid email address is required"));
  }

  const message = "If this account needs verification, an email will be sent. Please wait 60 seconds before requesting another.";
  try {
    const now = Date.now();
    const verificationToken = crypto.randomBytes(32).toString("hex");
    // Claim the cooldown and rotate the token atomically, including across servers.
    // Return the old document so a failed delivery can restore its previous token.
    const previous = await User.findOneAndUpdate({
      email: email.trim().toLowerCase(),
      isverified: false,
      $or: [
        { verificationEmailRequestedAt: { $exists: false } },
        { verificationEmailRequestedAt: null },
        { verificationEmailRequestedAt: { $lte: new Date(now - 60000) } },
      ],
    }, {
      $set: {
        verificationToken,
        verificationTokenExpires: new Date(now + 3600000),
        verificationEmailRequestedAt: new Date(now),
      },
    }, { new: false });

    // Unknown, verified, and cooldown-limited accounts receive the same response.
    if (!previous) return res.status(200).json({ message });

    try {
      await sendEmail(verificationEmail(previous, verificationToken));
    } catch (error) {
      const restore = { $unset: { verificationEmailRequestedAt: 1 } };
      for (const field of ["verificationToken", "verificationTokenExpires"]) {
        if (previous[field] != null) {
          restore.$set ??= {};
          restore.$set[field] = previous[field];
        } else {
          restore.$unset[field] = 1;
        }
      }
      // Do not overwrite a newer resend or an already-verified account.
      await User.updateOne({ _id: previous._id, isverified: false, verificationToken }, restore);
      console.error("Verification email delivery failed");
      return next(new AppError(503, "Unable to send verification email. Please try again."));
    }
    return res.status(200).json({ message });
  } catch (error) {
        return next(error);
    }
};

const verifyUser = async (req, res, next) => {
  try {
    const { verificationToken } = req.params;
    // Consume the current token atomically so a replaced token cannot be used.
    const user = await User.findOneAndUpdate({
      verificationToken,
      isverified: false,
      verificationTokenExpires: { $gt: Date.now() },
    }, {
      $set: { isverified: true },
      $unset: { verificationToken: 1, verificationTokenExpires: 1, verificationEmailRequestedAt: 1 },
    });
    if (!user) {
      return next(new AppError(400, "Invalid or expired verification token"));
    }
    return res.status(200).json({ message: "User verified successfully" });
  } catch (error) {
        return next(error);
    }
};

const loginuser = async (req, res, next) => {
  try {
    const { email, password } = req.body;
    // Checks if all fields are provided
    if (!email || !password) {
      return next(new AppError(400, "All fields are required"));
    }
    // Finds the user with the provided email
    const user = await User.findOne({ email });
    if (!user) {
      return next(new AppError(401, "Invalid email or password"));
    }

    // Compares the provided password with the user's password
    const isMatch = await user.comparePassword(password);
    if (!isMatch) {
      return next(new AppError(401, "Invalid email or password"));
    }

    if (!user.isverified) return next(new AppError(403, "User not verified"));
    const token = user.generateToken();
    res.cookie("token", token, {
      ...authCookieOptions,
      maxAge: 24 * 60 * 60 * 1000,
    });

    // Returns the user if the password is correct
    return res.status(200).json({
      message: "User logged in successfully",
      user: { id: user._id, username: user.username, email: user.email, role: user.role },
    });
  } catch (error) {
        return next(error);
    }
};

const forgotPassword = async (req, res, next) => {
  try {
    const { email } = req.body;
    const user = await User.findOne({ email });
    if (!user) {
      return next(new AppError(404, "User not found"));
    }
    const resetToken = crypto.randomBytes(32).toString("hex");
    user.resetPasswordToken = resetToken;
    user.resetPasswordExpires = Date.now() + 3600000; // Token expires in 1 hour
    await user.save();
    const resetUrl = `https://weg-blog-nine.vercel.app/reset-password/${resetToken}`;
    const emailOptions = {
      email,
      subject: "Password Reset",
      html: `
        <div style="margin:0;padding:24px;background:#F4F6F8;font-family:Arial,sans-serif;color:#0F172A;">
          <div style="max-width:640px;margin:0 auto;background:#ffffff;border:1px solid #DDE3EA;border-radius:14px;padding:28px;">
            <p style="margin:0 0 14px;font-size:24px;line-height:1.2;font-weight:700;color:#0F172A;">Weg Blog</p>
            <h1 style="margin:0 0 8px;font-size:26px;line-height:1.25;color:#0F172A;">Reset Your Password</h1>
            <p style="margin:0 0 18px;font-size:15px;line-height:1.55;color:#475569;">Hi ${user.username}, we received a password reset request.</p>
            <p style="margin:0 0 12px;font-size:15px;line-height:1.7;color:#0F172A;">Click the button below to set a new password for your Weg Blog account. If you did not request this, you can ignore this email.</p>
            <div style="margin:24px 0;">
              <a href="${resetUrl}" style="display:inline-block;background:#0F8A5F;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:10px;font-weight:700;">
                Reset Password
              </a>
            </div>
            <p style="margin:0 0 8px;font-size:13px;color:#475569;word-break:break-all;">
              If the button does not work, use this link:
              <a href="${resetUrl}" style="color:#0F8A5F;">${resetUrl}</a>
            </p>
            <hr style="border:0;border-top:1px solid #DDE3EA;margin:20px 0;" />
            <p style="margin:0;font-size:13px;color:#475569;">For your security, this reset link expires in 1 hour.</p>
          </div>
        </div>
      `,
      text: `Hello ${user.username},

Use this link to reset your Weg Blog password:
${resetUrl}

If you did not request this, ignore this email.
This reset link expires in 1 hour.`,
    };
    await sendEmail(emailOptions);
    return res.status(200).json({ message: "Password reset email sent successfully" });
  } catch (error) {
        return next(error);
    }
};

const resetPassword = async (req, res, next) => {
  try {
    const { token } = req.params;
    const { password } = req.body || {};
    if (typeof password !== "string" || password.length < 8) {
      return next(new AppError(400, "Password must be at least 8 characters"));
    }
    if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) {
      return next(new AppError(400, "Invalid or expired token"));
    }
    // Hash explicitly: query updates do not run the password save hook.
    const passwordHash = await bcrypt.hash(password, 10);
    const user = await User.findOneAndUpdate({
      resetPasswordToken: token,
      resetPasswordExpires: { $gt: Date.now() },
    }, {
      $set: { password: passwordHash },
      $unset: { resetPasswordToken: 1, resetPasswordExpires: 1 },
      $inc: { sessionVersion: 1 },
    }, {
      returnDocument: "after",
    });
    if (!user) {
      return next(new AppError(400, "Invalid or expired token"));
    }
    // All old logins are now invalid (sessionVersion changed). Open notification
    // streams were authorized with those logins, so hang them up right away; a
    // reconnect with an old login is then rejected by `protect`.
    disconnectUser(user._id);
    res.clearCookie("token", authCookieOptions);
    return res.status(200).json({ message: "Password reset successfully. Please log in again." });
  } catch (error) {
        return next(error);
    }
};

const updateProfile = async (req, res, next) => {
  try {
    // 1. Get user ID from the verifyToken middleware
    const userId = req.user.id;

    // 2. Get text fields from req.body
    const { fullName, bio, birthDate, location, aboutMe } = req.body;

    // 3. Check if a file was uploaded to Cloudinary via Multer
    // If yes, use the Cloudinary URL; if no, we don't update the picture
    const profilePicUrl = getUploadedFileUrl(req.file);

    // 4. Build the update object dynamically
    const updateFields = {
      "profileDetail.fullName": fullName,
      "profileDetail.bio": bio,
      "profileDetail.birthDate": birthDate,
      "profileDetail.location": location,
      "profileDetail.aboutMe": aboutMe,
    };

    // Only add profilePic to the update if a new file was actually uploaded
    if (profilePicUrl) {
      updateFields["profileDetail.profilePic"] = profilePicUrl;
    }

    // 5. Update the Database
    const updatedUser = await User.findByIdAndUpdate(
      userId,
      { $set: updateFields },
      { returnDocument: "after", runValidators: true }
    ).select("-password");

    if (!updatedUser) {
      return next(new AppError(404, "User not found"));
    }

    res.status(200).json({
      success: true,
      message: "Profile updated successfully",
      user: updatedUser,
    });
  } catch (error) {
        return next(error);
    }
};

const logoutuser = async (req, res, next) => {
  res.clearCookie("token", authCookieOptions);
  return res.status(200).json({ message: "User logged out successfully" });
};

const getuser = async (req, res, next) => {
  try {
    // Never send the password hash, one-time tokens or the session version to the browser.
    const user = await User.findById(req.user.id).select(
      "-password -verificationToken -verificationTokenExpires -verificationEmailRequestedAt " +
      "-resetPasswordToken -resetPasswordExpires -sessionVersion"
    );
    if (!user) {
      return next(new AppError(404, "User not found"));
    }
    return res.status(200).json({ user });
  } catch (error) {
        return next(error);
    }
};
const getUserProfile = async (req, res, next) => {
  try {
    const { id } = req.params;
    const targetUser = await User.findById(id).select("username profileDetail followers following createdAt");
    if (!targetUser) return next(new AppError(404, "User not found"));
    const stats = {
      followersCount: targetUser.followers.length,
      followingCount: targetUser.following.length,
      postsCount: await Post.countDocuments({ author: id, status: "published" }),
    };
    const isFollowing = targetUser.followers.some((follower) => follower.toString() === req.user.id);
    const select = "username profileDetail.fullName profileDetail.profilePic";
    const followers = await findPage(User, { _id: { $in: targetUser.followers } }, req.query, { select });
    const following = await findPage(User, { _id: { $in: targetUser.following } }, req.query, { select });
    return res.json({
      user: { _id: targetUser._id, username: targetUser.username, profileDetail: targetUser.profileDetail,
        followers: followers.items, following: following.items, createdAt: targetUser.createdAt },
      stats, isFollowing,
      followersPagination: followers.pagination,
      followingPagination: following.pagination,
    });
  } catch (error) { return next(error); }
};

// Both sides of a follow change in one transaction, so "A follows B" and
// "B has follower A" are always saved together or not at all. The filters on
// `following` make the updates idempotent under concurrent requests.
const changeFollow = (follow) => async (req, res, next) => {
  const userId = req.user.id;
  const { targetUserId } = req.params;
  if (userId === targetUserId) {
    return next(new AppError(400, follow ? "You cannot follow yourself" : "You cannot unfollow yourself"));
  }

  let session;
  try {
    session = await User.startSession();
    await session.withTransaction(async () => {
      const target = await User.exists({ _id: targetUserId }).session(session);
      if (!target) throw new AppError(404, "User not found");

      const changed = await User.updateOne(
        follow
          ? { _id: userId, following: { $ne: targetUserId } }
          : { _id: userId, following: targetUserId },
        follow ? { $addToSet: { following: targetUserId } } : { $pull: { following: targetUserId } },
        { session }
      );
      if (changed.matchedCount === 0) {
        const me = await User.exists({ _id: userId }).session(session);
        if (!me) throw new AppError(404, "User not found");
        throw new AppError(409, follow ? "You are already following this user" : "You are not following this user");
      }

      await User.updateOne(
        { _id: targetUserId },
        follow ? { $addToSet: { followers: userId } } : { $pull: { followers: userId } },
        { session }
      );
    });
    // Notify only after the transaction committed: the follow really happened.
    const event = { recipient: targetUserId, actor: userId, type: NOTIFICATION_TYPE.FOLLOW };
    await (follow ? notify(event) : removeNotification(event));
    return res.status(200).json({ message: follow ? "User followed successfully" : "User unfollowed successfully" });
  } catch (error) {
    return next(error);
  } finally {
    await session?.endSession();
  }
};

const followUser = changeFollow(true);
const unfollowUser = changeFollow(false);

const listConnections = (field, totalKey) => async (req, res, next) => {
  try {
    const user = await User.findById(req.params.id || req.user.id).select(field);
    if (!user) return next(new AppError(404, "User not found"));
    const ids = user[field];
    const { items, pagination } = await findPage(User, { _id: { $in: ids } }, req.query,
      { select: "username profileDetail.profilePic followers following" });
    const connections = items.map((item) => ({
      _id: item._id, id: item.id, username: item.username, profileDetail: item.profileDetail,
      followersCount: item.followersCount, followingCount: item.followingCount,
    }));
    return res.status(200).json({ success: true, [totalKey]: ids.length, [field]: connections, ...pagination });
  } catch (error) { return next(error); }
};
const getFollowers = listConnections("followers", "totalFollowers");
const getFollowing = listConnections("following", "totalFollowing");

export {
  createUser,
  loginuser,
  logoutuser,
  getuser,
  verifyUser,
  resendVerification,
  forgotPassword,
  resetPassword,
  updateProfile,
  followUser,
  unfollowUser,
  getFollowers,
  getFollowing,
  getUserProfile
};
