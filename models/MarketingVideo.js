const mongoose = require('mongoose');

const marketingVideoSchema = new mongoose.Schema({
  audience: {
    type: String,
    enum: ['candidate', 'employer'],
    required: true,
    index: true,
  },
  title: { type: String, required: true, trim: true, maxlength: 120 },
  videoUrl: { type: String, required: true, trim: true },
  cloudinaryPublicId: { type: String, required: true },
  template: {
    type: String,
    enum: ['candidate_opportunity', 'employer_hiring', 'success_story', 'brand_intro'],
    default: 'brand_intro',
  },
  aspectRatio: { type: String, enum: ['vertical', 'square', 'landscape'], default: 'landscape' },
  order: { type: Number, default: 0 },
  isActive: { type: Boolean, default: true },
  createdBy: { type: String, default: 'admin' },
}, { timestamps: true });

module.exports = mongoose.models.MarketingVideo ||
  mongoose.model('MarketingVideo', marketingVideoSchema);
