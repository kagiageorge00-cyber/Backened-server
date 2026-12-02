const IMAGE_FIELDS = [
  'coverImage',
  'cover_image',
  'bannerImage',
  'banner_image',
  'jobBanner',
  'jobBannerImage',
  'posterImage',
  'heroImage',
  'featuredImage',
  'jobImage',
  'imageUrl',
  'image_url',
  'previewImage',
  'mainImage',
  'thumbnail',
  'images',
  'imageUrls',
  'jobImages',
  'photos',
  'media',
  'gallery',
  'attachments',
  'image',
];

function collectImageUrls(value) {
  if (Array.isArray(value)) return value.flatMap(collectImageUrls);
  if (typeof value === 'string') return value.trim() ? [value.trim()] : [];
  if (!value || typeof value !== 'object') return [];

  return [
    value.url,
    value.secure_url,
    value.secureUrl,
    value.src,
    value.imageUrl,
    value.image_url,
    value.path,
  ].flatMap(collectImageUrls);
}

function getJobImages(job) {
  const images = IMAGE_FIELDS.flatMap((field) => collectImageUrls(job?.[field]));
  return [...new Set(images)];
}

function resolvePublicImageUrl(image, baseUrl) {
  try {
    const url = new URL(image, baseUrl);
    return url.protocol === 'https:' || url.protocol === 'http:'
      ? url.toString()
      : '';
  } catch {
    return '';
  }
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]);
}

module.exports = {
  escapeHtml,
  getJobImages,
  resolvePublicImageUrl,
};
