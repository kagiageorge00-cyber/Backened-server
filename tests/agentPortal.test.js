const express = require('express');
const request = require('supertest');

jest.mock('../models/Agent', () => {
  const mockModel = Object.assign(jest.fn(), {
    findOne: jest.fn(),
    findById: jest.fn(),
    find: jest.fn(),
    create: jest.fn(),
  });
  return mockModel;
});

jest.mock('../models/AgentReferral', () => ({
  create: jest.fn(),
}));

const Agent = require('../models/Agent');
const AgentReferral = require('../models/AgentReferral');
const agentRoutes = require('../routes/agents');
const agentPortalRoutes = require('../routes/agentPortal');
const jwt = require('jsonwebtoken');

const app = express();
app.use(express.json());
app.use('/api/agents', agentRoutes);
app.use('/api/agent', agentRoutes);
app.use('/api/agent-portal', agentPortalRoutes);

describe('Agent portal API', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('registers a new agent with a generated code and token', async () => {
    Agent.findOne.mockResolvedValue(null);
    Agent.create.mockResolvedValue({
      _id: 'agent-1',
      fullName: 'Jane Doe',
      email: 'jane@example.com',
      phone: '+254700000000',
      country: 'Kenya',
      agentType: 'candidate',
      agentCode: 'AGT-2026-000001',
      referralCode: 'REF-000001',
      status: 'active',
      wallet: { availableBalance: 0, pendingBalance: 0, lifetimeEarnings: 0, withdrawnAmount: 0 },
      commissions: [],
      referrals: [],
      notifications: [],
      save: jest.fn().mockResolvedValue(true),
    });

    const response = await request(app)
      .post('/api/agents/register')
      .send({
        fullName: 'Jane Doe',
        email: 'jane@example.com',
        phone: '+254700000000',
        country: 'Kenya',
        password: 'StrongPass123',
        agentType: 'candidate',
      });

    expect(response.status).toBe(201);
    expect(response.body.success).toBe(true);
    expect(response.body.agent.agentCode).toMatch(/AGT-/);
    expect(response.body.token).toBeTruthy();
  });

  it('supports the singular agent registration endpoint used by legacy clients', async () => {
    Agent.findOne.mockResolvedValue(null);
    Agent.create.mockResolvedValue({
      _id: 'agent-2',
      fullName: 'John Doe',
      email: 'john@example.com',
      phone: '+254700000001',
      agentType: 'employer',
      agentCode: 'AGT-2026-000002',
      referralCode: 'REF-000002',
      status: 'active',
    });

    const response = await request(app)
      .post('/api/agent/register')
      .send({
        fullName: 'John Doe',
        email: 'john@example.com',
        phone: '+254700000001',
        password: 'StrongPass123',
        agentType: 'employer',
      });

    expect(response.status).toBe(201);
    expect(response.body.success).toBe(true);
  });

  it('rejects missing password on login', async () => {
    const response = await request(app)
      .post('/api/agents/login')
      .send({ identifier: 'jane@example.com' });

    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
  });

  it('requires permission to share referral details and attributes the agent from the session', async () => {
    const agent = {
      _id: 'agent-1',
      fullName: 'Jane Doe',
      referralCode: 'REF-AUTHENTIC',
      agentType: 'candidate',
    };
    Agent.findById.mockResolvedValue(agent);
    AgentReferral.create.mockImplementation(async (referral) => ({
      ...referral,
      _id: 'referral-1',
      createdAt: new Date('2026-12-02T00:00:00.000Z'),
    }));
    const token = jwt.sign(
      { sub: 'agent-1' },
      process.env.JWT_SECRET || 'dev-secret',
    );

    const rejected = await request(app)
      .post('/api/agent-portal/referrals')
      .set('Authorization', `Bearer ${token}`)
      .send({
        leadType: 'candidate',
        name: 'Taylor Candidate',
        email: 'taylor@example.test',
        phone: '+254700000000',
      });

    expect(rejected.status).toBe(400);
    expect(AgentReferral.create).not.toHaveBeenCalled();

    const accepted = await request(app)
      .post('/api/agent-portal/referrals')
      .set('Authorization', `Bearer ${token}`)
      .send({
        leadType: 'candidate',
        name: 'Taylor Candidate',
        email: 'taylor@example.test',
        phone: '+254700000000',
        contactPermissionConfirmed: true,
        referralCode: 'REF-SPOOFED',
        referredByAgentId: 'other-agent',
        referredByAgentName: 'Other Agent',
      });

    expect(accepted.status).toBe(201);
    expect(AgentReferral.create).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: 'agent-1',
        contactPermissionConfirmed: true,
        contactPermissionAttestedByAgentId: 'agent-1',
        metadata: expect.objectContaining({
          referralCode: 'REF-AUTHENTIC',
          referredByAgentId: 'agent-1',
          referredByAgentName: 'Jane Doe',
        }),
      }),
    );
  });
});
