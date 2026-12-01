jest.mock('../models/Payment', () => ({
  findOne: jest.fn().mockResolvedValue(null),
  create: jest.fn().mockResolvedValue({
    _id: 'PAY_123',
    id: 'PAY_123',
    transactionId: 'RK7WXYZ9AB',
  }),
}));

jest.mock('../models/candidate', () => ({
  findOne: jest.fn().mockResolvedValue(null),
  create: jest.fn().mockResolvedValue({
    _id: 'CAND_123',
    fullName: null,
    name: null,
    phone: '+254700000000',
    email: 'test@applicant.com',
    save: jest.fn().mockResolvedValue(true),
  }),
}));

jest.mock('../email', () => ({
  sendEmail: jest.fn(async () => true),
}));

jest.mock('../services/notificationservice', () => ({
  notifyPaymentSuccess: jest.fn(async () => true),
}));

jest.mock('../utils/notificationHelper', () => ({
  queuePushNotification: jest.fn(),
}));

const express = require('express');
const request = require('supertest');

const submitPayments = require('../routes/submitpayments');
const Candidate = require('../models/candidate');
const { notifyPaymentSuccess } = require('../services/notificationservice');
const { queuePushNotification } = require('../utils/notificationHelper');

describe('Apply-flow payment submission route', () => {
  test('POST /api/submitPayment accepts the payment payload used by the apply flow', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api', submitPayments);

    const res = await request(app)
      .post('/api/submitPayment')
      .send({
        name: 'Test Applicant',
        phone: '+254700000000',
        email: 'test@applicant.com',
        transactionCode: 'RK7WXYZ9AB',
        paymentMethod: 'mpesa',
        amount: 1300,
        currency: 'KES',
        bankAccountName: 'Bliss Connect',
        bankName: 'Equity Bank',
        bankAccountNumber: '0640179700069',
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.paymentId).toBeDefined();
    expect(res.body.message).toContain('Payment submitted successfully');

    await new Promise((resolve) => setImmediate(resolve));

    expect(notifyPaymentSuccess).toHaveBeenCalledWith({
      email: 'test@applicant.com',
      name: 'Test Applicant',
    });
    expect(queuePushNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userType: 'candidate',
        type: 'payment_submitted',
        category: 'payment',
        entityType: 'payment',
      }),
      'Candidate payment push notification',
    );
    expect(queuePushNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'admin',
        userType: 'admin',
        type: 'payment_submitted',
      }),
      'Admin payment push notification',
    );
  });

  test('does not use phone as fullName when name is missing', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api', submitPayments);

    const res = await request(app)
      .post('/api/submitPayment')
      .send({
        phone: '+254700000000',
        email: 'test@applicant.com',
        transactionCode: 'RK7WXYZ9AB',
        paymentMethod: 'mpesa',
        amount: 1300,
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);

    await new Promise((resolve) => setImmediate(resolve));

    expect(Candidate.create).toHaveBeenCalledWith(expect.objectContaining({
      fullName: null,
      name: null,
      phone: '+254700000000',
      email: 'test@applicant.com',
    }));
  });

  test('stores submitted payments as pending and preserves the payer phone number', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api', submitPayments);

    await request(app)
      .post('/api/submitPayment')
      .send({
        name: 'Test Applicant',
        phone: '+254700000000',
        email: 'test@applicant.com',
        transactionCode: 'RK7WXYZ9AB',
        paymentMethod: 'mpesa',
        amount: 1300,
      });

    expect(require('../models/Payment').create).toHaveBeenCalledWith(expect.objectContaining({
      status: 'pending',
      phone: '+254700000000',
      amount: 1300,
      transactionId: 'RK7WXYZ9AB',
    }));
  });
});
