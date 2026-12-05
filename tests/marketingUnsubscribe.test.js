process.env.BLISS_JWT_SECRET = 'campaign-unsubscribe-test-secret';

jest.mock('../models/BlissCommunicationUser', () => ({ findOne: jest.fn() }));
jest.mock('../models/WhatsAppContact', () => ({ updateMany: jest.fn() }));
jest.mock('../models/PushToken', () => ({ updateMany: jest.fn() }));

const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const User = require('../models/BlissCommunicationUser');
const WhatsAppContact = require('../models/WhatsAppContact');
const PushToken = require('../models/PushToken');
const authRoutes = require('../auth/routes/authRoutes');

describe('marketing unsubscribe route', () => {
  const app = express();

  beforeAll(() => {
    app.use('/api/auth', authRoutes);
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('disables marketing consent for email, WhatsApp and push', async () => {
    const user = {
      blissId: 'BLISS-2026-001234',
      whatsapp: '+254700000000',
      marketingConsent: true,
      marketingConsentAt: new Date(),
      save: jest.fn().mockResolvedValue(undefined),
    };
    User.findOne.mockResolvedValue(user);
    WhatsAppContact.updateMany.mockResolvedValue({ modifiedCount: 1 });
    PushToken.updateMany.mockResolvedValue({ modifiedCount: 1 });
    const token = jwt.sign({
      sub: user.blissId,
      purpose: 'marketing-unsubscribe',
    }, process.env.BLISS_JWT_SECRET, { expiresIn: '1h' });

    const response = await request(app)
      .get('/api/auth/marketing/unsubscribe')
      .query({ token });

    expect(response.status).toBe(200);
    expect(response.text).toContain('You are unsubscribed');
    expect(user.marketingConsent).toBe(false);
    expect(user.marketingConsentAt).toBeNull();
    expect(user.save).toHaveBeenCalledTimes(1);
    expect(WhatsAppContact.updateMany).toHaveBeenCalledWith(
      { phoneNumber: user.whatsapp },
      { $set: { marketingOptIn: false, marketingOptInAt: null } },
    );
    expect(PushToken.updateMany).toHaveBeenCalledWith(
      { userId: user.blissId },
      { $set: { marketingOptIn: false, marketingOptInAt: null } },
    );
  });

  it('rejects invalid unsubscribe tokens without changing consent', async () => {
    const response = await request(app)
      .get('/api/auth/marketing/unsubscribe')
      .query({ token: 'not-a-token' });

    expect(response.status).toBe(400);
    expect(User.findOne).not.toHaveBeenCalled();
  });
});
