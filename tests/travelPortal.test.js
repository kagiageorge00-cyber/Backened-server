const express = require('express');
const request = require('supertest');

jest.mock('../models/TravelUser', () => ({
  findOne: jest.fn(),
  create: jest.fn(),
}));

jest.mock('../models/TravelFlightBooking', () => ({
  create: jest.fn(),
  findById: jest.fn(),
}));

jest.mock('../models/TravelHolidayBooking', () => ({
  create: jest.fn(),
  findById: jest.fn(),
}));

jest.mock('../services/intasendService', () => ({
  createCheckoutSession: jest.fn(),
}));

const TravelFlightBooking = require('../models/TravelFlightBooking');
const TravelHolidayBooking = require('../models/TravelHolidayBooking');
const { createCheckoutSession } = require('../services/intasendService');
const travelRoutes = require('../routes/travelRoutes');

const app = express();
app.use(express.json());
app.use('/api', travelRoutes);

describe('Travel portal routes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('register rejects incomplete payloads', async () => {
    const res = await request(app)
      .post('/api/travel/register')
      .send({ name: 'Test User' });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  test('booking requests stay unconfirmed regardless of client-supplied status', async () => {
    TravelFlightBooking.create.mockImplementation(async (booking) => booking);
    TravelHolidayBooking.create.mockImplementation(async (booking) => booking);

    const flight = await request(app)
      .post('/api/flights/book')
      .send({
        userId: 'demo-user',
        bookingReference: 'FLT-1',
        airline: 'Example Air',
        amount: 1000,
        status: 'confirmed',
        paymentStatus: 'paid',
      });
    expect(flight.status).toBe(201);
    expect(flight.body.booking.status).toBe('pending_confirmation');
    expect(flight.body.booking.paymentStatus).toBe('pending');

    const holiday = await request(app)
      .post('/api/holidays/book')
      .send({
        userId: 'demo-user',
        packageName: 'Example holiday',
        destination: 'Nairobi',
        travelDate: '2027-01-15',
        amount: 1000,
        status: 'confirmed',
        depositPaid: true,
        paymentStatus: 'paid',
      });
    expect(holiday.status).toBe(201);
    expect(holiday.body.booking.status).toBe('pending_confirmation');
    expect(holiday.body.booking.paymentStatus).toBe('pending');
    expect(holiday.body.booking.depositPaid).toBe(false);
  });

  test('checkout charges the stored booking quote once and rejects changed amounts', async () => {
    const booking = {
      amount: 1300,
      currency: 'KES',
      paymentStatus: 'pending',
      save: jest.fn().mockResolvedValue(undefined),
    };
    TravelFlightBooking.findById.mockResolvedValue(booking);
    createCheckoutSession.mockResolvedValue({ checkoutUrl: 'https://pay.test' });

    const mismatched = await request(app)
      .post('/api/payments/intasend')
      .send({
        bookingId: 'flight-1',
        amount: 1690,
        currency: 'KES',
        bookingConditionsReviewed: true,
      });
    expect(mismatched.status).toBe(409);
    expect(createCheckoutSession).not.toHaveBeenCalled();

    const valid = await request(app)
      .post('/api/payments/intasend')
      .send({
        bookingId: 'flight-1',
        amount: 1300,
        currency: 'KES',
        bookingConditionsReviewed: true,
      });
    expect(valid.status).toBe(200);
    expect(booking.bookingConditionsReviewed).toBe(true);
    expect(booking.bookingConditionsReviewedAt).toBeInstanceOf(Date);
    expect(booking.save).toHaveBeenCalled();
    expect(createCheckoutSession).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 1300, currency: 'KES' }),
    );
  });

  test('checkout rejects a changed currency', async () => {
    TravelFlightBooking.findById.mockResolvedValue({
      amount: 1300,
      currency: 'KES',
      paymentStatus: 'pending',
      save: jest.fn(),
    });

    const response = await request(app)
      .post('/api/payments/intasend')
      .send({
        bookingId: 'flight-1',
        amount: 1300,
        currency: 'USD',
        bookingConditionsReviewed: true,
      });

    expect(response.status).toBe(409);
    expect(createCheckoutSession).not.toHaveBeenCalled();
  });

  test('checkout requires acknowledgement of the written booking conditions', async () => {
    const response = await request(app)
      .post('/api/payments/intasend')
      .send({ bookingId: 'flight-1', amount: 1300, currency: 'KES' });

    expect(response.status).toBe(400);
    expect(createCheckoutSession).not.toHaveBeenCalled();
  });
});
