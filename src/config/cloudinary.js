import { v2 as cloudinary } from 'cloudinary';
import { CloudinaryStorage } from 'multer-storage-cloudinary';
import { createImageUpload, POST_IMAGE_OPTIONS } from '../middleware/upload.js';

// 1. Configure Cloudinary with your .env keys
cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET
});

// 2. Setup where and how the images are stored
const storage = new CloudinaryStorage({
    cloudinary: cloudinary,
    params: {
        folder: 'weg_blog_profiles', // Folder name inside Cloudinary
        allowed_formats: ['jpg', 'png', 'jpeg'],
        transformation: [{ width: 500, height: 500, crop: 'fill' }] // Auto-crop to square!
    },
});

// 3. Create the 'upload' middleware (size/type limits live in middleware/upload.js)
const upload = createImageUpload(storage);

// Post pictures (featured image and images inside the post body): never
// cropped. Large images are only shrunk to 1600px wide, and Cloudinary picks
// the best quality/format for each browser when they are delivered.
// The storage also keeps the final width and height, so the frontend can
// reserve space and the page does not jump while images load.
class PostImageStorage extends CloudinaryStorage {
    async upload(options, file) {
        const result = await super.upload(options, file);
        file.width = result?.width;   // multer copies these onto req.file
        file.height = result?.height;
        return result;
    }
}
const postImageStorage = new PostImageStorage({
    cloudinary,
    params: {
        folder: 'weg_blog_posts',
        allowed_formats: ['jpg', 'jpeg', 'png', 'webp', 'gif'],
        transformation: [{ width: 1600, crop: 'limit' }],
    },
});
const postImageUpload = createImageUpload(postImageStorage, POST_IMAGE_OPTIONS);

// `optimize`: deliver in the best format and quality for each browser
// (WebP/AVIF where supported). Used for post pictures.
const getUploadedFileUrl = (file, { optimize = false } = {}) => {
    if (!file) return undefined;

    // Build a stable public delivery URL from the Cloudinary public_id.
    // This avoids storing temporary/signed URLs that may expire.
    if (file.filename) {
        return cloudinary.url(file.filename, {
            secure: true,
            sign_url: false,
            resource_type: 'image',
            type: 'upload',
            ...(optimize ? { fetch_format: 'auto', quality: 'auto' } : {}),
        });
    }

    const rawUrl = file.path || file.secure_url || file.url;
    if (!rawUrl) return undefined;

    if (rawUrl.startsWith('http://')) {
        return rawUrl.replace('http://', 'https://');
    }

    return rawUrl;
};

export { cloudinary, getUploadedFileUrl, postImageUpload };
export default upload;
