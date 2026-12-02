const {
  identifyLoginMethod,
  buildBlissId,
  signAccessToken,
} = require('../auth/services/authService');
const {
  compareAndUpgradeLegacyPassword,
  isValidBlissAppPasswordHash,
  verifyBlissAppPassword,
} = require('../auth/services/authService');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const CustomerUser = require('../models/BlissCommunicationUser');
const {
  authenticateToken,
  authenticateTokenAllowingTermsUpdate,
} = require('../auth/middleware/authMiddleware');
const {
  CUSTOMER_TERMS_VERSION,
  buildUserPayload,
  enableCustomerNotifications,
  validateCustomerProfile,
} = require('../auth/controllers/authController');

describe('auth service helpers', () => {
  it('detects bliss ids, candidate ids, emails and phone numbers', () => {
    expect(identifyLoginMethod('BLISS-2026-000001')).toBe('bliss_id');
    expect(identifyLoginMethod('CAND-2026-004512')).toBe('candidate_id');
    expect(identifyLoginMethod('john@example.com')).toBe('email');
    expect(identifyLoginMethod('+254712345678')).toBe('phone');
  });

  it('builds a bliss id in the expected format', () => {
    const value = buildBlissId(2026, 1);
    expect(value).toBe('BLISS-2026-000001');
  });

  it('allows registration without selecting services and still completes the profile', () => {
    const validation = validateCustomerProfile({
      fullName: 'Test Customer',
      location: 'Nairobi, Kenya',
      phone: '+254700000000',
      whatsapp: '+254700000001',
      email: 'customer@example.test',
      services: [],
      termsAccepted: true,
      termsVersion: CUSTOMER_TERMS_VERSION,
      notificationsConsent: true,
    });

    expect(validation.isValid).toBe(true);
    expect(validation.profile.services).toEqual([]);
    expect(
      buildUserPayload({
        ...validation.profile,
        _id: { toString: () => 'customer-1' },
        blissId: 'BLISS-2026-000001',
        termsAccepted: true,
        termsVersion: CUSTOMER_TERMS_VERSION,
      }),
    ).toMatchObject({
      profileComplete: true,
      services: [],
      marketingConsent: false,
      notificationsConsent: true,
      notificationChannels: ['in_app', 'fcm'],
    });
  });

  it('records campaign channel consent only when the customer opts in', () => {
    const validation = validateCustomerProfile({
      fullName: 'Test Customer',
      location: 'Nairobi, Kenya',
      phone: '+254700000000',
      whatsapp: '+254700000001',
      email: 'customer@example.test',
      termsAccepted: true,
      termsVersion: CUSTOMER_TERMS_VERSION,
      notificationsConsent: true,
    });

    expect(validation.isValid).toBe(true);
    expect(
      buildUserPayload({
        ...validation.profile,
        _id: { toString: () => 'customer-1' },
        blissId: 'BLISS-2026-000001',
        termsAccepted: true,
        termsVersion: CUSTOMER_TERMS_VERSION,
        marketingConsent: true,
      }),
    ).toMatchObject({
      profileComplete: true,
      marketingConsent: true,
      notificationsConsent: true,
      notificationChannels: ['in_app', 'fcm'],
    });
  });

  it('requires current terms acceptance and marks older agreements incomplete', () => {
    const oldTerms = validateCustomerProfile({
      fullName: 'Test Customer',
      location: 'Nairobi, Kenya',
      phone: '+254700000000',
      whatsapp: '+254700000001',
      email: 'customer@example.test',
      termsAccepted: true,
      termsVersion: '2026-10-25',
      notificationsConsent: true,
    });

    expect(oldTerms.isValid).toBe(false);
    expect(oldTerms.errors).toContain(
      'Review and accept the current Terms of Use.',
    );
    expect(
      buildUserPayload({
        _id: { toString: () => 'customer-1' },
        fullName: 'Test Customer',
        location: 'Nairobi, Kenya',
        phone: '+254700000000',
        whatsapp: '+254700000001',
        termsAccepted: true,
        termsVersion: '2026-10-25',
      }).profileComplete,
    ).toBe(false);
  });

  it('blocks stale customer tokens except for terms reacceptance and logout', () => {
    const token = signAccessToken({
      sub: 'customer-1',
      role: 'customer',
      termsVersion: '2026-10-25',
    });
    const req = { headers: { authorization: `Bearer ${token}` } };
    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    const next = jest.fn();

    authenticateToken(req, res, next);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'CURRENT_TERMS_REQUIRED' }),
    );
    expect(next).not.toHaveBeenCalled();

    authenticateTokenAllowingTermsUpdate(req, res, next);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('persists explicit customer notification consent and enables push channels', async () => {
    const user = {
      _id: { toString: () => 'customer-1' },
      blissId: 'BLISS-2026-000001',
      fullName: 'Test Customer',
      email: 'customer@example.test',
      termsAccepted: true,
      notificationsConsent: false,
      notificationChannels: [],
      save: jest.fn().mockResolvedValue(undefined),
    };
    const findById = jest.spyOn(CustomerUser, 'findById').mockResolvedValue(user);
    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };

    try {
      await enableCustomerNotifications(
        { user: { sub: 'customer-1' }, body: { enabled: true } },
        res,
      );
    } finally {
      findById.mockRestore();
    }

    expect(user.notificationsConsent).toBe(true);
    expect(user.notificationsConsentAt).toBeInstanceOf(Date);
    expect(user.notificationChannels).toEqual(['in_app', 'fcm']);
    expect(user.save).toHaveBeenCalledTimes(1);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: true,
        user: expect.objectContaining({
          notificationsConsent: true,
          notificationChannels: ['in_app', 'fcm'],
        }),
      }),
    );
  });

  it('does not enable customer notifications without explicit consent', async () => {
    const findById = jest.spyOn(CustomerUser, 'findById');
    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };

    try {
      await enableCustomerNotifications(
        { user: { sub: 'customer-1' }, body: { enabled: false } },
        res,
      );
    } finally {
      findById.mockRestore();
    }

    expect(findById).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      message: 'Explicit notification consent is required.',
    });
  });

  it('hashes customer passwords in the Mongoose save hook', async () => {
    const password = 'Secure-Customer-Password1';
    const user = new CustomerUser({
      blissId: 'BLISS-2026-000001',
      fullName: 'Test Customer',
      email: 'customer@example.test',
      phone: '+254700000000',
      country: 'Kenya',
      password,
    });
    const insert = jest
      .spyOn(CustomerUser.collection, 'insertOne')
      .mockResolvedValue({ acknowledged: true, insertedId: user._id });

    try {
      await user.save();
    } finally {
      insert.mockRestore();
    }

    expect(user.password).not.toBe(password);
    await expect(bcrypt.compare(password, user.password)).resolves.toBe(true);
  });

  it('verifies Bliss App scrypt hashes and rejects malformed hashes', async () => {
    const salt = crypto.randomBytes(16).toString('hex');
    const derivedKey = crypto.scryptSync('migrated-password', salt, 64);
    const hash = `${salt}:${derivedKey.toString('hex')}`;

    expect(isValidBlissAppPasswordHash(hash)).toBe(true);
    await expect(verifyBlissAppPassword('migrated-password', hash)).resolves.toBe(true);
    await expect(verifyBlissAppPassword('wrong-password', hash)).resolves.toBe(false);
    await expect(verifyBlissAppPassword('migrated-password', 'malformed')).resolves.toBe(false);
  });

  it('upgrades a valid legacy password after successful verification', async () => {
    const salt = crypto.randomBytes(16).toString('hex');
    const derivedKey = crypto.scryptSync('migrated-password', salt, 64);
    const user = {
      password: await bcrypt.hash('unrelated-password', 4),
      legacyPasswordHash: `${salt}:${derivedKey.toString('hex')}`,
      save: jest.fn().mockResolvedValue(undefined),
    };

    await expect(
      compareAndUpgradeLegacyPassword(user, 'migrated-password'),
    ).resolves.toBe(true);
    expect(user.password).toBe('migrated-password');
    expect(user.legacyPasswordHash).toBeUndefined();
    expect(user.save).toHaveBeenCalledTimes(1);
  });

  it('does not upgrade a legacy password when verification fails', async () => {
    const salt = crypto.randomBytes(16).toString('hex');
    const derivedKey = crypto.scryptSync('migrated-password', salt, 64);
    const legacyPasswordHash = `${salt}:${derivedKey.toString('hex')}`;
    const user = {
      password: await bcrypt.hash('unrelated-password', 4),
      legacyPasswordHash,
      save: jest.fn(),
    };

    await expect(
      compareAndUpgradeLegacyPassword(user, 'wrong-password'),
    ).resolves.toBe(false);
    expect(user.legacyPasswordHash).toBe(legacyPasswordHash);
    expect(user.save).not.toHaveBeenCalled();
  });
});
