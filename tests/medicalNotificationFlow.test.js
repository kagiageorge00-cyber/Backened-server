jest.mock('../models/MedicalBooking', () => {
  const MedicalBooking = jest.fn().mockImplementation(function (data) {
    Object.assign(this, data);
    this._id = 'booking-123';
    this.save = jest.fn().mockResolvedValue(this);
  });
  MedicalBooking.findOne = jest.fn().mockResolvedValue(null);
  MedicalBooking.findById = jest.fn();
  return MedicalBooking;
});

jest.mock('../models/candidate', () => ({}));

jest.mock('../utils/notificationHelper', () => ({
  queuePushNotification: jest.fn(),
}));

jest.mock('../email', () => ({
  sendEmail: jest.fn().mockResolvedValue({ success: true }),
}));

jest.mock('../services/whatsappService', () => ({
  sendWhatsAppNotification: jest.fn().mockResolvedValue({ success: true }),
}));

const MedicalBooking = require('../models/MedicalBooking');
const { queuePushNotification } = require('../utils/notificationHelper');
const { submitMedicalBooking, approveMedicalBooking, rejectMedicalBooking } =
  require('../controllers/medicalController');

function createResponse() {
  return {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
  };
}

describe('medical booking push notifications', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('queues candidate and admin notifications after booking submission', async () => {
    const response = createResponse();

    await submitMedicalBooking({
      body: {
        candidateId: 'CAND-123',
        fullName: 'Test Candidate',
        phoneNumber: '+254700000000',
        mpesaReference: 'MPESA-123',
        location: 'nairobi',
        medicalType: 'before_travel',
      },
    }, response);

    expect(response.status).toHaveBeenCalledWith(201);
    expect(queuePushNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'CAND-123',
        userType: 'candidate',
        type: 'medical_booking',
        entityId: 'booking-123',
      }),
      'Candidate medical booking push notification',
    );
    expect(queuePushNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'admin',
        userType: 'admin',
        type: 'medical_booking_submitted',
        entityId: 'booking-123',
      }),
      'Admin medical booking push notification',
    );
  });

  it('queues candidate notifications when a booking is approved or rejected', async () => {
    const booking = {
      _id: 'booking-123',
      candidateId: 'CAND-123',
      fullName: 'Test Candidate',
      phoneNumber: '+254700000000',
      location: 'nairobi',
      medicalType: 'before_travel',
      save: jest.fn().mockResolvedValue(true),
    };
    MedicalBooking.findById.mockResolvedValue(booking);
    const approvedResponse = createResponse();
    const rejectedResponse = createResponse();

    await approveMedicalBooking({
      params: { bookingId: 'booking-123' },
      body: {},
    }, approvedResponse);
    await rejectMedicalBooking({
      params: { bookingId: 'booking-123' },
      body: { reason: 'Please verify your reference.' },
    }, rejectedResponse);

    expect(queuePushNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'CAND-123',
        type: 'medical_booking_approved',
        entityId: 'booking-123',
      }),
      'Candidate medical approval push notification',
    );
    expect(queuePushNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'CAND-123',
        message: 'Please verify your reference.',
        type: 'medical_booking_rejected',
        entityId: 'booking-123',
      }),
      'Candidate medical rejection push notification',
    );
    expect(approvedResponse.json).toHaveBeenCalledWith(
      expect.objectContaining({ success: true }),
    );
    expect(rejectedResponse.json).toHaveBeenCalledWith(
      expect.objectContaining({ success: true }),
    );
  });
});
