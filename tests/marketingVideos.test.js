jest.mock('../models/MarketingVideo', () => ({
  find: jest.fn(),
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

const express = require('express');
const request = require('supertest');
const MarketingVideo = require('../models/MarketingVideo');
const marketingVideos = require('../routes/marketingVideos');

describe('marketing video routes', () => {
  const app = express();

  beforeAll(() => {
    app.use(express.json());
    app.use('/api/marketing', marketingVideos);
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('serves only active videos from the requested public audience playlist', async () => {
    const videos = [{
      _id: 'video-1',
      audience: 'candidate',
      title: 'Find your next opportunity',
      videoUrl: 'https://res.cloudinary.com/example/video/upload/sample.mp4',
      order: 0,
      isActive: true,
    }];
    const query = {
      sort: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue(videos),
    };
    MarketingVideo.find.mockReturnValue(query);

    const response = await request(app).get('/api/marketing/candidate/videos');

    expect(response.status).toBe(200);
    expect(MarketingVideo.find).toHaveBeenCalledWith({
      audience: 'candidate',
      isActive: true,
    });
    expect(response.body.data).toEqual([{
      id: 'video-1',
      audience: 'candidate',
      title: 'Find your next opportunity',
      videoUrl: 'https://res.cloudinary.com/example/video/upload/sample.mp4',
      order: 0,
    }]);
  });

  it('rejects unsupported public playlist audiences', async () => {
    const response = await request(app).get('/api/marketing/other/videos');

    expect(response.status).toBe(400);
    expect(MarketingVideo.find).not.toHaveBeenCalled();
  });

  it('requires an admin token before accepting video uploads', async () => {
    const response = await request(app)
      .post('/api/marketing/admin/videos')
      .field('audience', 'candidate')
      .field('title', 'Campaign');

    expect(response.status).toBe(401);
  });
});
