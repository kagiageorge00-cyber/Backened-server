const logger = require('../../utils/logger');
const { validateRegisterPayload, validateLoginPayload } = require('../validation/authValidation');
const { buildBlissId, identifyLoginMethod, hashPassword, comparePassword, compareAndUpgradeLegacyPassword, signAccessToken, verifyToken, randomToken } = require('../services/authService');
const AuthRepository = require('../repositories/authRepository');
const UserModel = require('../../models/BlissCommunicationUser');
const CandidateModel = require('../../models/candidate');
const VerificationTokenModel = require('../../models/BlissVerificationToken');
const LoginHistoryModel = require('../../models/LoginHistory');
const WhatsAppOptOutModel = require('../../models/WhatsAppOptOut');
const WhatsAppContactModel = require('../../models/WhatsAppContact');
const PushTokenModel = require('../../models/PushToken');
const CustomerAuthSession = require('../../models/CustomerAuthSession');
const whatsappCloudService = require('../../services/whatsappCloudService');
const whatsappContactService = require('../../services/whatsappContactService');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { BACKEND_URL } = require('../../config');
const { CUSTOMER_TERMS_VERSION } = require('../policyVersions');

const authRepository = new AuthRepository();

function getMarketingJwtSecret() {
  if (process.env.BLISS_JWT_SECRET) return process.env.BLISS_JWT_SECRET;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('BLISS_JWT_SECRET must be configured to process campaign unsubscribes.');
  }
  return 'bliss-auth-secret';
}

async function unsubscribeMarketing(req, res) {
  try {
    const token = String(req.query.token || '');
    if (!token) {
      return res.status(400).send('This unsubscribe link is invalid or has expired.');
    }
    const payload = jwt.verify(token, getMarketingJwtSecret());
    if (payload.purpose !== 'marketing-unsubscribe' || !payload.sub) {
      return res.status(400).send('This unsubscribe link is invalid or has expired.');
    }

    const user = await UserModel.findOne({ blissId: payload.sub });
    if (!user) {
      return res.status(404).send('The Bliss Connect account for this link was not found.');
    }

    await Promise.all([
      ...(user.whatsapp ? [WhatsAppContactModel.updateMany(
        { phoneNumber: user.whatsapp },
        { $set: { marketingOptIn: false, marketingOptInAt: null } },
      )] : []),
      PushTokenModel.updateMany(
        { userId: user.blissId },
        { $set: { marketingOptIn: false, marketingOptInAt: null } },
      ),
    ]);

    user.marketingConsent = false;
    user.marketingConsentAt = null;
    await user.save();

    return res.type('html').send(
      '<!doctype html><html><head><meta charset="utf-8"><title>Unsubscribed</title></head>' +
      '<body style="font-family:Arial,sans-serif;max-width:560px;margin:64px auto;padding:24px;color:#17342d">' +
      '<h1>You are unsubscribed</h1><p>You will no longer receive Bliss Connect marketing campaigns.</p>' +
      `<p><a href="${BACKEND_URL}">Return to Bliss Connect</a></p></body></html>`,
    );
  } catch (error) {
    if (error.name === 'TokenExpiredError' || error.name === 'JsonWebTokenError') {
      return res.status(400).send('This unsubscribe link is invalid or has expired.');
    }
    logger.error('Marketing unsubscribe failed', { error: error.message });
    return res.status(500).send('We could not update your preferences. Please try again later.');
  }
}

function buildUserPayload(user) {
  const services = Array.isArray(user.services) ? user.services : [];
  const profileComplete = Boolean(
    user.location &&
      user.phone &&
      user.whatsapp &&
    user.termsAccepted &&
    user.termsVersion === CUSTOMER_TERMS_VERSION,
  );
  return {
    id: user._id?.toString?.() || user.id,
    blissId: user.blissId,
    candidateId: user.candidateId || null,
    fullName: user.fullName,
    email: user.email,
    phone: user.phone,
    whatsapp: user.whatsapp || '',
    location: user.location || '',
    country: user.country,
    services,
    notificationChannels: Array.isArray(user.notificationChannels) &&
      user.notificationChannels.length > 0
      ? user.notificationChannels
      : user.notificationsConsent
        ? CUSTOMER_NOTIFICATION_CHANNELS
        : [],
    profileComplete,
    termsAccepted: Boolean(user.termsAccepted),
    termsVersion: user.termsVersion || '',
    notificationsConsent: Boolean(user.notificationsConsent),
    marketingConsent: Boolean(user.marketingConsent),
    authProvider: user.authProvider || 'password',
    emailVerified: Boolean(user.emailVerified),
    phoneVerified: Boolean(user.phoneVerified),
    whatsappVerified: Boolean(user.whatsappVerified),
    status: user.status || 'active',
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

const CUSTOMER_SERVICES = new Set([
  'Overseas job recruitment and applications',
  'Visa processing and ticketing',
  'Passport and other travel documents',
  'Birth certificate applications',
  'Medical examinations and GAMCA bookings',
  'Invitation letters and work permits',
  'Flights, hotels and holiday packages',
  'Candidate and employer marketplace',
  'Office appointments and customer support',
]);
const CUSTOMER_NOTIFICATION_CHANNELS = Object.freeze([
  'in_app',
  'fcm',
]);

async function subscribeCustomerToWhatsApp(user) {
  if (!user.notificationsConsent || !user.marketingConsent || !user.whatsapp) {
    return null;
  }
  try {
    const { contact } = await whatsappContactService.createOrUpdateContact({
      fullName: user.fullName,
      phoneNumber: user.whatsapp,
      source: 'bliss_connect_registration',
      tags: ['bliss-connect-customer'],
      optedIn: true,
      marketingOptIn: true,
      serviceNotificationOptIn: true,
    });
    await WhatsAppOptOutModel.deleteOne({ phoneNumber: contact.phoneNumber });
    return true;
  } catch (error) {
    logger.error('Customer WhatsApp campaign opt-in could not be saved', {
      blissId: user.blissId,
      error: error.message,
    });
    return false;
  }
}

function createCustomerBlissId() {
  return buildBlissId(new Date().getFullYear(), crypto.randomInt(1, 1000000));
}

function validateCustomerProfile(body, { requirePassword = false } = {}) {
  const fullName = typeof body.fullName === 'string' ? body.fullName.trim() : '';
  const location = typeof body.location === 'string' ? body.location.trim() : '';
  const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
  const whatsapp = typeof body.whatsapp === 'string' ? body.whatsapp.trim() : '';
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const services = Array.isArray(body.services)
    ? [...new Set(body.services.filter((service) => typeof service === 'string').map((service) => service.trim()).filter(Boolean))]
    : [];
  const phonePattern = /^\+?[1-9]\d{7,14}$/;
  const normalizedPhone = phone.replace(/[\s().-]/g, '');
  const normalizedWhatsapp = whatsapp.replace(/[\s().-]/g, '');
  const password = typeof body.password === 'string' ? body.password : '';
  const errors = [];

  if (fullName.length < 2) errors.push('Full name is required.');
  if (location.length < 2) errors.push('Location is required.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.push('A valid email is required.');
  if (!phonePattern.test(normalizedPhone)) errors.push('A valid mobile number is required.');
  if (!phonePattern.test(normalizedWhatsapp)) errors.push('A valid WhatsApp number is required.');
  if (services.some((service) => !CUSTOMER_SERVICES.has(service))) {
    errors.push('Choose services from the available Bliss Connect service list.');
  }
  if (body.termsAccepted !== true) errors.push('You must agree to the Terms and Privacy Policy.');
  if (body.termsVersion !== CUSTOMER_TERMS_VERSION) {
    errors.push('Review and accept the current Terms of Use.');
  }
  if (body.notificationsConsent !== true) {
    errors.push('You must agree to receive service notifications.');
  }
  if (requirePassword) {
    if (password.length < 10) errors.push('Password must be at least 10 characters long.');
    if (
      !/[A-Z]/.test(password) ||
      !/[a-z]/.test(password) ||
      !/[0-9]/.test(password) ||
      !/[^A-Za-z0-9]/.test(password)
    ) {
      errors.push('Password must include uppercase, lowercase, numbers, and symbols.');
    }
    if (password !== body.confirmPassword) errors.push('Passwords do not match.');
  }

  return {
    isValid: errors.length === 0,
    errors,
    profile: {
      fullName,
      location,
      phone: normalizedPhone,
      whatsapp: normalizedWhatsapp,
      email,
      services,
      notificationsConsent: body.notificationsConsent === true,
    },
  };
}

function buildCustomerUser(profile, extras = {}) {
  const country = profile.location.split(',').pop().trim() || profile.location;
  const marketingConsent =
    profile.notificationsConsent && extras.marketingConsent === true;
  return {
    ...extras,
    blissId: createCustomerBlissId(),
    fullName: profile.fullName,
    email: profile.email,
    phone: profile.phone,
    whatsapp: profile.whatsapp,
    location: profile.location,
    country,
    services: profile.services,
    termsAccepted: true,
    termsVersion: CUSTOMER_TERMS_VERSION,
    termsAcceptedAt: new Date(),
    notificationsConsent: profile.notificationsConsent,
    notificationsConsentAt: profile.notificationsConsent ? new Date() : null,
    notificationChannels: profile.notificationsConsent
      ? CUSTOMER_NOTIFICATION_CHANNELS
      : [],
    marketingConsent,
    marketingConsentAt: marketingConsent ? new Date() : null,
    userType: 'customer',
    emailVerified: false,
    phoneVerified: false,
    status: 'active',
  };
}

function hashRefreshToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

async function issueCustomerTokens(user, role = 'customer') {
  const refreshToken = crypto.randomBytes(48).toString('base64url');
  await CustomerAuthSession.create({
    tokenHash: hashRefreshToken(refreshToken),
    userId: user._id,
    role,
  });
  return {
    accessToken: signAccessToken({
      sub: user._id.toString(),
      blissId: user.blissId,
      role,
      termsVersion: user.termsVersion || '',
    }),
    refreshToken,
  };
}

async function registerCustomer(req, res) {
  try {
    const validation = validateCustomerProfile(req.body, { requirePassword: true });
    if (!validation.isValid) {
      return res.status(400).json({
        success: false,
        message: 'Customer profile validation failed.',
        errors: validation.errors,
      });
    }
    const existing = await UserModel.findOne({
      $or: [{ email: validation.profile.email }, { phone: validation.profile.phone }],
    });
    if (existing) {
      return res.status(409).json({
        success: false,
        message: 'An account already exists with this email or mobile number.',
      });
    }

    const user = await authRepository.createUser(
      UserModel,
      buildCustomerUser(validation.profile, {
        password: req.body.password,
        authProvider: 'password',
        marketingConsent: req.body.marketingConsent === true,
      }),
    );
    const campaignSubscribed = await subscribeCustomerToWhatsApp(user);
    const tokens = await issueCustomerTokens(user);
    logger.info('Customer registration success', {
      blissId: user.blissId,
      email: user.email,
    });
    return res.status(201).json({
      success: true,
      message: 'Customer account created successfully.',
      ...tokens,
      user: buildUserPayload(user),
      whatsappCampaignSubscribed: campaignSubscribed,
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({
        success: false,
        message: 'An account already exists with this email or mobile number.',
      });
    }
    logger.error('Customer registration error', { error: error.message });
    return res.status(500).json({
      success: false,
      message: 'Customer account could not be created.',
    });
  }
}

async function completeCustomerProfile(req, res) {
  try {
    const validation = validateCustomerProfile(req.body);
    if (!validation.isValid) {
      return res.status(400).json({
        success: false,
        message: 'Customer profile validation failed.',
        errors: validation.errors,
      });
    }
    const user = await UserModel.findById(req.user.sub);
    if (!user) {
      return res.status(404).json({ success: false, message: 'Account not found.' });
    }
    const duplicatePhone = await UserModel.findOne({
      phone: validation.profile.phone,
      _id: { $ne: user._id },
    });
    if (duplicatePhone) {
      return res.status(409).json({
        success: false,
        message: 'This mobile number is already associated with another account.',
      });
    }
    Object.assign(user, buildCustomerUser(validation.profile, {
      marketingConsent: req.body.marketingConsent === true,
    }));
    user.termsVersion = CUSTOMER_TERMS_VERSION;
    await user.save();
    const campaignSubscribed = await subscribeCustomerToWhatsApp(user);
    return res.json({
      success: true,
      message: 'Customer profile completed.',
      ...(await issueCustomerTokens(user)),
      user: buildUserPayload(user),
      whatsappCampaignSubscribed: campaignSubscribed,
    });
  } catch (error) {
    logger.error('Customer profile completion error', { error: error.message });
    return res.status(500).json({
      success: false,
      message: 'Customer profile could not be completed.',
    });
  }
}

async function updateCustomerServices(req, res) {
  try {
    const submitted = req.body?.services;
    if (
      !Array.isArray(submitted) ||
      submitted.some(
        (service) =>
          typeof service !== 'string' ||
          !CUSTOMER_SERVICES.has(service.trim()),
      )
    ) {
      return res.status(400).json({
        success: false,
        message: 'Choose services from the available Bliss Connect service list.',
      });
    }

    const services = [...new Set(submitted.map((service) => service.trim()))];
    const user = await UserModel.findById(req.user.sub);
    if (!user) {
      return res.status(404).json({ success: false, message: 'Account not found.' });
    }
    user.services = services;
    await user.save();
    return res.json({
      success: true,
      message: 'Service interests updated.',
      user: buildUserPayload(user),
    });
  } catch (error) {
    logger.error('Customer service-interest update error', {
      error: error.message,
    });
    return res.status(500).json({
      success: false,
      message: 'Service interests could not be updated.',
    });
  }
}

async function enableCustomerNotifications(req, res) {
  try {
    if (req.body?.enabled !== true) {
      return res.status(400).json({
        success: false,
        message: 'Explicit notification consent is required.',
      });
    }

    const user = await UserModel.findById(req.user.sub);
    if (!user) {
      return res.status(404).json({ success: false, message: 'Account not found.' });
    }

    user.notificationsConsent = true;
    user.notificationsConsentAt = new Date();
    user.notificationChannels = CUSTOMER_NOTIFICATION_CHANNELS;
    await user.save();
    return res.json({
      success: true,
      message: 'Service notification consent updated.',
      user: buildUserPayload(user),
    });
  } catch (error) {
    logger.error('Customer notification-consent update error', {
      error: error.message,
    });
    return res.status(500).json({
      success: false,
      message: 'Notification consent could not be updated.',
    });
  }
}

async function register(req, res) {
  try {
    const validation = validateRegisterPayload(req.body);
    if (!validation.isValid) {
      return res.status(400).json({ success: false, message: 'Validation failed.', errors: validation.errors });
    }

    const email = String(req.body.email).trim().toLowerCase();
    const phone = String(req.body.phone).trim();
    const existing = await UserModel.findOne({ $or: [{ email }, { phone }] });
    if (existing) {
      return res.status(409).json({ success: false, message: 'An account already exists with this email or phone.' });
    }

    const passwordHash = await hashPassword(req.body.password);
    const blissId = buildBlissId();

    const user = await authRepository.createUser(UserModel, {
      blissId,
      fullName: req.body.fullName.trim(),
      email,
      phone,
      country: req.body.country.trim(),
      password: passwordHash,
      emailVerified: false,
      phoneVerified: false,
      status: 'active',
    });

    const verificationToken = await randomToken();
    await authRepository.createVerificationToken(VerificationTokenModel, {
      userId: user._id,
      token: verificationToken,
      type: 'email',
      expiresAt: new Date(Date.now() + 1000 * 60 * 60 * 24),
      used: false,
    });

    const { accessToken, refreshToken } = await issueCustomerTokens(user, 'user');

    logger.info('Auth register success', { blissId: user.blissId, email });
    return res.status(201).json({
      success: true,
      message: 'Registration successful.',
      accessToken,
      refreshToken,
      user: buildUserPayload(user),
      verificationToken,
    });
  } catch (error) {
    logger.error('Auth register error', { error: error.message });
    return res.status(500).json({ success: false, message: 'Registration failed.', error: error.message });
  }
}

async function login(req, res) {
  try {
    const validation = validateLoginPayload(req.body);
    if (!validation.isValid) {
      return res.status(400).json({ success: false, message: 'Validation failed.', errors: validation.errors });
    }

    const identifier = String(req.body.identifier || '').trim();
    const password = String(req.body.password || '');
    const method = identifyLoginMethod(identifier);

    let user = null;
    if (method === 'candidate_id' || method === 'bliss_id' || method === 'email' || method === 'phone') {
      user = await authRepository.findUserByIdentifier(identifier, UserModel, {
        includeLegacyPasswordHash: true,
      });
    }

    if (!user) {
      const candidate = await authRepository.findCandidateByIdentifier(CandidateModel, identifier);
      if (!candidate) {
        return res.status(404).json({ success: false, message: 'Account not found.' });
      }
      const passwordMatch = await comparePassword(password, candidate.password || '');
      if (!passwordMatch) {
        return res.status(401).json({ success: false, message: 'Incorrect password.' });
      }

      const linkedUser = await UserModel.findOne({ candidateId: candidate.uniqueCode || candidate.candidateId || identifier });
      if (!linkedUser) {
        const newUser = await authRepository.createUser(UserModel, {
          blissId: buildBlissId(),
          candidateId: candidate.uniqueCode || candidate.candidateId || identifier,
          fullName: candidate.fullName || candidate.name || 'Candidate',
          email: candidate.email || '',
          phone: candidate.phone || '',
          country: candidate.country || 'Unknown',
          password: await hashPassword(password),
          emailVerified: Boolean(candidate.isVerified),
          phoneVerified: Boolean(candidate.isVerified),
          status: 'active',
        });
        user = newUser;
      } else {
        user = linkedUser;
      }
    } else {
      const passwordMatch = await compareAndUpgradeLegacyPassword(user, password);
      if (!passwordMatch) {
        return res.status(401).json({ success: false, message: 'Incorrect password.' });
      }
    }

    if (user.status === 'suspended') {
      return res.status(403).json({ success: false, message: 'Account suspended.' });
    }

    const { accessToken, refreshToken } = await issueCustomerTokens(user, 'user');

    await authRepository.createLoginRecord(LoginHistoryModel, {
      userId: user._id,
      ipAddress: req.ip,
      device: req.get('User-Agent') || 'unknown',
      browser: req.get('User-Agent') || 'unknown',
      loginTime: new Date(),
    });

    logger.info('Auth login success', { blissId: user.blissId, method });
    return res.json({
      success: true,
      message: 'Login successful.',
      accessToken,
      refreshToken,
      user: buildUserPayload(user),
      verificationStatus: {
        emailVerified: Boolean(user.emailVerified),
        phoneVerified: Boolean(user.phoneVerified),
      },
    });
  } catch (error) {
    logger.error('Auth login error', { error: error.message });
    return res.status(500).json({ success: false, message: 'Login failed.', error: error.message });
  }
}

async function profile(req, res) {
  try {
    const user = await UserModel.findById(req.user.sub);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }
    return res.json({ success: true, user: buildUserPayload(user) });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Profile lookup failed.', error: error.message });
  }
}

async function verifyEmail(req, res) {
  try {
    const { token } = req.body;
    if (!token) {
      return res.status(400).json({ success: false, message: 'Verification token is required.' });
    }

    const record = await VerificationTokenModel.findOne({ token, type: 'email', used: false });
    if (!record) {
      return res.status(404).json({ success: false, message: 'Verification token not found.' });
    }

    const user = await UserModel.findById(record.userId);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    user.emailVerified = true;
    await user.save();
    record.used = true;
    await record.save();

    return res.json({ success: true, message: 'Email verified successfully.', user: buildUserPayload(user) });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Email verification failed.', error: error.message });
  }
}

async function forgotPassword(req, res) {
  try {
    const { identifier } = req.body;
    if (!identifier) {
      return res.status(400).json({ success: false, message: 'Identifier is required.' });
    }
    const user = await authRepository.findUserByIdentifier(identifier, UserModel);
    if (!user) {
      return res.status(404).json({ success: false, message: 'Account not found.' });
    }
    return res.json({ success: true, message: 'Password reset instructions sent.' });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Password reset failed.', error: error.message });
  }
}

async function resetPassword(req, res) {
  try {
    const { identifier, password } = req.body;
    if (!identifier || !password) {
      return res.status(400).json({ success: false, message: 'Identifier and password are required.' });
    }
    const user = await authRepository.findUserByIdentifier(identifier, UserModel);
    if (!user) {
      return res.status(404).json({ success: false, message: 'Account not found.' });
    }
    user.passwordHash = await hashPassword(password);
    await user.save();
    await CustomerAuthSession.updateMany(
      { userId: user._id, revokedAt: null },
      { $set: { revokedAt: new Date() } },
    );
    return res.json({ success: true, message: 'Password reset successfully.' });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Password reset failed.', error: error.message });
  }
}

async function refresh(req, res) {
  try {
    const { refreshToken } = req.body;
    if (!refreshToken) {
      return res.status(400).json({ success: false, message: 'Refresh token is required.' });
    }
    let session = await CustomerAuthSession.findOne({
      tokenHash: hashRefreshToken(refreshToken),
      revokedAt: null,
    });
    if (!session) {
      let legacyPayload;
      try {
        legacyPayload = verifyToken(refreshToken);
      } catch (_) {
        return res.status(401).json({ success: false, message: 'Refresh token expired or invalid.' });
      }
      if (!legacyPayload.sub) {
        return res.status(401).json({ success: false, message: 'Refresh token expired or invalid.' });
      }
      session = await CustomerAuthSession.create({
        tokenHash: hashRefreshToken(refreshToken),
        userId: legacyPayload.sub,
        role: legacyPayload.role || 'user',
      });
    }

    const user = await UserModel.findById(session.userId);
    if (!user || user.status === 'suspended') {
      return res.status(401).json({ success: false, message: 'This account cannot refresh its session.' });
    }
    session.lastUsedAt = new Date();
    await session.save();
    const role = session.role || 'user';
    const accessToken = signAccessToken({
      sub: user._id.toString(),
      blissId: user.blissId,
      role,
    });
    return res.json({
      success: true,
      accessToken,
      refreshToken,
    });
  } catch (error) {
    return res.status(401).json({ success: false, message: 'Refresh token expired or invalid.' });
  }
}

async function logout(req, res) {
  try {
    const { refreshToken } = req.body || {};
    if (refreshToken) {
      await CustomerAuthSession.updateOne(
        {
          tokenHash: hashRefreshToken(refreshToken),
          userId: req.user.sub,
          revokedAt: null,
        },
        { $set: { revokedAt: new Date() } },
      );
    }
    return res.json({ success: true, message: 'Logout successful.' });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Logout failed.', error: error.message });
  }
}

module.exports = {
  CUSTOMER_TERMS_VERSION,
  register,
  registerCustomer,
  completeCustomerProfile,
  updateCustomerServices,
  enableCustomerNotifications,
  validateCustomerProfile,
  buildUserPayload,
  subscribeCustomerToWhatsApp,
  login,
  profile,
  verifyEmail,
  forgotPassword,
  resetPassword,
  refresh,
  logout,
  unsubscribeMarketing,
};
