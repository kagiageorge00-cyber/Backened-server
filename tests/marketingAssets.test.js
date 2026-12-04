jest.mock('../models/MarketingAsset', () => ({
  find: jest.fn(),
  findOne: jest.fn(),
}));

jest.mock('../middleware/adminAuth', () => ({
  requireAdminAuth: (req, res, next) => {
    if (!req.headers.authorization) {
      return res.status(401).json({ success: false, error: 'Missing authorization header' });
    }
    req.admin = { username: 'test-admin' };
    return next();
  },
}));

jest.mock('axios', () => ({
  get: jest.fn(),
}));

const express = require('express');
const request = require('supertest');
const MarketingAsset = require('../models/MarketingAsset');
const marketingAssets = require('../routes/marketingAssets');

describe('marketing asset routes', () => {
  const app = express();
  const originalPixabayKey = process.env.PIXABAY_API_KEY;

  beforeAll(() => {
    app.use(express.json());
    app.use('/api/marketing', marketingAssets);
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterAll(() => {
    if (originalPixabayKey === undefined) {
      delete process.env.PIXABAY_API_KEY;
    } else {
      process.env.PIXABAY_API_KEY = originalPixabayKey;
    }
  });

  it('requires an admin token for the media library', async () => {
    const response = await request(app).get('/api/marketing/admin/assets');

    expect(response.status).toBe(401);
    expect(MarketingAsset.find).not.toHaveBeenCalled();
  });

  it('includes shared assets in audience-specific media searches', async () => {
    const query = {
      sort: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue([]),
    };
    MarketingAsset.find.mockReturnValue(query);

    const response = await request(app)
      .get('/api/marketing/admin/assets?kind=music&audience=candidate')
      .set('Authorization', 'Bearer test-token');

    expect(response.status).toBe(200);
    expect(MarketingAsset.find).toHaveBeenCalledWith({
      kind: 'music',
      audience: { $in: ['shared', 'candidate'] },
    });
  });

  it('validates stock-search terms before calling Pixabay', async () => {
    const response = await request(app)
      .get('/api/marketing/admin/assets/pixabay/search?q=a')
      .set('Authorization', 'Bearer test-token');

    expect(response.status).toBe(400);
  });

  it('reports the missing Pixabay key instead of returning an empty search', async () => {
    delete process.env.PIXABAY_API_KEY;

    const response = await request(app)
      .get('/api/marketing/admin/assets/pixabay/search?q=business+team')
      .set('Authorization', 'Bearer test-token');

    expect(response.status).toBe(503);
    expect(response.body.error).toContain('PIXABAY_API_KEY');
  });

  it('requires an audience playlist and image selection before rendering', async () => {
    const response = await request(app)
      .post('/api/marketing/admin/videos/create-from-images')
      .set('Authorization', 'Bearer test-token')
      .send({
        title: 'Candidate story',
        audience: 'employer',
        imageAssetIds: [],
      });

    expect(response.status).toBe(400);
    expect(MarketingAsset.find).not.toHaveBeenCalled();
  });

  it('rejects unsupported video formats before accessing media storage', async () => {
    const response = await request(app)
      .post('/api/marketing/admin/videos/create-from-images')
      .set('Authorization', 'Bearer test-token')
      .send({
        title: 'Candidate story',
        audience: 'candidate',
        imageAssetIds: ['0123456789abcdef01234567'],
        format: 'panorama',
        headline: 'Find your next role',
        subheadline: 'Connect with employers.',
        callToAction: 'Get started',
      });

    expect(response.status).toBe(400);
    expect(response.body.error).toContain('format');
    expect(MarketingAsset.find).not.toHaveBeenCalled();
  });

  it('rejects invalid brand colors before accessing media storage', async () => {
    const response = await request(app)
      .post('/api/marketing/admin/videos/create-from-images')
      .set('Authorization', 'Bearer test-token')
      .send({
        title: 'Candidate story',
        audience: 'candidate',
        imageAssetIds: ['0123456789abcdef01234567'],
        format: 'vertical',
        headline: 'Find your next role',
        subheadline: 'Connect with employers.',
        callToAction: 'Get started',
        brandColor: 'red',
      });

    expect(response.status).toBe(400);
    expect(response.body.error).toContain('Brand color');
    expect(MarketingAsset.find).not.toHaveBeenCalled();
  });
});
