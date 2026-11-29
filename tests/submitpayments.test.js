jest.mock('../models/Payment', () => ({
  findOne: jest.fn(),
  create: jest.fn(),
}));

jest.mock('../models/User', () => ({
  findOne: jest.fn(),
}));

jest.mock('../models/candidate', () => ({
  findOne: jest.fn(),
  create: jest.fn(),
}));

jest.mock('../email', () => ({
  sendEmail: jest.fn(async () => true),
}));

jest.mock('../services/notificationservice', () => ({
  notifyPaymentSuccess: jest.fn(async () => true),
}));

const express = require('express');
const request = require('supertest');
const Candidate = require('../models/candidate');
const Payment = require('../models/Payment');
const submitPaymentRoutes = require('../routes/submitpayments');

describe('Application payment candidate linking', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('uses the submitted application ID and preserves it after payment', async () => {
    const candidate = {
      _id: '507f1f77bcf86cd799439011',
      candidateId: 'CND-2026-1234',
      fullName: 'Test Candidate',
      phone: '254700000001',
      skills: ['Caregiving'],
      languages: ['English'],
      status: 'in_process',
      paymentStatus: 'Pending',
      save: jest.fn(async () => {}),
    };
    const payment = {
      _id: 'payment-1',
      save: jest.fn(async () => {}),
    };
    Candidate.findOne.mockResolvedValue(candidate);
    Payment.findOne.mockResolvedValue(null);
    Payment.create.mockResolvedValue(payment);

    const app = express();
    app.use(express.json());
    app.use('/api', submitPaymentRoutes);

    const response = await request(app)
      .post('/api/submitPayment')
      .send({
        candidateId: candidate.candidateId,
        amount: 1300,
        paymentMethod: 'mpesa',
        name: candidate.fullName,
        phone: candidate.phone,
        email: 'candidate@example.com',
        transactionCode: 'TXN-1234',
      });

    expect(response.status).toBe(200);
    expect(Candidate.findOne).toHaveBeenCalledWith({
      $or: [
        { candidateId: candidate.candidateId },
        { uniqueCode: candidate.candidateId },
      ],
    });
    expect(candidate.candidateId).toBe('CND-2026-1234');
    expect(payment.candidateId).toBe('CND-2026-1234');
  });
});
