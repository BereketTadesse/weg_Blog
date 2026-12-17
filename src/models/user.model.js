import { EMAIL_PATTERN, EMAIL_MAX_LENGTH, CASE_INSENSITIVE } from "../utils/validationRules.js";

import mongoose from "mongoose";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";

const userSchema= new mongoose.Schema({
    username:{
        type: String,
        required: true,
        unique: true
    },
   email: {
        type: String,
        required: [true, 'Email is required'],
        unique: true,
        trim: true,
        lowercase: true,
        // Keep email validation consistent with the API.
        maxlength: EMAIL_MAX_LENGTH,
        match: [EMAIL_PATTERN, 'Please fill a valid email address']
    },
    password:{
        type: String,
        required: true,
        minlength: 8,
    },
    profilePicture:{
        type: String,
        default: "https://www.pngall.com/wp-content/uploads/5/User-Profile-PNG-High-Quality-Image.png"
    },
    following:[
        {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User"
        }
    ],
    followers:[
        {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User"
        }
    ],
    // Topics this user follows (normalised tags, see src/utils/tags.js).
    followedTags: { type: [String], default: [], index: true },
    role:{
        type: String,
        enum: ["user", "admin"],
        default: "user"
    },
    isverified:{
        type: Boolean,
        default: false
    },
    bio:{
        type: String,
        maxlength: 500
    },
    profileDetail: {
        fullName: { type: String, default: "" },
        bio: { type: String, default: "", maxlength: 500 },
        profilePic: { type: String, default: "default-avatar.png" }, // URL string
        birthDate: { type: Date },
        location: { type: String },
        aboutMe: { type: String, default: "" }
    },
    verificationToken: String,
    verificationTokenExpires: Date,
    verificationEmailRequestedAt: Date,
    resetPasswordToken: String,
    resetPasswordExpires: Date,
    sessionVersion: { type: Number, default: 0 },
    // Change email: the new address waits here until its confirmation link is clicked.
    pendingEmail: { type: String, trim: true, lowercase: true, maxlength: EMAIL_MAX_LENGTH },
    emailChangeToken: String,
    emailChangeExpires: Date,


},
{
    timestamps: true,
    // These two lines are CRUCIAL for showing comments later
    toJSON: { virtuals: true },
    toObject: { virtuals: true }

});
// Case-insensitive lookups by username: profile links (/@Abebe = /@abebe) and
// the "already taken" check at registration.
userSchema.index({ username: 1 }, { name: "username_case_insensitive", collation: CASE_INSENSITIVE });
userSchema.virtual("followersCount").get(function(){
    return Array.isArray(this.followers) ? this.followers.length : 0;
});
userSchema.virtual("followingCount").get(function(){
    return Array.isArray(this.following) ? this.following.length : 0;
}); 
userSchema.pre('save' ,async function(){
    if(!this.isModified('password')){
        return;
    }
    const salt = await bcrypt.genSalt(10);
    this.password = await bcrypt.hash(this.password, salt);
});

userSchema.methods.comparePassword = async function(password){
    try {
        return await bcrypt.compare(password, this.password);
    } catch (error) {
        return false;
    }
};
 userSchema.methods.generateToken = function(){
    return jwt.sign({id: this._id, sessionVersion: this.sessionVersion ?? 0},
        process.env.JWT_SECRET, {expiresIn: "1d"});
};

const User = mongoose.model("User", userSchema);

export default User;
