const { OfficeVisitBooking } = require('./officeVisitBookingService');
const { sendEmail } = require('../email');

const NAIROBI_TIME_ZONE = 'Africa/Nairobi';
const REMINDER_HOUR_UTC = 5;

function getNairobiDate(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: NAIROBI_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function getNextReminderAt(now = new Date()) {
  const today = getNairobiDate(now);
  const [year, month, day] = today.split('-').map(Number);
  let next = new Date(Date.UTC(year, month - 1, day, REMINDER_HOUR_UTC));
  if (next <= now) {
    next = new Date(next.getTime() + 24 * 60 * 60 * 1000);
  }
  return next;
}

function escapeHtml(value) {
  return String(value || '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[character]));
}

function buildReminderEmail(booking) {
  const name = escapeHtml(booking.fullName || 'there');
  const date = escapeHtml(booking.preferredDate);
  const time = escapeHtml(booking.preferredTime);
  const department = escapeHtml(booking.department || 'General');
  const purpose = escapeHtml(booking.purpose || 'Office appointment');

  return {
    to: booking.email,
    subject: 'Your Bliss Connect office appointment reminder',
    text: `Hello ${booking.fullName || 'there'}, this is a reminder of your Bliss Connect office appointment on ${booking.preferredDate} at ${booking.preferredTime}. Department: ${booking.department || 'General'}. Purpose: ${booking.purpose || 'Office appointment'}.`,
    html: `
      <div style="font-family:Arial,sans-serif;color:#17342d;max-width:600px;margin:0 auto;padding:24px">
        <h1 style="color:#157a56;font-size:24px">Your office appointment is coming up</h1>
        <p>Hello ${name},</p>
        <p>This is your daily reminder about your upcoming appointment with Bliss Connect.</p>
        <div style="background:#f1f8f4;border-radius:12px;padding:18px;margin:20px 0">
          <p><strong>Date:</strong> ${date}</p>
          <p><strong>Time:</strong> ${time}</p>
          <p><strong>Department:</strong> ${department}</p>
          <p><strong>Purpose:</strong> ${purpose}</p>
        </div>
        <p>We look forward to seeing you.</p>
        <p style="color:#66756f;font-size:13px">Bliss Connect</p>
      </div>
    `,
  };
}

async function sendDailyOfficeVisitReminders(now = new Date()) {
  const today = getNairobiDate(now);
  const bookings = await OfficeVisitBooking.find({
    preferredDate: { $gt: today },
    status: { $nin: ['cancelled', 'rejected'] },
    email: { $exists: true, $ne: '' },
    lastReminderDate: { $ne: today },
  }).lean();

  const result = { sent: 0, failed: 0 };
  for (const booking of bookings) {
    try {
      const emailResult = await sendEmail(buildReminderEmail(booking));
      if (!emailResult) {
        throw new Error('Email provider did not accept the reminder.');
      }

      await OfficeVisitBooking.updateOne(
        { _id: booking._id, lastReminderDate: { $ne: today } },
        { $set: { lastReminderDate: today } },
      );
      result.sent += 1;
    } catch (error) {
      result.failed += 1;
      console.error('[Office appointment] Reminder email failed.', {
        bookingId: String(booking._id),
        message: error.message,
      });
    }
  }

  return result;
}

let reminderTimer;

function startOfficeVisitReminderScheduler() {
  if (reminderTimer) return;

  const scheduleNext = () => {
    const now = new Date();
    const delay = Math.max(0, getNextReminderAt(now).getTime() - now.getTime());
    reminderTimer = setTimeout(async () => {
      try {
        const result = await sendDailyOfficeVisitReminders();
        console.info('[Office appointment] Daily reminders completed.', result);
      } catch (error) {
        console.error('[Office appointment] Daily reminder run failed.', error.message);
      } finally {
        reminderTimer = undefined;
        scheduleNext();
      }
    }, delay);
    reminderTimer.unref?.();
  };

  scheduleNext();
}

function stopOfficeVisitReminderScheduler() {
  if (!reminderTimer) return;
  clearTimeout(reminderTimer);
  reminderTimer = undefined;
}

module.exports = {
  buildReminderEmail,
  getNairobiDate,
  getNextReminderAt,
  sendDailyOfficeVisitReminders,
  startOfficeVisitReminderScheduler,
  stopOfficeVisitReminderScheduler,
};
