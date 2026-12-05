jest.mock('../services/officeVisitBookingService', () => ({
  OfficeVisitBooking: {
    find: jest.fn(),
    updateOne: jest.fn(),
  },
}));

jest.mock('../email', () => ({
  sendEmail: jest.fn(),
}));

const { OfficeVisitBooking } = require('../services/officeVisitBookingService');
const { sendEmail } = require('../email');
const {
  buildReminderEmail,
  getNairobiDate,
  getNextReminderAt,
  sendDailyOfficeVisitReminders,
} = require('../services/officeVisitReminderService');

describe('office visit reminders', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('uses the Nairobi date and schedules the next reminder at 8 AM EAT', () => {
    const now = new Date('2026-12-04T22:30:00.000Z');

    expect(getNairobiDate(now)).toBe('2026-12-05');
    expect(getNextReminderAt(now).toISOString()).toBe('2026-12-05T05:00:00.000Z');
    expect(
      getNextReminderAt(new Date('2026-12-05T05:30:00.000Z')).toISOString(),
    ).toBe('2026-12-06T05:00:00.000Z');
  });

  it('sends branded appointment details and records the sent date only after success', async () => {
    const booking = {
      _id: 'booking-1',
      fullName: 'Jane <Doe>',
      email: 'jane@example.com',
      department: 'Finance',
      preferredDate: '2026-12-09',
      preferredTime: '10:30 AM',
      purpose: 'Discuss application',
    };
    OfficeVisitBooking.find.mockReturnValue({
      lean: jest.fn().mockResolvedValue([booking]),
    });
    sendEmail.mockResolvedValue({ id: 'email-1' });
    OfficeVisitBooking.updateOne.mockResolvedValue({ modifiedCount: 1 });

    const result = await sendDailyOfficeVisitReminders(
      new Date('2026-12-05T05:00:00.000Z'),
    );

    expect(OfficeVisitBooking.find).toHaveBeenCalledWith({
      preferredDate: { $gt: '2026-12-05' },
      status: { $nin: ['cancelled', 'rejected'] },
      email: { $exists: true, $ne: '' },
      lastReminderDate: { $ne: '2026-12-05' },
    });
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'jane@example.com',
        subject: 'Your Bliss Connect office appointment reminder',
        html: expect.stringContaining('Jane &lt;Doe&gt;'),
      }),
    );
    expect(OfficeVisitBooking.updateOne).toHaveBeenCalledWith(
      { _id: 'booking-1', lastReminderDate: { $ne: '2026-12-05' } },
      { $set: { lastReminderDate: '2026-12-05' } },
    );
    expect(result).toEqual({ sent: 1, failed: 0 });
  });

  it('does not record a reminder date when email delivery fails', async () => {
    OfficeVisitBooking.find.mockReturnValue({
      lean: jest.fn().mockResolvedValue([{
        _id: 'booking-2',
        fullName: 'Alex',
        email: 'alex@example.com',
        preferredDate: '2026-12-09',
        preferredTime: '9:00 AM',
      }]),
    });
    sendEmail.mockResolvedValue(false);
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const result = await sendDailyOfficeVisitReminders(
        new Date('2026-12-05T05:00:00.000Z'),
      );

      expect(result).toEqual({ sent: 0, failed: 1 });
      expect(OfficeVisitBooking.updateOne).not.toHaveBeenCalled();
      expect(error).toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });

  it('escapes user-provided appointment values in branded email HTML', () => {
    const email = buildReminderEmail({
      email: 'jane@example.com',
      fullName: '<script>alert(1)</script>',
      preferredDate: '2026-12-09',
      preferredTime: '10:30 AM',
      purpose: '<img src=x>',
    });

    expect(email.html).not.toContain('<script>');
    expect(email.html).toContain('&lt;script&gt;');
    expect(email.html).toContain('&lt;img src=x&gt;');
  });
});
