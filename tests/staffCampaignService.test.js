const originalJwtSecret = process.env.BLISS_JWT_SECRET;
process.env.BLISS_JWT_SECRET = 'campaign-email-test-secret';

jest.mock('../models/BlissCommunicationUser', () => ({ find: jest.fn() }));
jest.mock('../models/PushToken', () => ({ find: jest.fn() }));
jest.mock('../email', () => ({ sendEmail: jest.fn() }));
jest.mock('../services/fcmService', () => ({ sendToTokens: jest.fn() }));
jest.mock('../services/whatsappCampaignService', () => ({
  createCampaign: jest.fn(),
  queueCampaign: jest.fn(),
  launchCampaign: jest.fn(),
  deleteCampaign: jest.fn(),
}));

const jwt = require('jsonwebtoken');
const BlissCommunicationUser = require('../models/BlissCommunicationUser');
const PushToken = require('../models/PushToken');
const { sendEmail } = require('../email');
const fcmService = require('../services/fcmService');
const whatsappCampaignService = require('../services/whatsappCampaignService');
const { sendCampaign } = require('../services/staffCampaignService');

function makeQuery(value) {
  const query = {
    select: jest.fn(),
    limit: jest.fn(),
    lean: jest.fn().mockResolvedValue(value),
  };
  query.select.mockReturnValue(query);
  query.limit.mockReturnValue(query);
  return query;
}

describe('staff campaign delivery', () => {
  afterAll(() => {
    if (originalJwtSecret === undefined) {
      delete process.env.BLISS_JWT_SECRET;
    } else {
      process.env.BLISS_JWT_SECRET = originalJwtSecret;
    }
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('sends branded email only to verified, consented accounts with a signed unsubscribe link', async () => {
    const user = {
      blissId: 'BLISS-2026-001234',
      fullName: 'Customer',
      email: 'customer@example.test',
    };
    BlissCommunicationUser.find.mockReturnValue(makeQuery([user]));
    sendEmail.mockResolvedValue({ id: 'email-1' });

    const result = await sendCampaign({
      subject: 'A <great> update',
      caption: 'Hello & welcome',
      targetGroup: 'all_contacted_users',
      channels: ['email'],
      imageUrl: 'https://cdn.example.test/campaign.jpg',
      buttonText: 'Explore',
      buttonUrl: 'https://blissconnect.co.ke/jobs',
    });

    expect(BlissCommunicationUser.find).toHaveBeenCalledWith({
      blissId: { $exists: true, $ne: '' },
      marketingConsent: true,
      isActive: true,
      profileStatus: 'active',
      emailVerified: true,
      email: { $exists: true, $ne: '' },
    });
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const email = sendEmail.mock.calls[0][0];
    expect(email.subject).toBe('A <great> update');
    expect(email.html).toContain('A &lt;great&gt; update');
    expect(email.html).toContain('Hello &amp; welcome');
    expect(email.html).toContain('https://cdn.example.test/campaign.jpg');
    const token = email.html.match(/marketing\/unsubscribe\?token=([^"&]+)/)[1];
    expect(jwt.verify(decodeURIComponent(token), 'campaign-email-test-secret')).toMatchObject({
      sub: user.blissId,
      purpose: 'marketing-unsubscribe',
    });
    expect(result).toMatchObject({
      success: true,
      channels: { email: { success: true, sent: 1, failed: 0, total: 1 } },
    });
  });

  it('sends push only to devices with explicit marketing opt-in', async () => {
    BlissCommunicationUser.find.mockReturnValue(makeQuery([
      { blissId: 'BLISS-2026-000001' },
    ]));
    PushToken.find.mockReturnValue(makeQuery([
      { token: 'fcm-token', platform: 'android' },
    ]));
    fcmService.sendToTokens.mockResolvedValue({
      sent: 1,
      failed: 0,
      total: 1,
      errors: [],
    });

    const result = await sendCampaign({
      subject: 'A Bliss update',
      caption: 'Your next opportunity is waiting.',
      channels: ['push'],
    });

    expect(BlissCommunicationUser.find).toHaveBeenCalledWith({
      blissId: { $exists: true, $ne: '' },
      marketingConsent: true,
      isActive: true,
      profileStatus: 'active',
      notificationsConsent: true,
    });
    expect(PushToken.find).toHaveBeenCalledWith({
      userId: { $in: ['BLISS-2026-000001'] },
      marketingOptIn: true,
    });
    expect(fcmService.sendToTokens).toHaveBeenCalledWith(
      [{ token: 'fcm-token', platform: 'android' }],
      expect.objectContaining({
        title: 'A Bliss update',
        message: 'Your next opportunity is waiting.',
        data: expect.objectContaining({ notificationType: 'marketing_campaign' }),
      }),
    );
    expect(result.channels.push).toMatchObject({ success: true, sent: 1 });
  });

  it('creates and launches an approved WhatsApp campaign with its image and URL parameter', async () => {
    whatsappCampaignService.createCampaign.mockResolvedValue({
      _id: { toString: () => 'campaign-1' },
    });
    whatsappCampaignService.queueCampaign.mockResolvedValue({
      contactsQueued: 3,
    });
    whatsappCampaignService.launchCampaign.mockResolvedValue({
      status: 'running',
    });

    const result = await sendCampaign({
      subject: 'Bliss update',
      caption: 'Find your next opportunity.',
      channels: ['whatsapp'],
      templateName: 'bliss_campaign_update',
      templateParameters: ['Find your next opportunity.'],
      imageUrl: 'https://cdn.example.test/campaign.jpg',
      buttonUrlParameter: 'jobs',
      targetGroup: 'active_applicants',
      createdBy: 'staff@example.test',
    });

    expect(whatsappCampaignService.createCampaign).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Bliss update',
        templateName: 'bliss_campaign_update',
        imageUrl: 'https://cdn.example.test/campaign.jpg',
        buttonUrlParameter: 'jobs',
        audienceTags: ['active_applicant'],
        createdBy: 'staff@example.test',
      }),
    );
    expect(whatsappCampaignService.queueCampaign).toHaveBeenCalledWith('campaign-1');
    expect(whatsappCampaignService.launchCampaign).toHaveBeenCalledWith('campaign-1');
    expect(result.channels.whatsapp).toMatchObject({
      success: true,
      queued: 3,
      status: 'running',
    });
  });

  it('rejects non-HTTPS campaign links before sending anything', async () => {
    await expect(sendCampaign({
      subject: 'Campaign',
      caption: 'Caption',
      channels: ['email'],
      buttonText: 'Open',
      buttonUrl: 'javascript:alert(1)',
    })).rejects.toThrow('Button URL must be a valid HTTPS URL.');
    expect(sendEmail).not.toHaveBeenCalled();
    expect(fcmService.sendToTokens).not.toHaveBeenCalled();
  });
});
