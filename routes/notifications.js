const express = require('express');
const router = express.Router();
const { randomUUID } = require('crypto');
const jwt = require('jsonwebtoken');
const Notification = require('../models/Notification');
const Candidate = require('../models/candidate');
const { createNotification } = require('../utils/notificationHelper');
const PushToken = require('../models/PushToken');
const fcmService = require('../services/fcmService');
const { authenticateToken } = require('../auth/middleware/authMiddleware');
const { verifyToken } = require('../auth/services/authService');
const { verifyEmployerToken } = require('../services/jwtService');
const employerAuth = require('../middleware/employerAuth');

function authenticateNotificationStaff(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) {
    console.warn('[FCM] Token registration rejected: missing bearer token.');
    return res.status(401).json({ success: false, error: 'Authorization token required.' });
  }
  if (!process.env.JWT_SECRET) {
    return res.status(503).json({ success: false, error: 'Staff authentication is not configured.' });
  }

  try {
    const staff = jwt.verify(token, process.env.JWT_SECRET);
    if (!staff.sub || !staff.email || !staff.rank) {
      console.warn('[FCM] Token registration rejected: no valid portal token.');
      return res.status(401).json({ success: false, error: 'Invalid or expired token.' });
    }
    req.staff = staff;
    return next();
  } catch (_) {
    return res.status(401).json({ success: false, error: 'Invalid or expired token.' });
  }
}

function authenticateNotificationEmployer(req, res, next) {
  if (!process.env.JWT_SECRET) {
    return res.status(503).json({ success: false, error: 'Employer authentication is not configured.' });
  }
  return employerAuth(req, res, next);
}

async function authenticatePushRegistrant(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) {
    return res.status(401).json({ success: false, error: 'Authorization token required.' });
  }

  try {
    const user = verifyToken(token);
    if (user?.blissId) {
      req.pushRegistrant = {
        userId: String(user.blissId).trim(),
        userType: 'customer',
      };
      return next();
    }
  } catch (_) {
    // Other portals use their own signed access tokens.
  }

  try {
    const candidateToken = jwt.verify(
      token,
      process.env.CANDIDATE_JWT_SECRET || 'candidate_secret_key',
    );
    if (candidateToken?.id) {
      const candidate = await Candidate.findById(candidateToken.id)
        .select('_id uniqueCode candidateId')
        .lean();
      if (candidate) {
        req.pushRegistrant = {
          userId: String(
            candidate.uniqueCode || candidate.candidateId || candidate._id,
          ).trim(),
          userType: 'customer',
        };
        return next();
      }
    }
  } catch (_) {
    // Continue checking the remaining portal token types.
  }

  try {
    const employer = verifyEmployerToken(token);
    if (employer?.employerId) {
      req.pushRegistrant = {
        userId: String(employer.employerId).trim(),
        userType: 'employer',
      };
      return next();
    }
  } catch (_) {
    // Continue checking the remaining portal token types.
  }

  try {
    const admin = jwt.verify(
      token,
      process.env.ADMIN_JWT_SECRET || 'bliss-admin-dev-secret-change-me',
    );
    if (admin?.username && admin?.role) {
      req.pushRegistrant = {
        userId: String(admin.username).trim().toLowerCase(),
        userType: 'admin',
      };
      return next();
    }
  } catch (_) {
    // Continue checking staff and agent tokens.
  }

  if (process.env.JWT_SECRET) {
    try {
      const staff = jwt.verify(token, process.env.JWT_SECRET);
      const email = String(staff.email || '').trim().toLowerCase();
      if (email && staff.sub && staff.rank && staff.role !== 'agent') {
        req.pushRegistrant = { userId: email, userType: 'staff' };
        return next();
      }
    } catch (_) {
      // Continue checking agent credentials.
    }

    try {
      const agent = jwt.verify(token, process.env.JWT_SECRET);
      if (agent?.sub && agent?.role === 'agent') {
        req.pushRegistrant = {
          userId: String(agent.sub).trim(),
          userType: 'agent',
        };
        return next();
      }
    } catch (_) {
      // Reject tokens that are not valid portal credentials.
    }
  }

  return res.status(401).json({ success: false, error: 'Invalid or expired token.' });
}

router.get('/me', authenticateToken, async (req, res) => {
  try {
    const userId = String(req.user?.blissId || '').trim();
    if (!userId) {
      return res.status(403).json({ success: false, error: 'Customer account required.' });
    }
    const notifications = await Notification.find({ userId })
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();
    return res.json({ success: true, data: notifications });
  } catch (error) {
    console.error('Customer notification list failed:', error.message);
    return res.status(500).json({ success: false, error: 'Could not load notifications.' });
  }
});

function buildNotificationPayload(body) {
  const {
    userId,
    userType,
    title,
    message,
    notificationType,
    actionUrl,
    category,
    entityType,
    entityId,
    candidateName,
    employerName,
    amount,
    currency,
    phoneNumber,
    email,
    html,
    recipientEmail,
    candidateId,
    subject,
    templateName,
    data = {},
  } = body || {};

  return {
    userId: userId || candidateId || recipientEmail || 'system',
    userType: userType || 'candidate',
    title: title || subject || 'Bliss Connect Update',
    message: message || data.message || 'You have a new update from Bliss Connect.',
    notificationType: notificationType || templateName || 'notification',
    actionUrl: actionUrl || data.portalLoginLink || data.uploadDocumentsLink || '',
    category: category || 'candidate',
    entityType: entityType || 'candidate',
    entityId: entityId || candidateId || randomUUID(),
    candidateName: candidateName || data.candidateName || 'Candidate',
    employerName: employerName || data.employerName || '',
    amount: amount ?? data.amount,
    currency: currency || data.currency || 'KES',
    phoneNumber: phoneNumber || data.phoneNumber,
    email: email || recipientEmail || data.email,
    html: html || data.html || '',
    data,
  };
}

router.post('/send', authenticateNotificationStaff, async (req, res) => {
  try {
    const payload = buildNotificationPayload(req.body);
    const {
      title,
      message,
      notificationType,
      actionUrl,
      category,
      entityType,
      entityId,
      candidateName,
      employerName,
      amount,
      currency,
      phoneNumber,
      email,
      html,
      data,
    } = payload;

    const channels = {
      email: { success: false },
      whatsapp: { success: false },
      push: { success: false },
      web: { success: false },
    };

    const note = await createNotification({
      userId: payload.userId,
      userType: payload.userType,
      title,
      message,
      type: notificationType,
      actionUrl,
      category,
      entityType,
      entityId,
      candidateName,
      employerName,
      amount,
      currency,
      phoneNumber,
      email,
      html,
    });

    if (note) {
      channels.web.success = true;
      channels.web.notificationId = note.notificationId;
      channels.inApp = {
        success: true,
        notificationId: note.notificationId,
      };
      const deliveries = note.$locals?.channelDeliveries || {};
      channels.email = deliveries.email || channels.email;
      channels.whatsapp = deliveries.whatsapp || channels.whatsapp;
      const push = note.$locals?.pushDelivery;
      const socket = note.$locals?.socketDelivery;
      if (push) {
        channels.push = {
          success: push.success === true,
          sent: push.sent || 0,
          failed: push.failed || 0,
          ...(push.error ? { error: push.error } : {}),
          ...(push.errors?.length ? { errors: push.errors } : {}),
        };
      }
      if (socket) channels.socket = socket;
    }

    return res.json({
      success: true,
      channels,
      notificationId: note ? note.notificationId : undefined,
      data: {
        title,
        message,
        notificationType,
        entityId,
        ...data,
      },
    });
  } catch (err) {
    console.error('Notification send error:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/create', authenticateNotificationStaff, async (req, res) => {
  try {
    const {
      userId,
      userType,
      title,
      message,
      notificationType,
      actionUrl,
      category,
      entityType,
      entityId,
      candidateName,
      employerName,
      amount,
      currency,
      phoneNumber,
      email,
      html,
    } = req.body;

    if (!userId || !title || !message) {
      return res.status(400).json({ success: false, error: 'userId, title and message required' });
    }

    const note = await createNotification({
      userId,
      userType,
      title,
      message,
      type: notificationType,
      actionUrl,
      category,
      entityType,
      entityId,
      candidateName,
      employerName,
      amount,
      currency,
      phoneNumber,
      email,
      html,
    });

    return res.status(201).json({ success: true, data: note });
  } catch (err) {
    console.error('Notification create error:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/:userId', authenticateNotificationEmployer, async (req, res) => {
  try {
    const { userId } = req.params;
    const employerId = String(req.employer.employerId || '');
    if (userId !== employerId) {
      return res.status(403).json({ success: false, error: 'You can only view your own notifications.' });
    }
    const page = Math.max(Number.parseInt(req.query.page, 10) || 1, 1);
    const limit = Math.min(
      Math.max(Number.parseInt(req.query.limit, 10) || 50, 1),
      100,
    );
    const filter = { userId: employerId, userType: 'employer' };
    if (req.query.unreadOnly === 'true') filter.isRead = false;
    const [notes, count] = await Promise.all([
      Notification.find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
      Notification.countDocuments(filter),
    ]);
    return res.json({ success: true, count, page, limit, data: notes });
  } catch (err) {
    console.error('Notification fetch error:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/user/:userType/:userId', authenticateNotificationEmployer, async (req, res) => {
  try {
    const { userId, userType } = req.params;
    const employerId = String(req.employer.employerId || '');
    if (userType !== 'employer' || userId !== employerId) {
      return res.status(403).json({ success: false, error: 'You can only view your own notifications.' });
    }
    const notes = await Notification.find({
      userId: employerId,
      userType: 'employer',
    }).sort({ createdAt: -1 });
    return res.json({ success: true, data: notes });
  } catch (err) {
    console.error('Notification fetch error:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Register push token (device)
router.post('/register-token', (req, res, next) => {
  console.info('[FCM] Token registration request received.', {
    platform: req.body?.platform || 'unknown',
    hasToken: Boolean(req.body?.token),
  });
  next();
}, authenticatePushRegistrant, async (req, res) => {
  try {
    const { userId, userType, token, platform, marketingOptIn } = req.body;
    if (!userId || !token) {
      console.warn('[FCM] Token registration rejected: missing userId or token.');
      return res.status(400).json({ success: false, error: 'userId and token are required' });
    }
    const registrant = req.pushRegistrant;
    const requestedUserType = String(userType || registrant.userType).trim().toLowerCase();
    const requestedUserId = String(userId).trim();
    const userTypeMatches = registrant.userType === 'customer'
      ? ['candidate', 'customer'].includes(requestedUserType)
      : requestedUserType === registrant.userType;
    const matchesUser = ['staff', 'admin'].includes(registrant?.userType)
      ? registrant.userId === requestedUserId.toLowerCase()
      : registrant?.userId === requestedUserId;
    if (
      !registrant?.userId ||
      !matchesUser ||
      !userTypeMatches
    ) {
      console.warn('[FCM] Token registration rejected: account mismatch.', {
        registeredUserType: registrant?.userType || 'unknown',
        requestedUserType,
        platform: platform || 'unknown',
      });
      return res.status(403).json({ success: false, error: 'You can only register a device for your own account.' });
    }
    // Remove legacy Firebase installation IDs, which FCM HTTP v1 cannot target.
    await PushToken.deleteMany({
      userId: registrant.userId,
      token: /^[A-Za-z0-9_-]{22}$/,
    });
    const update = {
      userType: registrant.userType,
      platform,
      token,
      userId: registrant.userId,
    };
    if (typeof marketingOptIn === 'boolean') {
      update.marketingOptIn = marketingOptIn;
      update.marketingOptInAt = marketingOptIn ? new Date() : null;
    }
    await PushToken.findOneAndUpdate(
      { userId: registrant.userId, token },
      { $set: update },
      { upsert: true },
    );
    console.info('[FCM] Device token registered.', {
      userType: registrant.userType,
      platform: platform || 'unknown',
    });
    return res.json({ success: true, message: 'Token registered' });
  } catch (err) {
    console.error('[FCM] Device token registration failed:', err.message);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Send push (stub) to a userId
router.post('/send-push', authenticateNotificationStaff, async (req, res) => {
  try {
    const { userId, title, message } = req.body;
    if (!userId || !message) return res.status(400).json({ success: false, error: 'userId and message required' });
    const tokens = await PushToken.find({ userId });
    console.info('[FCM] Manual push requested.', { tokenCount: tokens.length });
    const result = await fcmService.sendToTokens(tokens, {
      title: title || 'Bliss Connect',
      message,
    });
    console.info('[FCM] Manual push completed.', {
      sent: result.sent,
      failed: result.failed,
      total: result.total,
    });
    return res.json({ success: result.failed === 0 && result.sent > 0, ...result });
  } catch (err) {
    console.error('[FCM] Manual push failed:', err.message);
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.patch('/:notificationId/read', authenticateNotificationEmployer, async (req, res) => {
  try {
    const { notificationId } = req.params;
    const note = await Notification.findOneAndUpdate(
      {
        notificationId,
        userId: String(req.employer.employerId || ''),
        userType: 'employer',
      },
      { isRead: true },
      { new: true }
    );

    if (!note) {
      return res.status(404).json({ success: false, error: 'Notification not found' });
    }

    return res.json({ success: true, data: note });
  } catch (err) {
    console.error('Notification mark read error:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
