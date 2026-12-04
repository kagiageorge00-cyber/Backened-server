const mongoose = require('mongoose');

const marketingAssetSchema = new mongoose.Schema({
  kind: {
    type: String,
    enum: ['image', 'music', 'voiceover'],
    required: true,
    index: true,
  },
  audience: {
    type: String,
    enum: ['shared', 'candidate', 'employer'],
    default: 'shared',
    index: true,
  },
  title: { type: String, required: true, trim: true, maxlength: 120 },
  url: { type: String, required: true, trim: true },
  cloudinaryPublicId: { type: String, required: true },
  source: { type: String, enum: ['upload', 'pixabay'], required: true },
  sourcePageUrl: { type: String, default: '' },
  attribution: { type: String, default: '' },
  licenseName: { type: String, default: '' },
  licenseUrl: { type: String, default: '' },
  allowedPlatforms: [{
    type: String,
    enum: ['website', 'youtube', 'facebook', 'tiktok'],
  }],
  createdBy: { type: String, default: 'admin' },
}, { timestamps: true });

marketingAssetSchema.index(
  { source: 1, sourcePageUrl: 1 },
  { unique: true, partialFilterExpression: { source: 'pixabay' } }
);

module.exports = mongoose.models.MarketingAsset ||
  mongoose.model('MarketingAsset', marketingAssetSchema);
