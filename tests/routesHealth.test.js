const request = require('supertest');
const mongoose = require('mongoose');
const Job = require('../models/Job');

jest.mock('../../functions/flightSearch', () => ({
  searchFlights: async () => []
}));

const app = require('../server');

describe('Core API endpoint health checks', () => {
  test('root health endpoint responds successfully', async () => {
    const res = await request(app).get('/');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  test('/api/health responds successfully', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  test.each(['https://blissconnect.co.ke', 'https://www.blissconnect.co.ke'])(
    'allows CORS requests from %s',
    async (origin) => {
      const res = await request(app).get('/').set('Origin', origin);
      expect(res.headers['access-control-allow-origin']).toBe(origin);
    }
  );

  test('job preview View button opens the frontend job page', async () => {
    const findOne = jest.spyOn(Job, 'findOne').mockResolvedValue({
      jobId: 'JOB-2026-123456',
      title: 'Registered Nurse',
      jobTitle: 'Registered Nurse',
      jobSummary: 'Provide patient care.',
      description: 'Provide patient care.',
      coverImage: 'https://cdn.example.test/jobs/nurse-banner.jpg',
      images: ['https://cdn.example.test/jobs/nurse-banner.jpg'],
    });

    try {
      const res = await request(app).get('/jobs/JOB-2026-123456');
      expect(res.status).toBe(200);
      expect(res.text).toContain(
        'href="https://blissconnect.co.ke/jobs/JOB-2026-123456">View this job on Bliss Connect'
      );
      expect(res.text).toContain(
        '<meta property="og:image" content="https://cdn.example.test/jobs/nurse-banner.jpg">',
      );
      expect(res.text).toContain(
        '<meta name="twitter:image" content="https://cdn.example.test/jobs/nurse-banner.jpg">',
      );
      expect(res.text).toContain(
        '<link rel="canonical" href="https://blissconnect.co.ke/jobs/JOB-2026-123456">',
      );
    } finally {
      findOne.mockRestore();
    }
  });

  test('/api/health/ready fails when MongoDB is unavailable', async () => {
    const previousState = mongoose.connection.readyState;
    mongoose.connection.readyState = 0;
    try {
      const res = await request(app).get('/api/health/ready');
      expect(res.status).toBe(503);
      expect(res.body).toMatchObject({ success: false, status: 'not_ready' });
    } finally {
      mongoose.connection.readyState = previousState;
    }
  });

  test('/api/health/ready succeeds when MongoDB is connected', async () => {
    const previousState = mongoose.connection.readyState;
    mongoose.connection.readyState = 1;
    try {
      const res = await request(app).get('/api/health/ready');
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ success: true, status: 'ready' });
    } finally {
      mongoose.connection.readyState = previousState;
    }
  });

  test('/api/admin/health responds successfully', async () => {
    const res = await request(app).get('/api/admin/health');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  test('/register endpoint accepts required fields', async () => {
    const res = await request(app)
      .post('/register')
      .send({ name: 'Test', email: 'test@example.com', phone: '1234567890', userType: 'candidate' });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  test('/payment endpoint accepts required fields', async () => {
    const res = await request(app)
      .post('/payment')
      .send({ userId: 'user-1', amount: 100 });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.transactionId).toBeDefined();
  });

  test('/flightSearch responds successfully with a flight array', async () => {
    const res = await request(app)
      .post('/flightSearch')
      .send({ origin: 'NBO', destination: 'JFK', date: '2025-01-01' });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(Array.isArray(res.body.flights)).toBe(true);
  });
});
