const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const multer = require('multer');
const axios = require('axios');
const ffmpeg = require('fluent-ffmpeg');
const ffmpegInstaller = require('@ffmpeg-installer/ffmpeg');
const cloudinary = require('cloudinary').v2;
const MarketingAsset = require('../models/MarketingAsset');
const MarketingVideo = require('../models/MarketingVideo');
const { requireAdminAuth } = require('../middleware/adminAuth');

const router = express.Router();
const allowedKinds = new Set(['image', 'music']);
const allowedAudiences = new Set(['shared', 'candidate', 'employer']);
const allowedPlatforms = new Set(['website', 'youtube', 'facebook', 'tiktok']);
const allowedFiles = {
  image: {
    extensions: new Set(['.jpg', '.jpeg', '.png', '.webp']),
    mimeTypes: new Set(['image/jpeg', 'image/png', 'image/webp']),
    resourceType: 'image',
  },
  music: {
    extensions: new Set(['.mp3', '.m4a', '.wav', '.ogg']),
    mimeTypes: new Set(['audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/ogg', 'audio/x-wav']),
    resourceType: 'video',
  },
};
const acceptedMimeTypes = new Set(
  Object.values(allowedFiles).flatMap((policy) => Array.from(policy.mimeTypes))
);
const pixabayCache = new Map();
const cacheDurationMs = 24 * 60 * 60 * 1000;
const slideDurationSeconds = 5;

ffmpeg.setFfmpegPath(ffmpegInstaller.path);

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
      callback(null, `bliss-asset-${crypto.randomBytes(16).toString('hex')}${path.extname(file.originalname).toLowerCase()}`);
    },
  }),
  limits: { fileSize: 25 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, callback) => {
    if (!acceptedMimeTypes.has(file.mimetype)) {
      return callback(new Error('Choose a supported image or audio file for the selected asset type.'));
    }
    return callback(null, true);
  },
});

function receiveAssetUpload(req, res, next) {
  upload.single('asset')(req, res, (error) => {
    if (error) {
      const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      return res.status(status).json({ success: false, error: error.message || 'Asset upload failed.' });
    }
    return next();
  });
}

function safeAsset(asset) {
  return {
    id: asset._id.toString(),
    kind: asset.kind,
    audience: asset.audience,
    title: asset.title,
    url: asset.url,
    source: asset.source,
    sourcePageUrl: asset.sourcePageUrl,
    attribution: asset.attribution,
    licenseName: asset.licenseName,
    licenseUrl: asset.licenseUrl,
    allowedPlatforms: asset.allowedPlatforms,
    createdAt: asset.createdAt,
  };
}

function validAssetRequest(req) {
  const kind = String(req.body?.kind || '').trim().toLowerCase();
  const audience = String(req.body?.audience || 'shared').trim().toLowerCase();
  const title = String(req.body?.title || '').trim();
  if (!allowedKinds.has(kind)) return 'Asset type must be image or music.';
  if (!allowedAudiences.has(audience)) return 'Audience must be shared, candidate, or employer.';
  if (!title || title.length > 120) return 'Enter a title of 1 to 120 characters.';
  return null;
}

async function downloadCloudinaryAsset(url, destination) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'res.cloudinary.com') {
    throw new Error('Stored media URL is not a trusted Cloudinary asset.');
  }
  const response = await axios.get(url, {
    responseType: 'arraybuffer',
    timeout: 30000,
    maxContentLength: 25 * 1024 * 1024,
  });
  await fs.promises.writeFile(destination, response.data);
}

function renderSlideshow({ imagePaths, audioPath, outputPath }) {
  const command = ffmpeg();
  const filters = [];
  const totalDuration = imagePaths.length * slideDurationSeconds;

  imagePaths.forEach((imagePath, index) => {
    command.input(imagePath).inputOptions(['-loop 1', '-t', String(slideDurationSeconds)]);
    filters.push({
      filter: 'scale',
      options: {
        w: 1920,
        h: 1080,
        force_original_aspect_ratio: 'decrease',
      },
      inputs: `${index}:v`,
      outputs: `scaled${index}`,
    });
    filters.push({
      filter: 'pad',
      options: {
        w: 1920,
        h: 1080,
        x: '(ow-iw)/2',
        y: '(oh-ih)/2',
        color: 'black',
      },
      inputs: `scaled${index}`,
      outputs: `padded${index}`,
    });
    filters.push({
      filter: 'setsar',
      options: '1',
      inputs: `padded${index}`,
      outputs: `sar${index}`,
    });
    filters.push({
      filter: 'format',
      options: 'yuv420p',
      inputs: `sar${index}`,
      outputs: `format${index}`,
    });
    filters.push({
      filter: 'setpts',
      options: 'PTS-STARTPTS',
      inputs: `format${index}`,
      outputs: `slide${index}`,
    });
  });

  filters.push({
    filter: 'concat',
    options: { n: imagePaths.length, v: 1, a: 0 },
    inputs: imagePaths.map((_, index) => `slide${index}`),
    outputs: 'video',
  });

  if (audioPath) {
    command.input(audioPath).inputOptions(['-stream_loop', '-1']);
    const audioIndex = imagePaths.length;
    filters.push({
      filter: 'atrim',
      options: { duration: totalDuration },
      inputs: `${audioIndex}:a`,
      outputs: 'trimmedAudio',
    });
    filters.push({
      filter: 'volume',
      options: '0.35',
      inputs: 'trimmedAudio',
      outputs: 'quietAudio',
    });
    filters.push({
      filter: 'afade',
      options: { type: 'out', start_time: Math.max(0, totalDuration - 1), duration: 1 },
      inputs: 'quietAudio',
      outputs: 'audio',
    });
  }

  return new Promise((resolve, reject) => {
    command
      .complexFilter(filters)
      .outputOptions([
        '-map [video]',
        ...(audioPath ? ['-map [audio]'] : ['-an']),
        '-t', String(totalDuration),
        '-r 25',
        '-c:v libx264',
        '-preset veryfast',
        '-crf 23',
        ...(audioPath ? ['-c:a aac', '-b:a 128k'] : []),
        '-movflags +faststart',
      ])
      .format('mp4')
      .on('end', resolve)
      .on('error', reject)
      .save(outputPath);
  });
}

router.get('/admin/assets', requireAdminAuth, async (req, res) => {
  const { kind, audience } = req.query;
  if (kind && !allowedKinds.has(String(kind))) {
    return res.status(400).json({ success: false, error: 'Asset type must be image or music.' });
  }
  if (audience && !allowedAudiences.has(String(audience))) {
    return res.status(400).json({ success: false, error: 'Invalid audience filter.' });
  }

  try {
    const filter = {};
    if (kind) filter.kind = kind;
    if (audience) filter.audience = audience;
    const assets = await MarketingAsset.find(filter).sort({ createdAt: -1 }).limit(100).lean();
    return res.json({ success: true, data: assets.map(safeAsset) });
  } catch (error) {
    console.error('Marketing asset list failed:', error);
    return res.status(500).json({ success: false, error: 'Could not load media assets.' });
  }
});

router.post('/admin/videos/create-from-images', requireAdminAuth, async (req, res) => {
  const { title, audience, imageAssetIds, musicAssetId } = req.body || {};
  const normalizedTitle = String(title || '').trim();
  if (!['candidate', 'employer'].includes(audience)) {
    return res.status(400).json({ success: false, error: 'Choose a candidate or employer playlist.' });
  }
  if (!normalizedTitle || normalizedTitle.length > 120) {
    return res.status(400).json({ success: false, error: 'Enter a video title of 1 to 120 characters.' });
  }
  if (!Array.isArray(imageAssetIds) ||
      imageAssetIds.length < 1 ||
      imageAssetIds.length > 8 ||
      imageAssetIds.some((id) => typeof id !== 'string') ||
      new Set(imageAssetIds).size !== imageAssetIds.length) {
    return res.status(400).json({ success: false, error: 'Select between 1 and 8 unique images.' });
  }
  if (!cloudinaryConfigured) {
    return res.status(503).json({ success: false, error: 'Video storage is not configured on the server.' });
  }

  let workDir;
  let uploadedPublicId;
  try {
    workDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'bliss-media-maker-'));
    const images = await MarketingAsset.find({
      _id: { $in: imageAssetIds },
      kind: 'image',
      audience: { $in: ['shared', audience] },
    }).lean();
    const imagesById = new Map(images.map((image) => [image._id.toString(), image]));
    if (images.length !== imageAssetIds.length) {
      return res.status(400).json({ success: false, error: 'One or more selected images are unavailable for this audience.' });
    }

    let music = null;
    if (musicAssetId) {
      music = await MarketingAsset.findOne({
        _id: musicAssetId,
        kind: 'music',
        audience: { $in: ['shared', audience] },
      }).lean();
      if (!music) {
        return res.status(400).json({ success: false, error: 'Selected music track is unavailable.' });
      }
      if (!Array.isArray(music.allowedPlatforms) ||
          !music.allowedPlatforms.includes('website')) {
        return res.status(400).json({
          success: false,
          error: 'The selected track is not marked as licensed for the Bliss Connect website. Choose another track or generate without music.',
        });
      }
    }

    const imagePaths = [];
    for (let index = 0; index < imageAssetIds.length; index += 1) {
      const image = imagesById.get(imageAssetIds[index]);
      const imagePath = path.join(workDir, `image-${index}.source`);
      await downloadCloudinaryAsset(image.url, imagePath);
      imagePaths.push(imagePath);
    }

    let audioPath = null;
    if (music) {
      audioPath = path.join(workDir, 'music.source');
      await downloadCloudinaryAsset(music.url, audioPath);
    }

    const outputPath = path.join(workDir, 'marketing-video.mp4');
    await renderSlideshow({ imagePaths, audioPath, outputPath });
    const uploaded = await cloudinary.uploader.upload(outputPath, {
      folder: `bliss-connect/marketing/${audience}`,
      resource_type: 'video',
    });
    if (!uploaded.secure_url || !uploaded.public_id) {
      throw new Error('Cloudinary returned incomplete video details.');
    }
    uploadedPublicId = uploaded.public_id;

    const lastVideo = await MarketingVideo.findOne({ audience }).sort({ order: -1 }).lean();
    const video = await MarketingVideo.create({
      audience,
      title: normalizedTitle,
      videoUrl: uploaded.secure_url,
      cloudinaryPublicId: uploaded.public_id,
      order: (lastVideo?.order ?? -1) + 1,
      isActive: true,
      createdBy: req.admin?.username || 'admin',
    });
    return res.status(201).json({
      success: true,
      data: {
        id: video._id.toString(),
        audience: video.audience,
        title: video.title,
        videoUrl: video.videoUrl,
        order: video.order,
      },
    });
  } catch (error) {
    if (uploadedPublicId && cloudinaryConfigured) {
      await cloudinary.uploader.destroy(uploadedPublicId, { resource_type: 'video' })
        .catch((cleanupError) => console.error('Generated video cleanup failed:', cleanupError));
    }
    console.error('Marketing slideshow creation failed:', error);
    return res.status(500).json({ success: false, error: 'Could not create the video. Check the selected media and try again.' });
  } finally {
    if (workDir) {
      try {
        await fs.promises.rm(workDir, { recursive: true, force: true });
      } catch (error) {
        console.error('Marketing media maker cleanup failed:', error);
      }
    }
  }
});

router.get('/admin/assets/pixabay/search', requireAdminAuth, async (req, res) => {
  const query = String(req.query.q || '').trim().replace(/\s+/g, ' ');
  if (query.length < 2 || query.length > 80) {
    return res.status(400).json({ success: false, error: 'Search must be 2 to 80 characters.' });
  }
  const apiKey = process.env.PIXABAY_API_KEY;
  if (!apiKey) {
    return res.status(503).json({
      success: false,
      error: 'Pixabay search is not configured. Add PIXABAY_API_KEY to the backend environment.',
    });
  }

  const cacheKey = query.toLowerCase();
  const cached = pixabayCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return res.json({ success: true, cached: true, data: cached.data });
  }

  try {
    const response = await axios.get('https://pixabay.com/api/', {
      params: {
        key: apiKey,
        q: query,
        image_type: 'photo',
        safesearch: 'true',
        per_page: 24,
      },
      timeout: 10000,
    });
    const data = (response.data?.hits || []).map((hit) => ({
      id: String(hit.id),
      title: String(hit.tags || 'Pixabay image').slice(0, 120),
      previewUrl: hit.webformatURL,
      sourcePageUrl: hit.pageURL,
      attribution: hit.user ? `Pixabay / ${hit.user}` : 'Pixabay',
      width: hit.webformatWidth,
      height: hit.webformatHeight,
    }));
    pixabayCache.set(cacheKey, { data, expiresAt: Date.now() + cacheDurationMs });
    if (pixabayCache.size > 500) {
      const firstKey = pixabayCache.keys().next().value;
      if (firstKey) pixabayCache.delete(firstKey);
    }
    return res.json({ success: true, cached: false, data });
  } catch (error) {
    console.error('Pixabay search failed:', error.response?.status || error.message);
    return res.status(502).json({ success: false, error: 'Pixabay search is temporarily unavailable.' });
  }
});

router.post('/admin/assets/pixabay/import', requireAdminAuth, async (req, res) => {
  const { title, audience = 'shared', sourcePageUrl, previewUrl, attribution } = req.body || {};
  const normalizedTitle = String(title || '').trim();
  const normalizedAudience = String(audience).trim().toLowerCase();
  let pageUrl;
  let imageUrl;
  try {
    pageUrl = new URL(sourcePageUrl);
    imageUrl = new URL(previewUrl);
  } catch {
    return res.status(400).json({ success: false, error: 'Pixabay returned an invalid asset link.' });
  }
  if (!normalizedTitle || normalizedTitle.length > 120 ||
      !allowedAudiences.has(normalizedAudience) ||
      pageUrl.protocol !== 'https:' ||
      !['pixabay.com', 'www.pixabay.com'].includes(pageUrl.hostname) ||
      imageUrl.protocol !== 'https:' ||
      !imageUrl.hostname.endsWith('.pixabay.com')) {
    return res.status(400).json({ success: false, error: 'Invalid Pixabay asset details.' });
  }
  if (!cloudinaryConfigured) {
    return res.status(503).json({ success: false, error: 'Image storage is not configured on the server.' });
  }

  try {
    const existing = await MarketingAsset.findOne({ source: 'pixabay', sourcePageUrl: pageUrl.href }).lean();
    if (existing) return res.json({ success: true, data: safeAsset(existing), alreadyAdded: true });

    const uploaded = await cloudinary.uploader.upload(imageUrl.href, {
      folder: 'bliss-connect/marketing/assets/images',
      resource_type: 'image',
    });
    if (!uploaded.secure_url || !uploaded.public_id) {
      throw new Error('Cloudinary returned incomplete image details.');
    }
    const asset = await MarketingAsset.create({
      kind: 'image',
      audience: normalizedAudience,
      title: normalizedTitle,
      url: uploaded.secure_url,
      cloudinaryPublicId: uploaded.public_id,
      source: 'pixabay',
      sourcePageUrl: pageUrl.href,
      attribution: String(attribution || 'Pixabay').slice(0, 240),
      licenseName: 'Pixabay Content License',
      licenseUrl: 'https://pixabay.com/service/license-summary/',
      allowedPlatforms: [],
      createdBy: req.admin?.username || 'admin',
    });
    return res.status(201).json({ success: true, data: safeAsset(asset) });
  } catch (error) {
    if (error.code === 11000) {
      const existing = await MarketingAsset.findOne({ source: 'pixabay', sourcePageUrl: pageUrl.href }).lean();
      if (existing) return res.json({ success: true, data: safeAsset(existing), alreadyAdded: true });
    }
    console.error('Pixabay asset import failed:', error);
    return res.status(500).json({ success: false, error: 'Could not import the Pixabay image.' });
  }
});

router.post('/admin/assets/upload', requireAdminAuth, receiveAssetUpload, async (req, res) => {
  const filePath = req.file?.path;
  try {
    const validationError = validAssetRequest(req);
    if (validationError) return res.status(400).json({ success: false, error: validationError });
    const kind = String(req.body.kind).toLowerCase();
    const audience = String(req.body.audience || 'shared').toLowerCase();
    const title = String(req.body.title).trim();
    if (!req.file) return res.status(400).json({ success: false, error: 'Choose a file to upload.' });
    const policy = allowedFiles[kind];
    if (!policy.extensions.has(path.extname(req.file.originalname).toLowerCase()) ||
        !policy.mimeTypes.has(req.file.mimetype)) {
      return res.status(400).json({ success: false, error: 'The selected file does not match the asset type.' });
    }
    if (!cloudinaryConfigured) {
      return res.status(503).json({ success: false, error: 'Media storage is not configured on the server.' });
    }

    let allowed = [];
    if (kind === 'music') {
      try {
        allowed = JSON.parse(req.body.allowedPlatforms || '[]');
      } catch {
        return res.status(400).json({ success: false, error: 'Choose at least one permitted platform.' });
      }
      if (!Array.isArray(allowed) || allowed.length === 0 ||
          allowed.some((platform) => !allowedPlatforms.has(platform)) ||
          new Set(allowed).size !== allowed.length) {
        return res.status(400).json({ success: false, error: 'Choose valid platforms covered by the music license.' });
      }
      if (!String(req.body.licenseName || '').trim()) {
        return res.status(400).json({ success: false, error: 'Enter the music license or rights source.' });
      }
      if (req.body.rightsConfirmed !== 'true') {
        return res.status(400).json({ success: false, error: 'Confirm that you have rights for the selected platforms.' });
      }
    }

    const uploaded = await cloudinary.uploader.upload(req.file.path, {
      folder: `bliss-connect/marketing/assets/${kind}`,
      resource_type: allowedFiles[kind].resourceType,
    });
    if (!uploaded.secure_url || !uploaded.public_id) {
      throw new Error('Cloudinary returned incomplete asset details.');
    }
    const asset = await MarketingAsset.create({
      kind,
      audience,
      title,
      url: uploaded.secure_url,
      cloudinaryPublicId: uploaded.public_id,
      source: 'upload',
      licenseName: String(req.body.licenseName || '').trim().slice(0, 160),
      licenseUrl: String(req.body.licenseUrl || '').trim().slice(0, 500),
      attribution: String(req.body.attribution || '').trim().slice(0, 240),
      allowedPlatforms: allowed,
      createdBy: req.admin?.username || 'admin',
    });
    return res.status(201).json({ success: true, data: safeAsset(asset) });
  } catch (error) {
    console.error('Marketing asset upload failed:', error);
    return res.status(500).json({ success: false, error: 'Could not upload the media asset.' });
  } finally {
    if (filePath) {
      try {
        await fs.promises.unlink(filePath);
      } catch (error) {
        if (error.code !== 'ENOENT') console.error('Temporary marketing asset cleanup failed:', error);
      }
    }
  }
});

router.delete('/admin/assets/:assetId', requireAdminAuth, async (req, res) => {
  try {
    const asset = await MarketingAsset.findById(req.params.assetId);
    if (!asset) return res.status(404).json({ success: false, error: 'Media asset not found.' });
    if (!cloudinaryConfigured) {
      return res.status(503).json({ success: false, error: 'Media storage is not configured; asset was not removed.' });
    }
    const resourceType = asset.kind === 'music' ? 'video' : 'image';
    const result = await cloudinary.uploader.destroy(asset.cloudinaryPublicId, { resource_type: resourceType });
    if (!['ok', 'not found'].includes(result.result)) {
      throw new Error('Cloudinary did not confirm asset deletion.');
    }
    await asset.deleteOne();
    return res.json({ success: true });
  } catch (error) {
    console.error('Marketing asset deletion failed:', error);
    return res.status(500).json({ success: false, error: 'Could not delete the media asset.' });
  }
});

module.exports = router;
