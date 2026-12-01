const crypto = require('crypto');
const Candidate = require('../models/candidate');
const Interview = require('../models/Interview');
const Conversation = require('../models/Conversation');
const { normalizeInterviewType } = require('../services/rtcService');
const { createNotification } = require('../utils/notificationHelper');
const {
  findCandidateByIdentifier,
  normalizeCandidateIdentifier,
} = require('../utils/candidateLookup');

const getOrCreateInterviewConversation = async (employerId, candidateId) => {
  const participants = [employerId, candidateId];
  const existing = await Conversation.findOne({
    participants: { $all: participants },
    $expr: { $eq: [{ $size: '$participants' }, participants.length] },
  });
  if (existing) return existing;

  return Conversation.create({
    conversationId: `CONV-${Date.now()}-${crypto.randomUUID()}`,
    participants,
  });
};

const createInterviewNotification = async ({
  userId,
  userType,
  title,
  message,
  interview,
  actionUrl,
}) => {
  await createNotification({
    userId,
    userType,
    title,
    message,
    type: 'interview',
    category: 'interview',
    entityType: 'interview',
    entityId: interview.interviewId,
    actionUrl,
    employerName: interview.employerName,
  });
};

function createInterviewRequestHandler({ requireVerifiedCandidate = true } = {}) {
  return async (req, res) => {
    try {
      const employer = req.employer;
      if (!employer || employer.status !== 'active' || !['verified_employer', 'active_employer'].includes(employer.verificationStatus)) {
        return res.status(403).json({ success: false, error: 'Employer account is not verified or active' });
      }

      const body = req.body || {};
      const candidateIdentifier = normalizeCandidateIdentifier(body);
      const interviewDate = body.interviewDate || body.scheduledAt || body.date;
      const interviewTime = body.interviewTime || body.scheduledTime || body.time;
      const notes = body.notes || body.interviewMessage || body.message || '';
      const interviewType = body.interviewType || body.type || 'video';

      if (!candidateIdentifier || !interviewDate || !interviewTime) {
        return res.status(400).json({ success: false, error: 'candidateId, interviewDate and interviewTime are required' });
      }

      const parsedInterviewDate = new Date(interviewDate);
      if (Number.isNaN(parsedInterviewDate.getTime())) {
        return res.status(400).json({ success: false, error: 'interviewDate must be a valid date' });
      }

      const candidate = await findCandidateByIdentifier(Candidate, candidateIdentifier);
      if (!candidate) {
        return res.status(404).json({ success: false, error: 'Candidate not found' });
      }

      if (candidate.status !== 'available' || (requireVerifiedCandidate && !candidate.isVerified)) {
        return res.status(400).json({
          success: false,
          error: requireVerifiedCandidate
            ? 'Candidate is not verified or currently unavailable for interview'
            : 'Candidate is not available for interviews',
        });
      }

      const normalizedInterviewType = normalizeInterviewType(interviewType);
      if (!normalizedInterviewType) {
        return res.status(400).json({ success: false, error: 'Unsupported interview type' });
      }

      const interviewId = `INT-${Date.now()}`;
      const channelName = `interview_${interviewId}`;
      const conversation = await getOrCreateInterviewConversation(
        employer.employerId,
        candidate._id.toString(),
      );

      const interview = await Interview.create({
        interviewId,
        employerId: employer.employerId,
        candidateId: candidate.candidateId || candidate.uniqueCode || candidate._id.toString(),
        interviewDate: parsedInterviewDate,
        interviewTime,
        interviewType: normalizedInterviewType,
        meetingLink: null,
        notes,
        channelName: normalizedInterviewType === 'text' ? null : channelName,
        rtcAppId: null,
        agoraToken: null,
        meetingStatus: 'scheduled',
        interviewStatus: 'requested',
        chatChannelId: conversation._id.toString(),
      });

      await createInterviewNotification({
        userId: candidate._id.toString(),
        userType: 'candidate',
        title: 'Interview scheduled',
        message: `Your interview with ${employer.companyName || employer.fullName || 'the employer'} has been scheduled for ${interviewDate}${interviewTime ? ` at ${interviewTime}` : ''}.`,
        interview,
        actionUrl: `/candidate/interviews/${interview.interviewId}`,
      });

      await createInterviewNotification({
        userId: employer.employerId,
        userType: 'employer',
        title: 'Interview scheduled',
        message: `Your interview with ${candidate.fullName || candidate.name || 'the candidate'} is scheduled for ${interviewDate}${interviewTime ? ` at ${interviewTime}` : ''}.`,
        interview,
        actionUrl: `/employer/interviews/${interview.interviewId}`,
      });

      return res.status(201).json({ success: true, interview });
    } catch (error) {
      console.error('Interview request error:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  };
}

module.exports = {
  createInterviewNotification,
  createInterviewRequestHandler,
};
