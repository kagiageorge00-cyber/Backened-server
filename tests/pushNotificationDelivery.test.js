jest.mock('../models/PushToken', () => ({
  find: jest.fn(),
}));

jest.mock('../models/candidate', () => ({
  find: jest.fn(),
}));

jest.mock('../services/fcmService', () => ({
  sendToTokens: jest.fn(),
}));

const PushToken = require('../models/PushToken');
const Candidate = require('../models/candidate');
const fcmService = require('../services/fcmService');
const { sendPushForNotification } = require('../services/pushNotificationDelivery');

describe('push notification delivery', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Candidate.find.mockReturnValue({
      select: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue([]),
    });
  });

  it('reports chat pushes as skipped when the recipient has no registered devices', async () => {
    const query = {
      select: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue([]),
    };
    PushToken.find.mockReturnValue(query);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const result = await sendPushForNotification({
        userId: 'staff@example.com',
        userType: 'staff',
        notificationType: 'bliss_app_message',
        title: 'Customer sent a message',
        message: 'Hello',
      });

      expect(result).toMatchObject({
        success: false,
        skipped: true,
        sent: 0,
        failed: 0,
        total: 0,
      });
      expect(warn).toHaveBeenCalledWith(
        '[FCM] Chat notification has no registered device tokens.',
        {
          userType: 'staff',
          notificationType: 'bliss_app_message',
        },
      );
      expect(fcmService.sendToTokens).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('sends chat replies to every registered recipient device', async () => {
    const tokens = [{ token: 'device-token-1' }, { token: 'device-token-2' }];
    const query = {
      select: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue(tokens),
    };
    PushToken.find.mockReturnValue(query);
    fcmService.sendToTokens.mockResolvedValue({
      sent: 2,
      failed: 0,
      total: 2,
      errors: [],
    });

    const notification = {
      userId: 'BLISS-1',
      userType: 'candidate',
      notificationId: 'chat-reply-1',
      notificationType: 'chat_reply',
      title: 'New message from Support',
      message: 'Please check your inbox.',
      actionUrl: 'https://blissapp.web.app',
      entityType: 'conversation',
      entityId: 'conversation-1',
    };
    const result = await sendPushForNotification(notification);

    expect(PushToken.find).toHaveBeenCalledWith({
      userId: { $in: ['BLISS-1'] },
    });
    expect(fcmService.sendToTokens).toHaveBeenCalledWith(tokens, {
      title: notification.title,
      message: notification.message,
      imageUrl: '',
      data: {
        notificationId: 'chat-reply-1',
        notificationType: 'chat_reply',
        actionUrl: notification.actionUrl,
        entityType: 'conversation',
        entityId: 'conversation-1',
        image: '',
      },
      link: notification.actionUrl,
    });
    expect(result).toMatchObject({
      success: true,
      sent: 2,
      failed: 0,
      total: 2,
    });
  });

  it('resolves candidate aliases so notifications reach the registered account token', async () => {
    const tokens = [{ token: 'candidate-device-token' }];
    Candidate.find.mockReturnValue({
      select: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue([{
        _id: '64b64c1261a542a790b1a101',
        uniqueCode: 'CAND-2026-001',
        candidateId: 'LEGACY-001',
        email: 'candidate@example.com',
        phone: '+254700000000',
      }]),
    });
    PushToken.find.mockReturnValue({
      select: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue(tokens),
    });
    fcmService.sendToTokens.mockResolvedValue({
      sent: 1,
      failed: 0,
      total: 1,
      errors: [],
    });

    const result = await sendPushForNotification({
      userId: '64b64c1261a542a790b1a101',
      userType: 'candidate',
      notificationType: 'interview',
      title: 'Interview invitation',
      message: 'You have been invited to an interview.',
    });

    expect(PushToken.find).toHaveBeenCalledWith({
      userId: {
        $in: expect.arrayContaining([
          '64b64c1261a542a790b1a101',
          'CAND-2026-001',
          'LEGACY-001',
          'candidate@example.com',
          '+254700000000',
        ]),
      },
    });
    expect(result.success).toBe(true);
    expect(fcmService.sendToTokens).toHaveBeenCalledWith(tokens, expect.any(Object));
  });

  it('sends shared admin notifications to all registered admin devices', async () => {
    const query = {
      select: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue([{ token: 'admin-device-token' }]),
    };
    PushToken.find.mockReturnValue(query);
    fcmService.sendToTokens.mockResolvedValue({
      sent: 1,
      failed: 0,
      total: 1,
      errors: [],
    });

    const result = await sendPushForNotification({
      userId: 'admin',
      userType: 'admin',
      title: 'Payment submitted',
      message: 'A payment needs review.',
    });

    expect(PushToken.find).toHaveBeenCalledWith({ userType: 'admin' });
    expect(result.success).toBe(true);
  });

  it('logs FCM failures without logging recipient identifiers', async () => {
    const query = {
      select: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue([{ token: 'device-token-1' }]),
    };
    PushToken.find.mockReturnValue(query);
    fcmService.sendToTokens.mockResolvedValue({
      sent: 0,
      failed: 1,
      total: 1,
      errors: ['SENDER_ID_MISMATCH'],
    });
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const result = await sendPushForNotification({
        userId: 'private-customer-id',
        userType: 'candidate',
        notificationType: 'chat_reply',
        title: 'New message from Support',
        message: 'Please check your inbox.',
      });

      expect(result.success).toBe(false);
      expect(error).toHaveBeenCalledWith(
        '[FCM] Chat notification delivery failed.',
        expect.objectContaining({
          notificationType: 'chat_reply',
          sent: 0,
          failed: 1,
          errors: ['SENDER_ID_MISMATCH'],
        }),
      );
      expect(JSON.stringify(error.mock.calls)).not.toContain('private-customer-id');
    } finally {
      error.mockRestore();
    }
  });
});
