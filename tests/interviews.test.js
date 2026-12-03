jest.mock('../models/Interview', () => ({
  create: jest.fn(),
  findOne: jest.fn(),
}));

jest.mock('../models/candidate', () => ({
  findOne: jest.fn(),
  findOneAndUpdate: jest.fn(),
}));

jest.mock('../models/Employer', () => ({
  find: jest.fn(),
}));

jest.mock('../models/Conversation', () => ({
  findOne: jest.fn(),
  create: jest.fn(),
}));

jest.mock('../models/Deployment', () => ({
  create: jest.fn(),
}));

jest.mock('../models/PaymentRecord', () => ({
  findOneAndUpdate: jest.fn(),
}));

jest.mock('../middleware/employerAuth', () => jest.fn((req, res, next) => {
  req.employer = {
    employerId: 'EMP-1',
    status: 'active',
    verificationStatus: 'verified_employer',
    companyName: 'Demo Co',
  };
  next();
}));

jest.mock('../middleware/jwtAuth', () => jest.fn((req, res, next) => {
  req.candidate = {
    _id: 'mongo-candidate-id',
    candidateId: 'CAND-2026-3741',
    uniqueCode: 'CAND-2026-3741',
    fullName: 'Demo Candidate',
  };
  next();
}));

jest.mock('../services/rtcService', () => ({
  ...jest.requireActual('../services/rtcService'),
  generateRtcSession: jest.fn().mockResolvedValue({
    provider: 'agora',
    appId: 'agora-app-id',
    token: 'rtc-token',
    channelName: 'interview_INT-1',
    uid: 0,
  }),
}));

jest.mock('../utils/notificationHelper', () => ({
  createNotification: jest.fn(),
}));

const express = require('express');
const request = require('supertest');
const Candidate = require('../models/candidate');
const Employer = require('../models/Employer');
const Interview = require('../models/Interview');
const Conversation = require('../models/Conversation');
const interviewsRouter = require('../routes/interviews');
const deploymentsRouter = require('../routes/deployments');

describe('Interview booking candidate lookup', () => {
  const app = express();

  app.use(express.json());
  app.use('/api/interviews', interviewsRouter);
  app.use('/api/deployments', deploymentsRouter);

  beforeEach(() => {
    jest.clearAllMocks();
    Conversation.findOne.mockResolvedValue(null);
    Conversation.create.mockResolvedValue({ _id: 'conversation-1' });
  });

  test('looks up candidate codes without treating them as Mongo object IDs', async () => {
    Candidate.findOne.mockResolvedValue({
      _id: 'mongo-candidate-id',
      candidateId: 'CAND-2026-3741',
      uniqueCode: 'CAND-2026-3741',
      fullName: 'Esther Lorna Kombo',
      isVerified: true,
      status: 'available',
    });
    Interview.create.mockResolvedValue({
      interviewId: 'INT-1',
      candidateId: 'CAND-2026-3741',
    });

    const response = await request(app)
      .post('/api/interviews/request')
      .send({
        candidateId: 'CAND-2026-3741',
        interviewDate: '2026-11-02',
        interviewTime: '8:35 AM',
        interviewType: 'video_call',
        meetingLink: 'https://external-meeting.example',
      });

    expect(response.status).toBe(201);
    expect(Candidate.findOne).toHaveBeenCalledWith({
      $or: [
        { candidateId: 'CAND-2026-3741' },
        { uniqueCode: 'CAND-2026-3741' },
        { phone: 'CAND-2026-3741' },
        { email: 'CAND-2026-3741' },
      ],
    });
    expect(Interview.create).toHaveBeenCalledWith(
      expect.objectContaining({
        interviewTime: '8:35 AM',
        interviewType: 'video',
        meetingLink: null,
        chatChannelId: 'conversation-1',
      }),
    );
  });

  test('requests an interview through the deployments API using a candidate Mongo ID', async () => {
    const candidateId = '507f1f77bcf86cd799439011';
    Candidate.findOne.mockResolvedValue({
      _id: candidateId,
      candidateId: 'CAND-2026-3741',
      uniqueCode: 'CAND-2026-3741',
      fullName: 'Esther Lorna Kombo',
      isVerified: true,
      status: 'available',
    });
    Interview.create.mockImplementation(async (interview) => interview);

    const response = await request(app)
      .post('/api/deployments/request')
      .send({
        candidateId,
        deploymentId: 'DEP-123',
        interviewDate: '2026-11-02',
        interviewTime: '8:35 AM',
        interviewType: 'video',
        notes: 'Interview details',
      });

    expect(response.status).toBe(201);
    expect(Candidate.findOne).toHaveBeenCalledWith({
      $or: expect.arrayContaining([{ _id: candidateId }]),
    });
    expect(Interview.create).toHaveBeenCalledWith(
      expect.objectContaining({
        candidateId: 'CAND-2026-3741',
        interviewTime: '8:35 AM',
        interviewType: 'video',
      }),
    );
  });

  test('resolves a marketplace candidate object by its Mongo ID', async () => {
    const candidateId = '507f1f77bcf86cd799439011';
    Candidate.findOne.mockResolvedValue({
      _id: candidateId,
      uniqueCode: 'CAND-2026-3741',
      fullName: 'Esther Lorna Kombo',
      isVerified: true,
      status: 'available',
    });
    Interview.create.mockResolvedValue({
      interviewId: 'INT-2',
      candidateId: 'CAND-2026-3741',
    });

    const response = await request(app)
      .post('/api/interviews/request')
      .send({
        candidate: { id: candidateId },
        interviewDate: '2026-11-02',
        interviewTime: '8:35 AM',
      });

    expect(response.status).toBe(201);
    expect(Candidate.findOne).toHaveBeenCalledWith({
      $or: expect.arrayContaining([{ _id: candidateId }]),
    });
  });

  test('resolves candidateCode from the employer scheduling payload', async () => {
    Candidate.findOne.mockResolvedValue({
      _id: 'mongo-candidate-id',
      candidateId: 'CAND-2026-3741',
      uniqueCode: 'CAND-2026-3741',
      fullName: 'Esther Lorna Kombo',
      isVerified: true,
      status: 'available',
    });
    Interview.create.mockResolvedValue({
      interviewId: 'INT-3',
      candidateId: 'CAND-2026-3741',
    });

    const response = await request(app)
      .post('/api/interviews/request')
      .send({
        candidateCode: 'CAND-2026-3741',
        interviewDate: '2026-11-02',
        interviewTime: '8:35 AM',
      });

    expect(response.status).toBe(201);
    expect(Candidate.findOne).toHaveBeenCalledWith({
      $or: expect.arrayContaining([
        { candidateId: 'CAND-2026-3741' },
        { uniqueCode: 'CAND-2026-3741' },
      ]),
    });
  });

  test('creates a shared conversation for a text interview', async () => {
    Candidate.findOne.mockResolvedValue({
      _id: 'mongo-candidate-id',
      candidateId: 'CAND-1',
      isVerified: true,
      status: 'available',
    });
    Interview.create.mockImplementation(async (interview) => interview);

    const response = await request(app)
      .post('/api/interviews/request')
      .send({
        candidateId: 'CAND-1',
        interviewDate: '2026-11-02',
        interviewTime: '8:35 AM',
        interviewType: 'chat_message',
      });

    expect(response.status).toBe(201);
    expect(Conversation.create).toHaveBeenCalledWith(
      expect.objectContaining({
        participants: ['EMP-1', 'mongo-candidate-id'],
      }),
    );
    expect(response.body.interview).toMatchObject({
      interviewType: 'text',
      chatChannelId: 'conversation-1',
    });
  });

  test('requires an interview time when booking', async () => {
    const response = await request(app)
      .post('/api/interviews/request')
      .send({
        candidateId: 'CAND-2026-3741',
        interviewDate: '2026-11-02',
      });

    expect(response.status).toBe(400);
    expect(response.body.error).toContain('interviewTime');
    expect(Candidate.findOne).not.toHaveBeenCalled();
  });

  test('keeps ObjectId lookup available for actual Mongo IDs', async () => {
    const candidateId = '507f1f77bcf86cd799439011';
    Candidate.findOne.mockResolvedValue({
      _id: candidateId,
      candidateId,
      isVerified: true,
      status: 'available',
    });
    Interview.create.mockResolvedValue({
      interviewId: 'INT-2',
      candidateId,
    });

    const response = await request(app)
      .post('/api/interviews/request')
      .send({
        candidateId,
        interviewDate: '2026-11-02',
        interviewTime: '8:35 AM',
      });

    expect(response.status).toBe(201);
    expect(Candidate.findOne).toHaveBeenCalledWith({
      $or: expect.arrayContaining([{ _id: candidateId }]),
    });
  });

  test('includes the employer company name in candidate interview records', async () => {
    Interview.find = jest.fn().mockReturnValue({
      sort: jest.fn().mockResolvedValue([
        {
          employerId: 'EMP-1',
          toObject: () => ({
            interviewId: 'INT-1',
            interviewType: 'video',
            interviewStatus: 'requested',
            notes: 'Bring your portfolio',
          }),
        },
      ]),
    });
    Employer.find.mockReturnValue({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue([
          { employerId: 'EMP-1', companyName: 'Demo Co' },
        ]),
      }),
    });

    const response = await request(app).get('/api/interviews/candidate/CAND-1');

    expect(response.status).toBe(200);
    expect(response.body.data[0]).toMatchObject({
      interviewId: 'INT-1',
      employerName: 'Demo Co',
      interviewType: 'video',
      interviewStatus: 'requested',
      notes: 'Bring your portfolio',
    });
  });

  test('starts a booked interview and returns fresh RTC credentials', async () => {
    const interview = {
      interviewId: 'INT-1',
      employerId: 'EMP-1',
      candidateId: 'CAND-1',
      interviewType: 'video',
      channelName: 'interview_INT-1',
      save: jest.fn(),
    };
    Interview.findOne.mockResolvedValue(interview);

    const response = await request(app)
      .post('/api/interviews/INT-1/start')
      .send({});

    expect(response.status).toBe(200);
    expect(Interview.findOne).toHaveBeenCalledWith({
      interviewId: 'INT-1',
      employerId: 'EMP-1',
    });
    expect(interview).toMatchObject({
      meetingStatus: 'active',
      interviewStatus: 'accepted',
      channelName: 'interview_INT-1',
      rtcAppId: 'agora-app-id',
      agoraToken: 'rtc-token',
    });
    expect(interview.save).toHaveBeenCalled();
    expect(response.body.interview.rtcAppId).toBe('agora-app-id');
  });

  test('only lets the invited candidate respond to an interview', async () => {
    const interview = {
      interviewId: 'INT-1',
      candidateId: 'CAND-2026-3741',
      employerId: 'EMP-1',
      save: jest.fn(),
    };
    Interview.findOne.mockResolvedValue(interview);

    const response = await request(app)
      .post('/api/interviews/INT-1/respond')
      .send({ candidateId: 'untrusted-id', response: 'accepted' });

    expect(response.status).toBe(200);
    expect(Interview.findOne).toHaveBeenCalledWith({
      interviewId: 'INT-1',
      candidateId: { $in: ['mongo-candidate-id', 'CAND-2026-3741', 'CAND-2026-3741'] },
    });
    expect(interview.interviewStatus).toBe('accepted');
  });
});
