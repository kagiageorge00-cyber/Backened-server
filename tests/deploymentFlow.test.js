jest.mock('../models/Deployment', () => ({
  create: jest.fn(),
  find: jest.fn(),
  findOneAndUpdate: jest.fn(),
  findOne: jest.fn(),
}));

jest.mock('../models/PaymentRecord', () => ({
  create: jest.fn(),
  findOneAndUpdate: jest.fn(),
}));

jest.mock('../models/Contract', () => ({
  create: jest.fn(),
}));

// Mock employer authentication to inject a test employer into requests
jest.mock('../middleware/employerAuth', () => jest.fn((req, res, next) => {
  req.employer = {
    employerId: 'EMP-1',
    status: 'active',
    verificationStatus: 'verified_employer',
    companyName: 'Demo Co'
  };
  next();
}));

// Ensure candidate model is mocked to avoid real DB calls
jest.mock('../models/candidate', () => ({
  findOne: jest.fn(),
}));

// Increase default test timeout for longer async flows
jest.setTimeout(30000);

const request = require('supertest');
const app = require('../server');
const Deployment = require('../models/Deployment');
const PaymentRecord = require('../models/PaymentRecord');
const Contract = require('../models/Contract');
const Candidate = require('../models/candidate');

describe('Deployment flow end to end', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('creates, lists, updates, and pays a deployment successfully', async () => {
    Deployment.create.mockResolvedValue({
      deploymentId: 'DEP-123',
      employerId: 'EMP-1',
      candidateId: 'CAN-1',
      paid: false,
      paymentStatus: 'pending',
    });

    Deployment.find.mockReturnValue({
      sort: jest.fn().mockResolvedValue([
        { deploymentId: 'DEP-123', employerId: 'EMP-1', candidateId: 'CAN-1' }
      ])
    });

    Deployment.findOneAndUpdate.mockResolvedValue({
      deploymentId: 'DEP-123',
      employerId: 'EMP-1',
      candidateId: 'CAN-1',
      deploymentStatus: 'active'
    });

    const depRecord = {
      deploymentId: 'DEP-123',
      employerId: 'EMP-1',
      candidateId: 'CAN-1',
      paid: false,
      paymentStatus: 'pending',
      save: jest.fn().mockResolvedValue(true)
    };
    Deployment.findOne.mockResolvedValue(depRecord);
    Candidate.findOne.mockResolvedValue({ candidateId: 'CAN-1', status: 'available', isVerified: true, fullName: 'Test Candidate', save: jest.fn().mockResolvedValue(true) });
    PaymentRecord.findOneAndUpdate.mockResolvedValue({ paymentId: 'PAY-123', deploymentId: 'DEP-123' });
    Contract.create.mockResolvedValue({ contractId: 'CTR-123', deploymentId: 'DEP-123' });

    const createRes = await request(app)
      .post('/api/deployments/create')
      .send({ employerId: 'EMP-1', candidateId: 'CAN-1' });

    expect(createRes.status).toBe(201);
    expect(createRes.body.success).toBe(true);
    expect(createRes.body.data.deploymentId).toBe('DEP-123');
    expect(Deployment.create).toHaveBeenCalledWith(expect.objectContaining({
      deploymentId: expect.any(String),
      employerId: 'EMP-1',
      candidateId: 'CAN-1',
    }));

    const listRes = await request(app)
      .get('/api/deployments/employer/EMP-1');

    expect(listRes.status).toBe(200);
    expect(listRes.body.success).toBe(true);
    expect(listRes.body.data).toHaveLength(1);

    const updateRes = await request(app)
      .patch('/api/deployments/DEP-123/status')
      .send({ deploymentStatus: 'active' });

    expect(updateRes.status).toBe(200);
    expect(updateRes.body.success).toBe(true);
    expect(updateRes.body.data.deploymentStatus).toBe('active');

    const payRes = await request(app)
      .post('/api/deployments/DEP-123/pay')
      .send({
        employerId: 'EMP-1',
        amount: 1200,
        paymentMethod: 'bank',
        referenceNumber: 'TXN-123',
        receiptUrl: 'https://example.com/receipt.pdf',
      });

    expect(payRes.status).toBe(200);
    expect(payRes.body.success).toBe(true);
    expect(payRes.body.payment).toBeDefined();
    expect(depRecord.save).toHaveBeenCalled();
    expect(PaymentRecord.findOneAndUpdate).toHaveBeenCalledWith(
      { deploymentId: 'DEP-123' },
      expect.objectContaining({
        $set: expect.objectContaining({
          employerId: 'EMP-1',
          paymentStatus: 'submitted',
          transactionReference: expect.any(String),
          expiresAt: expect.any(Date),
        }),
        $setOnInsert: { paymentId: expect.any(String) },
      }),
      { new: true, upsert: true, setDefaultsOnInsert: true },
    );
  });

  test('creates a deployment when the candidate is identified by Mongo ID', async () => {
    const mongoCandidateId = '507f1f77bcf86cd799439011';
    Candidate.findOne.mockResolvedValue({
      _id: mongoCandidateId,
      uniqueCode: 'CAND-2026-3741',
      status: 'available',
      isVerified: true,
      fullName: 'Test Candidate',
    });
    Deployment.create.mockImplementation(async (deployment) => deployment);

    const response = await request(app)
      .post('/api/deployments/create')
      .send({ candidateId: mongoCandidateId });

    expect(response.status).toBe(201);
    expect(Candidate.findOne).toHaveBeenCalledWith({
      $or: [
        { candidateId: mongoCandidateId },
        { uniqueCode: mongoCandidateId },
        { phone: mongoCandidateId },
        { email: mongoCandidateId },
        { _id: mongoCandidateId },
      ],
    });
    expect(Deployment.create).toHaveBeenCalledWith(
      expect.objectContaining({ candidateId: 'CAND-2026-3741' }),
    );
  });
});
