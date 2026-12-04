const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const multer = require('multer');
const cloudinary = require('cloudinary').v2;
const MarketingVideo = require('../models/MarketingVideo');
const { requireAdminAuth } = require('../middleware/adminAuth');

const router = express.Router();
const allowedAudiences = new Set(['candidate', 'employer']);
const allowedExtensions = new Set(['.mp4', '.m4v', '.mov', '.webm']);
const allowedMimeTypes = new Set([
  'video/mp4',
  'video/x-m4v',
  'video/quicktime',
  'video/webm',
]);

if (process.env.CLOUDINARY_URL) {
  cloudinary.config(process.env.CLOUDINARY_URL);
} else {
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
  });
}

const cloudinaryConfigured = Boolean(
  process.env.CLOUDINARY_URL ||
  (process.env.CLOUDINARY_CLOUD_NAME &&
    process.env.CLOUDINARY_API_KEY &&
    process.env.CLOUDINARY_API_SECRET)
);

const upload = multer({
  storage: multer.diskStorage({
    destination: os.tmpdir(),
    filename: (req, file, callback) => {
      callback(
        null,
        `bliss-marketing-${crypto.randomBytes(16).toString('hex')}${path.extname(file.originalname).toLowerCase()}`
      );
    },
  }),
  limits: { fileSize: 100 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, callback) => {
    const extension = path.extname(file.originalname).toLowerCase();
    if (!allowedExtensions.has(extension) || !allowedMimeTypes.has(file.mimetype)) {
      return callback(new Error('Upload an MP4, M4V, MOV, or WebM video.'));
    }
    return callback(null, true);
  },
});

function receiveVideoUpload(req, res, next) {
  upload.single('video')(req, res, (error) => {
    if (error) {
      const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      return res.status(status).json({
        success: false,
        error: error.message || 'Video upload failed.',
      });
    }
    return next();
  });
}

function isValidAudience(audience) {
  return allowedAudiences.has(audience);
}

function publicVideo(video) {
  return {
    id: video._id.toString(),
    audience: video.audience,
    title: video.title,
    videoUrl: video.videoUrl,
    order: video.order,
  };
}

router.get('/:audience/videos', async (req, res) => {
  const { audience } = req.params;
  if (!isValidAudience(audience)) {
    return res.status(400).json({ success: false, error: 'Audience must be candidate or employer.' });
  }

  try {
    const videos = await MarketingVideo.find({ audience, isActive: true })
      .sort({ order: 1, createdAt: 1 })
      .lean();
    return res.json({ success: true, data: videos.map(publicVideo) });
  } catch (error) {
    console.error('Marketing playlist load failed:', error);
    return res.status(500).json({ success: false, error: 'Could not load the video playlist.' });
  }
});

router.get('/admin/:audience/videos', requireAdminAuth, async (req, res) => {
  const { audience } = req.params;
  if (!isValidAudience(audience)) {
    return res.status(400).json({ success: false, error: 'Audience must be candidate or employer.' });
  }

  try {
    const videos = await MarketingVideo.find({ audience })
      .sort({ order: 1, createdAt: 1 })
      .lean();
    return res.json({
      success: true,
      data: videos.map((video) => ({
        ...publicVideo(video),
        isActive: video.isActive,
        createdAt: video.createdAt,
      })),
    });
  } catch (error) {
    console.error('Admin marketing playlist load failed:', error);
    return res.status(500).json({ success: false, error: 'Could not load marketing videos.' });
  }
});

router.post('/admin/videos', requireAdminAuth, receiveVideoUpload, async (req, res) => {
  const filePath = req.file?.path;
  try {
    const audience = String(req.body?.audience || '').trim().toLowerCase();
    const title = String(req.body?.title || '').trim();
    if (!isValidAudience(audience)) {
      return res.status(400).json({ success: false, error: 'Audience must be candidate or employer.' });
    }
    if (!title || title.length > 120) {
      return res.status(400).json({ success: false, error: 'Enter a video title of 1 to 120 characters.' });
    }
    if (!req.file) {
      return res.status(400).json({ success: false, error: 'Choose a video to upload.' });
    }
    if (!cloudinaryConfigured) {
      return res.status(503).json({ success: false, error: 'Video storage is not configured on the server.' });
    }

    const uploaded = await cloudinary.uploader.upload(req.file.path, {
      folder: `bliss-connect/marketing/${audience}`,
      resource_type: 'video',
    });
    if (!uploaded.secure_url || !uploaded.public_id) {
      throw new Error('Cloudinary returned incomplete video details.');
    }

    const lastVideo = await MarketingVideo.findOne({ audience }).sort({ order: -1 }).lean();
    const video = await MarketingVideo.create({
      audience,
      title,
      videoUrl: uploaded.secure_url,
      cloudinaryPublicId: uploaded.public_id,
      order: (lastVideo?.order ?? -1) + 1,
      isActive: true,
      createdBy: req.admin?.username || req.admin?.name || 'admin',
    });

    return res.status(201).json({ success: true, data: publicVideo(video) });
  } catch (error) {
    console.error('Marketing video upload failed:', error);
    return res.status(500).json({ success: false, error: 'Could not upload the marketing video.' });
  } finally {
    if (filePath) {
      try {
        await fs.promises.unlink(filePath);
      } catch (error) {
        if (error.code !== 'ENOENT') {
          console.error('Temporary marketing video cleanup failed:', error);
        }
      }
    }
  }
});

router.patch('/admin/videos/:videoId', requireAdminAuth, async (req, res) => {
  const updates = {};
  if (typeof req.body?.title === 'string') {
    const title = req.body.title.trim();
    if (!title || title.length > 120) {
      return res.status(400).json({ success: false, error: 'Title must be 1 to 120 characters.' });
    }
    updates.title = title;
  }
  if (typeof req.body?.isActive === 'boolean') updates.isActive = req.body.isActive;
  if (Object.keys(updates).length === 0) {
    return res.status(400).json({ success: false, error: 'Provide a title or active-state update.' });
  }

  try {
    const video = await MarketingVideo.findByIdAndUpdate(
      req.params.videoId,
      { $set: updates },
      { new: true, runValidators: true }
    ).lean();
    if (!video) return res.status(404).json({ success: false, error: 'Marketing video not found.' });
    return res.json({
      success: true,
      data: { ...publicVideo(video), isActive: video.isActive },
    });
  } catch (error) {
    console.error('Marketing video update failed:', error);
    return res.status(500).json({ success: false, error: 'Could not update the marketing video.' });
  }
});

router.put('/admin/:audience/order', requireAdminAuth, async (req, res) => {
  const { audience } = req.params;
  const { videoIds } = req.body || {};
  if (!isValidAudience(audience)) {
    return res.status(400).json({ success: false, error: 'Audience must be candidate or employer.' });
  }
  if (!Array.isArray(videoIds) || videoIds.some((id) => typeof id !== 'string') ||
      new Set(videoIds).size !== videoIds.length) {
    return res.status(400).json({ success: false, error: 'Provide a unique list of video IDs.' });
  }

  try {
    const existing = await MarketingVideo.find({ audience }).select('_id').lean();
    const existingIds = new Set(existing.map((video) => video._id.toString()));
    if (videoIds.length !== existingIds.size || videoIds.some((id) => !existingIds.has(id))) {
      return res.status(400).json({ success: false, error: 'The order must include every video in this playlist.' });
    }

    if (videoIds.length > 0) {
      await MarketingVideo.bulkWrite(videoIds.map((id, order) => ({
        updateOne: {
          filter: { _id: id, audience },
          update: { $set: { order } },
        },
      })));
    }
    return res.json({ success: true });
  } catch (error) {
    console.error('Marketing playlist reorder failed:', error);
    return res.status(500).json({ success: false, error: 'Could not reorder the playlist.' });
  }
});

router.delete('/admin/videos/:videoId', requireAdminAuth, async (req, res) => {
  try {
    const video = await MarketingVideo.findById(req.params.videoId);
    if (!video) return res.status(404).json({ success: false, error: 'Marketing video not found.' });

    if (video.cloudinaryPublicId) {
      if (!cloudinaryConfigured) {
        return res.status(503).json({
          success: false,
          error: 'Video storage is not configured; the video was not removed.',
        });
      }
      const result = await cloudinary.uploader.destroy(
        video.cloudinaryPublicId,
        { resource_type: 'video' }
      );
      if (!['ok', 'not found'].includes(result.result)) {
        throw new Error('Cloudinary did not confirm video deletion.');
      }
    }
    await video.deleteOne();
    return res.json({ success: true });
  } catch (error) {
    console.error('Marketing video deletion failed:', error);
    return res.status(500).json({ success: false, error: 'Could not delete the marketing video.' });
  }
});

module.exports = router;
