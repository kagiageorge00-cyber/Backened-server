const jwt = require('jsonwebtoken');
const { BACKEND_URL } = require('../config');
const BlissCommunicationUser = require('../models/BlissCommunicationUser');
const PushToken = require('../models/PushToken');
const { sendEmail } = require('../email');
const fcmService = require('./fcmService');
const whatsappCampaignService = require('./whatsappCampaignService');

const AUDIENCE_TAGS = {
  all_contacted_users: [],
  active_applicants: ['active_applicant'],
  interested_employers: ['interested_employer'],
};
const CAMPAIGN_CHANNELS = new Set(['email', 'push', 'whatsapp']);
const MAX_CAMPAIGN_RECIPIENTS = 1000;
const EMAIL_BATCH_SIZE = 10;
const PUSH_BATCH_SIZE = 100;

function escapeHtml(value) {
  return String(value || '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[character]));
}

function validateHttpsUrl(value, label) {
  if (!value) return '';
  let url;
  try {
    url = new URL(value);
  } catch (_) {
    throw new Error(`${label} must be a valid HTTPS URL.`);
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error(`${label} must be a valid HTTPS URL.`);
  }
  return url.toString();
}

function getMarketingSecret() {
  if (process.env.BLISS_JWT_SECRET) return process.env.BLISS_JWT_SECRET;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('BLISS_JWT_SECRET must be configured to send campaign emails.');
  }
  return 'bliss-auth-secret';
}

function createUnsubscribeUrl(user) {
  const token = jwt.sign(
    { sub: user.blissId, purpose: 'marketing-unsubscribe' },
    getMarketingSecret(),
    { expiresIn: '180d' },
  );
  return `${BACKEND_URL}/api/auth/marketing/unsubscribe?token=${encodeURIComponent(token)}`;
}

function buildCampaignEmail({ subject, caption, imageUrl, buttonText, buttonUrl, unsubscribeUrl }) {
  const safeSubject = escapeHtml(subject);
  const safeCaption = escapeHtml(caption).replace(/\r?\n/g, '<br>');
  const image = imageUrl
    ? `<img src="${escapeHtml(imageUrl)}" alt="${safeSubject}" style="display:block;width:100%;height:auto;border-radius:16px;margin:0 0 24px" />`
    : '';
  const button = buttonUrl
    ? `<p style="text-align:center;margin:28px 0"><a href="${escapeHtml(buttonUrl)}" style="display:inline-block;background:#16835d;color:#fff;text-decoration:none;padding:14px 28px;border-radius:8px;font-weight:700">${escapeHtml(buttonText || 'Learn more')}</a></p>`
    : '';

  return {
    html: `
      <div style="max-width:640px;margin:0 auto;padding:24px;font-family:Arial,sans-serif;color:#17342d">
        <div style="border-top:5px solid #16835d;padding-top:24px">
          ${image}
          <p style="margin:0 0 12px;color:#1e5a96;font-size:12px;font-weight:700;letter-spacing:1.5px">BLISS CONNECT</p>
          <h1 style="margin:0 0 18px;font-size:28px;line-height:1.25;color:#17342d">${safeSubject}</h1>
          <div style="font-size:16px;line-height:1.7">${safeCaption}</div>
          ${button}
          <hr style="border:0;border-top:1px solid #e5eee9;margin:32px 0 18px" />
          <p style="margin:0;color:#6b7b74;font-size:12px;line-height:1.6">
            You are receiving this update because you opted in to Bliss Connect marketing communications.
            <a href="${escapeHtml(unsubscribeUrl)}" style="color:#1e5a96">Unsubscribe</a>
          </p>
        </div>
      </div>
    `,
    text: `${subject}\n\n${caption}${buttonUrl ? `\n\n${buttonText || 'Learn more'}: ${buttonUrl}` : ''}\n\nUnsubscribe: ${unsubscribeUrl}`,
  };
}

function getUserAudienceFilter(targetGroup) {
  if (targetGroup === 'active_applicants') {
    return { candidateId: { $exists: true, $nin: [null, ''] } };
  }
  if (targetGroup === 'interested_employers') {
    return { userType: 'employer' };
  }
  return {};
}

async function getMarketingUsers(
  targetGroup,
  { requireVerifiedEmail = false, requirePushConsent = false } = {},
) {
  const query = {
    blissId: { $exists: true, $ne: '' },
    marketingConsent: true,
    isActive: true,
    profileStatus: 'active',
    ...getUserAudienceFilter(targetGroup),
  };
  if (requireVerifiedEmail) {
    query.emailVerified = true;
    query.email = { $exists: true, $ne: '' };
  }
  if (requirePushConsent) {
    query.notificationsConsent = true;
  }

  return BlissCommunicationUser.find(query)
    .select('blissId fullName email')
    .limit(MAX_CAMPAIGN_RECIPIENTS + 1)
    .lean();
}

async function deliverEmailCampaign(campaign, targetGroup) {
  const recipients = await getMarketingUsers(targetGroup, { requireVerifiedEmail: true });
  if (recipients.length > MAX_CAMPAIGN_RECIPIENTS) {
    throw new Error(`Email audience exceeds the ${MAX_CAMPAIGN_RECIPIENTS}-recipient limit. Select a smaller audience.`);
  }
  if (!recipients.length) {
    return { success: false, sent: 0, failed: 0, total: 0, error: 'No verified, opted-in email recipients matched this audience.' };
  }

  let sent = 0;
  let failed = 0;
  for (let index = 0; index < recipients.length; index += EMAIL_BATCH_SIZE) {
    const batch = recipients.slice(index, index + EMAIL_BATCH_SIZE);
    const outcomes = await Promise.allSettled(batch.map(async (user) => {
      const email = buildCampaignEmail({
        ...campaign,
        unsubscribeUrl: createUnsubscribeUrl(user),
      });
      const result = await sendEmail({
        to: user.email,
        subject: campaign.subject,
        ...email,
      });
      if (result === false) {
        throw new Error('Email provider did not accept the message.');
      }
    }));
    sent += outcomes.filter((outcome) => outcome.status === 'fulfilled').length;
    failed += outcomes.filter((outcome) => outcome.status === 'rejected').length;
  }

  return { success: failed === 0, sent, failed, total: recipients.length };
}

async function deliverPushCampaign(campaign, targetGroup) {
  const users = await getMarketingUsers(targetGroup, { requirePushConsent: true });
  const userIds = users.map((user) => user.blissId).filter(Boolean);
  if (!userIds.length) {
    return { success: false, sent: 0, failed: 0, total: 0, error: 'No opted-in push recipients matched this audience.' };
  }

  const tokens = await PushToken.find({
    userId: { $in: userIds },
    marketingOptIn: true,
  }).select('token platform').limit(MAX_CAMPAIGN_RECIPIENTS + 1).lean();
  if (tokens.length > MAX_CAMPAIGN_RECIPIENTS) {
    throw new Error(`Push audience exceeds the ${MAX_CAMPAIGN_RECIPIENTS}-device limit. Select a smaller audience.`);
  }
  if (!tokens.length) {
    return { success: false, sent: 0, failed: 0, total: 0, error: 'No marketing-enabled push devices matched this audience.' };
  }

  let sent = 0;
  let failed = 0;
  for (let index = 0; index < tokens.length; index += PUSH_BATCH_SIZE) {
    const result = await fcmService.sendToTokens(tokens.slice(index, index + PUSH_BATCH_SIZE), {
      title: campaign.subject,
      message: campaign.caption,
      imageUrl: campaign.imageUrl,
      data: {
        notificationType: 'marketing_campaign',
        actionUrl: campaign.buttonUrl,
        entityType: 'campaign',
      },
      link: campaign.buttonUrl,
    });
    sent += result.sent || 0;
    failed += result.failed || 0;
  }

  return { success: failed === 0 && sent > 0, sent, failed, total: tokens.length };
}

async function deliverWhatsAppCampaign(campaign, targetGroup, createdBy) {
  const whatsAppCampaign = await whatsappCampaignService.createCampaign({
    name: campaign.subject,
    message: campaign.caption,
    templateName: campaign.templateName,
    templateParameters: campaign.templateParameters,
    imageUrl: campaign.imageUrl,
    buttonUrlParameter: campaign.buttonUrlParameter,
    audienceTags: AUDIENCE_TAGS[targetGroup],
    createdBy,
  });

  try {
    const queue = await whatsappCampaignService.queueCampaign(whatsAppCampaign._id.toString());
    const launch = await whatsappCampaignService.launchCampaign(whatsAppCampaign._id.toString());
    return {
      success: true,
      status: launch.status,
      campaignId: whatsAppCampaign._id,
      queued: queue.contactsQueued,
    };
  } catch (error) {
    await whatsappCampaignService.deleteCampaign(whatsAppCampaign._id.toString());
    throw error;
  }
}

async function sendCampaign(input) {
  const subject = String(input.subject || '').trim();
  const caption = String(input.caption || input.message || '').trim();
  const targetGroup = input.targetGroup || 'all_contacted_users';
  const channels = [...new Set(input.channels || [])];
  if (!subject || !caption) {
    throw new Error('Campaign subject and caption are required.');
  }
  if (subject.length > 120 || caption.length > 2000) {
    throw new Error('Subject must be at most 120 characters and caption at most 2,000 characters.');
  }
  if (!Object.prototype.hasOwnProperty.call(AUDIENCE_TAGS, targetGroup)) {
    throw new Error('Unsupported campaign audience.');
  }
  if (!channels.length || channels.some((channel) => !CAMPAIGN_CHANNELS.has(channel))) {
    throw new Error('Select at least one supported campaign channel.');
  }
  if (
    input.templateParameters !== undefined &&
    (!Array.isArray(input.templateParameters) ||
      input.templateParameters.some((value) => typeof value !== 'string'))
  ) {
    throw new Error('templateParameters must be an array of strings.');
  }
  if (channels.includes('whatsapp') && !String(input.templateName || '').trim()) {
    throw new Error('WhatsApp campaigns require an approved Meta message template.');
  }

  const imageUrl = validateHttpsUrl(String(input.imageUrl || '').trim(), 'Campaign image');
  const buttonUrl = validateHttpsUrl(String(input.buttonUrl || '').trim(), 'Button URL');
  const buttonText = String(input.buttonText || '').trim();
  if (Boolean(buttonUrl) !== Boolean(buttonText)) {
    throw new Error('Provide both a button label and button URL, or leave both blank.');
  }
  if (buttonText.length > 25) {
    throw new Error('Button label must be 25 characters or fewer.');
  }

  const campaign = {
    subject,
    caption,
    imageUrl,
    buttonText,
    buttonUrl,
    templateName: String(input.templateName || '').trim(),
    templateParameters: Array.isArray(input.templateParameters)
      ? input.templateParameters.map((value) => String(value).trim()).filter(Boolean)
      : [],
    buttonUrlParameter: String(input.buttonUrlParameter || '').trim(),
  };
  const results = {};
  const deliveries = {
    email: deliverEmailCampaign,
    push: deliverPushCampaign,
    whatsapp: deliverWhatsAppCampaign,
  };

  for (const channel of channels) {
    try {
      results[channel] = await deliveries[channel](
        campaign,
        targetGroup,
        input.createdBy || 'staff',
      );
    } catch (error) {
      results[channel] = { success: false, error: error.message };
    }
  }

  return {
    channels: results,
    success: Object.values(results).some((result) => result.success),
  };
}

module.exports = {
  buildCampaignEmail,
  sendCampaign,
  validateHttpsUrl,
};
