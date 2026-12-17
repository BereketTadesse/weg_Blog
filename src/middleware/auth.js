import { AppError } from "./errorHandler.js";
import jwt from "jsonwebtoken";
import User from "../models/user.model.js";

// Returns the login claims if the request carries a valid, current login
// cookie, otherwise null. Shared by `protect` and `optionalAuth`, so both
// apply exactly the same rules. Database errors are thrown.
async function currentLogin(req) {
    const token = req.cookies?.token;
    if (!token) return null;
    let decode;
    try {
        decode = jwt.verify(token, process.env.JWT_SECRET);
    } catch (error) {
        if (["JsonWebTokenError", "TokenExpiredError", "NotBeforeError"].includes(error?.name)) return null;
        throw error;
    }
    if (!decode || typeof decode !== "object" || typeof decode.id !== "string") return null;
    const user = await User.findById(decode.id).select("sessionVersion isverified");
    // Legacy tokens/accounts use version zero until their first password reset.
    if (!user || !user.isverified || (decode.sessionVersion ?? 0) !== (user.sessionVersion ?? 0)) return null;
    return decode;
}

// Login required: no valid login means 401.
const protect = async (req, res, next) => {
    try {
        const login = await currentLogin(req);
        if (!login) return next(new AppError(401, "Unauthorized"));
        req.user = login;
        next();
    } catch (error) {
        return next(error);
    }
};

// Login optional, for public endpoints that add personal details for signed-in
// users (e.g. "do I follow this writer?"). Visitors, and expired or invalid
// cookies, simply continue without req.user: never a 401.
export const optionalAuth = async (req, res, next) => {
    try {
        const login = await currentLogin(req);
        if (login) req.user = login;
        next();
    } catch (error) {
        return next(error);
    }
};

export default protect;
