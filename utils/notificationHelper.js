const Notification = require('../models/Notification');
const Candidate = require('../models/candidate');
const Employer = require('../models/Employer');
const User = require('../models/User');
const mongoose = require('mongoose');
const { sendWhatsAppMessage } = require('../whatsapp');
const { sendEmail } = require('../email');
const crypto = require('crypto');

function normalizePhone(value) {
  if (!value) return null;
  const phone = String(value).replace(/[\s\-()]/g, '');
  return /^\+?[0-9]{7,15}$/.test(phone) ? phone : null;
}

function normalizeEmail(value) {
  if (!value) return null;
  const email = String(value).trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

async function resolveRecipient(userId) {
  if (!userId) return {};
  const id = String(userId).trim();
  const directPhone = normalizePhone(id);
  const directEmail = normalizeEmail(id);

  if (directPhone || directEmail) {
    return {
      phoneNumber: directPhone,
      email: directEmail,
    };
  }

  const candidateQuery = [
    { phone: id },
    { email: id },
    { uniqueCode: id },
    { candidateId: id },
  ];

  if (mongoose.Types.ObjectId.isValid(id)) {
    candidateQuery.push({ _id: id });
  }

  const candidate = await Candidate.findOne({ $or: candidateQuery }).lean();
  if (candidate) {
    return {
      phoneNumber: normalizePhone(candidate.phone),
      email: normalizeEmail(candidate.email),
    };
  }

  const userQuery = [{ phone: id }, { email: id }];
  if (mongoose.Types.ObjectId.isValid(id)) {
    userQuery.push({ _id: id }, { candidateId: id });
  }

  const user = await User.findOne({ $or: userQuery }).lean();
  if (user) {
    return {
      phoneNumber: normalizePhone(user.phone),
      email: normalizeEmail(user.email),
    };
  }

  const employer = await Employer.findOne({
    $or: [
      { employerId: id },
      { email: id },
      { phone: id },
    ],
  }).lean();
  if (employer) {
    return {
      phoneNumber: normalizePhone(employer.whatsappNumber || employer.phone),
      email: normalizeEmail(employer.email),
    };
  }

  return {};
}

async function createNotification({ 
  userId, 
  title, 
  message, 
  type, 
  actionUrl, 
  userType = 'candidate',
  category = 'support',
  entityType,
  entityId,
  candidateName,
  employerName,
  amount,
  currency = 'KES',
  priority,
  phoneNumber,
  email,
  html,
}) {
  if (!userId || !title || !message) {
    throw new Error('userId, title and message are required to create a notification');
  }

  const resolved = await resolveRecipient(userId);
  const finalPhoneNumber = phoneNumber || resolved.phoneNumber;
  const finalEmail = email || resolved.email;

  const notificationId = `NOT-${Date.now()}-${Math.round(Math.random() * 10000)}`;
  
  // Create database notification
  const notification = await Notification.create({
    notificationId,
    userId,
    userType,
    title,
    message,
    notificationType: type,
    category,
    priority,
    actionUrl,
    entityType,
    entityId,
    candidateName,
    employerName,
    amount,
    currency,
  });

  const whatsappMessage = `📢 *${title}*\n\n${message}`;

  const channelDeliveries = {
    whatsapp: { success: false },
    email: { success: false },
  };

  if (finalPhoneNumber) {
    try {
      const result = await sendWhatsAppMessage(finalPhoneNumber, whatsappMessage);
      channelDeliveries.whatsapp = {
        success: result?.success === true,
        ...(result?.error ? { error: result.error } : {}),
        ...(result?.messageId ? { messageId: result.messageId } : {}),
      };
      if (result?.success) console.log('[WHATSAPP] Provider accepted notification'); else console.warn('[WHATSAPP] Notification rejected:', result?.error);
    } catch (err) {
      console.log(`⚠️ WhatsApp notification failed for ${finalPhoneNumber}: ${err.message}`);
    }
  }

  if (finalEmail) {
    try {
      const subject = `Bliss Connect: ${title}`;
      const htmlBody = html || `
        <div style="font-family: Arial, sans-serif; padding: 20px; background-color: #f5f5f5; border-radius: 8px;">
          <h2 style="color: #333; margin-bottom: 16px;">${title}</h2>
          <p style="color: #666; line-height: 1.6; margin-bottom: 20px;">${message}</p>
          ${actionUrl ? `<a href="${actionUrl}" style="display: inline-block; padding: 12px 24px; background-color: #6366f1; color: white; text-decoration: none; border-radius: 6px; margin-top: 10px;">View Details</a>` : ''}
          <p style="color: #999; font-size: 12px; margin-top: 20px; border-top: 1px solid #ddd; padding-top: 10px;">Bliss Connect - Connecting People to Global Opportunities</p>
        </div>
      `;
      
      const result = await sendEmail(finalEmail, subject, message, htmlBody);
      channelDeliveries.email = { success: result?.success !== false };
      console.log(`✅ Email notification sent to ${finalEmail}`);
    } catch (err) {
      console.log(`⚠️ Email notification failed for ${finalEmail}: ${err.message}`);
    }
  }

  notification.$locals.channelDeliveries = channelDeliveries;
  return notification;
}

async function createPushNotification({
  userId,
  userType = 'candidate',
  title,
  message,
  type,
  category = 'support',
  actionUrl,
  entityType,
  entityId,
  candidateName,
}) {
  if (!userId || !title || !message) {
    throw new Error('userId, title and message are required to create a notification');
  }

  return Notification.create({
    notificationId: crypto.randomUUID(),
    userId: String(userId),
    userType,
    title,
    message,
    notificationType: type,
    category,
    actionUrl,
    entityType,
    entityId,
    candidateName,
  });
}

function queuePushNotification(notification, context = 'notification') {
  setImmediate(() => {
    createPushNotification(notification).catch((error) => {
      console.error(`[FCM] ${context} could not be created.`, error.message);
    });
  });
}

module.exports = {
  createNotification,
  createPushNotification,
  queuePushNotification,
};
