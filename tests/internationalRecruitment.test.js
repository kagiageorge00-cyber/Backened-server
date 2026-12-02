let mockEmployer = {
  employerId: 'EMP-1',
  status: 'active',
  verificationStatus: 'verified_employer',
  companyName: 'Demo Co',
  country: 'USA',
};

jest.mock('../middleware/employerAuth', () => jest.fn((req, res, next) => {
  req.employer = { ...mockEmployer };
  next();
}));

jest.mock('../models/Deployment', () => ({
  create: jest.fn(),
}));

jest.mock('../models/Notification', () => ({
  create: jest.fn(),
}));

jest.mock('../services/automaticDeploymentService', () => ({
  progressDeploymentAutomatically: jest.fn(),
}));

jest.setTimeout(30000);

const request = require('supertest');
const app = require('../server');
const Deployment = require('../models/Deployment');
const Notification = require('../models/Notification');
const AutomaticDeploymentService = require('../services/automaticDeploymentService');

describe('International recruitment payment flow', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockEmployer = {
      employerId: 'EMP-1',
      status: 'active',
      verificationStatus: 'verified_employer',
      companyName: 'Demo Co',
      country: 'USA',
    };
    Deployment.create.mockResolvedValue({ deploymentId: 'INTDEP-1' });
    Notification.create.mockResolvedValue({});
    AutomaticDeploymentService.progressDeploymentAutomatically.mockResolvedValue({ success: true });
  });

  test('records an international payment and creates its notification', async () => {
    const response = await request(app)
      .post('/api/international-recruitment/deployment/payment')
      .send({
        deploymentType: 'international',
        candidateId: 'CAN-1',
        candidateName: 'Jane Housemaid',
        jobPosition: 'Housemaid',
        jobLocation: 'Singapore',
        salary: 2000,
        paymentMethod: 'bank',
      });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      success: true,
      data: {
        deploymentType: 'international',
        deploymentFee: 1500,
        currency: 'USD',
        paymentStatus: 'paid',
      },
    });
    expect(Deployment.create).toHaveBeenCalledWith(expect.objectContaining({
      deploymentType: 'international',
      deploymentFee: 1500,
      paymentStatus: 'paid',
      paymentMethod: 'bank',
      candidateId: 'CAN-1',
    }));
    expect(Notification.create).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'EMP-1',
      userType: 'employer',
      entityType: 'deployment',
    }));
    expect(AutomaticDeploymentService.progressDeploymentAutomatically).toHaveBeenCalled();
  });

  test('rejects payment requests missing required candidate details', async () => {
    const response = await request(app)
      .post('/api/international-recruitment/deployment/payment')
      .send({ deploymentType: 'international', paymentMethod: 'bank' });

    expect(response.status).toBe(400);
    expect(response.body.error).toContain('candidateId, candidateName, jobPosition');
    expect(Deployment.create).not.toHaveBeenCalled();
    expect(Notification.create).not.toHaveBeenCalled();
  });
});
