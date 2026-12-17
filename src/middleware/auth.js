import { AppError } from "./errorHandler.js";
import jwt from "jsonwebtoken";
import User from "../models/user.model.js";

const protect = async (req, res, next) => {
    try {
        const token = req.cookies?.token;

        if(!token){
            return next(new AppError(401, "Unauthorized"));
        }   
        const decode = jwt.verify(token, process.env.JWT_SECRET);
        if (!decode || typeof decode !== "object" || typeof decode.id !== "string") {
            return next(new AppError(401, "Unauthorized"));
        }
        const user = await User.findById(decode.id).select("sessionVersion isverified");
        // Legacy tokens/accounts use version zero until their first password reset.
        if (!user || !user.isverified || (decode.sessionVersion ?? 0) !== (user.sessionVersion ?? 0)) {
            return next(new AppError(401, "Unauthorized"));
        }
        req.user = decode;
        next();
    } catch (error) {
        return next(error);
    }

};

export default protect;
