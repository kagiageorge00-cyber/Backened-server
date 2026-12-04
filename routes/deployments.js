const express = require('express');
const router = express.Router();
const Deployment = require('../models/Deployment');
const PaymentRecord = require('../models/PaymentRecord');
const Candidate = require('../models/candidate');
const employerAuth = require('../middleware/employerAuth');
const multer = require('multer');
const { createAdaptiveStorage } = require('./upload');
const { buildDeploymentSummary, calculateDeploymentFees } = require('../services/localRecruitmentService');
const DeploymentNotificationService = require('../services/deploymentNotificationService');
const { createNotification } = require('../utils/notificationHelper');
const { findCandidateByIdentifier } = require('../utils/candidateLookup');
const interviewsRouter = require('./interviews');

const receiptUpload = multer({
  storage: createAdaptiveStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
});

const visaUpload = multer({
  storage: createAdaptiveStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
});

async function saveDeploymentPaymentRecord({
  deploymentId,
  employerId,
  amount,
  currency,
  paymentMethod,
  referenceNumber,
}) {
  return PaymentRecord.findOneAndUpdate(
    { deploymentId },
    {
      $set: {
        employerId,
        amount: Number(amount),
        currency,
        paymentMethod,
        transactionReference: referenceNumber,
        paymentStatus: 'submitted',
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      },
      $setOnInsert: { paymentId: `PAY-${Date.now()}` },
    },
    { new: true, upsert: true, setDefaultsOnInsert: true },
  );
}

router.use(employerAuth);

router.post('/create', async (req, res) => {
  try {
    const employer = req.employer;
    if (!employer || employer.status !== 'active' || !['verified_employer', 'active_employer'].includes(employer.verificationStatus)) {
      return res.status(403).json({ success: false, error: 'Employer account is not verified or active' });
    }

    const { candidateId, candidateName, candidateCountry, jobPosition, isInternational } = req.body;
    if (!candidateId) return res.status(400).json({ success: false, error: 'candidateId required' });

    const candidate = await findCandidateByIdentifier(Candidate, candidateId);
    if (!candidate) {
      return res.status(404).json({ success: false, error: 'Candidate not found' });
    }
    const allowedStatuses = ['available', 'selected', 'interviewed'];
    if (!candidate.isVerified || !allowedStatuses.includes(candidate.status)) {
      return res.status(400).json({ success: false, error: 'Candidate is not verified or currently unavailable for deployment' });
    }

    const deploymentId = `DEP-${Date.now()}`;
    const dep = await Deployment.create({
      deploymentId,
      employerId: employer.employerId,
      candidateId: candidate.candidateId || candidate.uniqueCode || candidate._id.toString(),
      candidateName: candidateName || candidate.fullName || candidate.candidateName,
      candidateCountry,
      jobPosition,
      isInternational: isInternational === true || isInternational === 'true',
    });
    return res.status(201).json({ success: true, data: dep });
  } catch (err) {
    console.error('Deployment create error:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/request', interviewsRouter.requestInterview);

router.get('/employer/:employerId', async (req, res) => {
  try {
    const employer = req.employer;
    const { employerId } = req.params;
    if (employer.employerId !== employerId) {
      return res.status(403).json({ success: false, error: 'Employer access denied' });
    }
    const list = await Deployment.find({ employerId }).sort({ createdAt: -1 });
    return res.json({ success: true, data: list });
  } catch (err) {
    console.error('Deployment list error:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/:deploymentId', async (req, res) => {
  try {
    const deployment = await Deployment.findOne({ deploymentId: req.params.deploymentId });
    if (!deployment) return res.status(404).json({ success: false, error: 'Deployment not found' });
    if (deployment.employerId !== req.employer.employerId) {
      return res.status(403).json({ success: false, error: 'Employer access denied' });
    }
    return res.json({ success: true, data: deployment });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.patch('/:deploymentId/status', async (req, res) => {
  try {
    const employer = req.employer;
    const { deploymentId } = req.params;
    const updates = req.body;
    const dep = await Deployment.findOne({ deploymentId });
    if (!dep) return res.status(404).json({ success: false, error: 'Deployment not found' });
    if (dep.employerId !== employer.employerId) {
      return res.status(403).json({ success: false, error: 'Employer access denied' });
    }
    Object.assign(dep, updates);
    await dep.save();
    return res.json({ success: true, data: dep });
  } catch (err) {
    console.error('Deployment update error:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Submit payment details for staff verification. Submission does not release documents.
router.post('/:deploymentId/pay', async (req, res) => {
  try {
    const employer = req.employer;
    const { deploymentId } = req.params;
    const { amount, paymentMethod, grossSalary, candidateName, referenceNumber, receiptUrl } = req.body;
    if (!deploymentId || !amount) return res.status(400).json({ success: false, error: 'deploymentId and amount required' });

    const dep = await Deployment.findOne({ deploymentId });
    if (!dep) return res.status(404).json({ success: false, error: 'Deployment not found' });
    if (dep.employerId !== employer.employerId) {
      return res.status(403).json({ success: false, error: 'Employer access denied' });
    }

    const isInternational = req.body.isInternational === true || req.body.isInternational === 'true';
    const isHousemaid = /house\s*maid|domestic worker|domestic helper/i.test(dep.jobPosition || '');
    const resolvedPaymentMethod = paymentMethod || 'bank_transfer';
    if (resolvedPaymentMethod === 'paypal' && isInternational && !isHousemaid) {
      return res.status(400).json({ success: false, error: 'PayPal checkout is only available for local deployments and international housemaid deployments' });
    }
    const localFees = calculateDeploymentFees(grossSalary || dep.deploymentFee || amount);
    const fees = isInternational
      ? { ...localFees, totalDue: Number(amount), currency: 'USD' }
      : localFees;
    if (!referenceNumber) {
      return res.status(400).json({ success: false, error: 'Payment reference is required' });
    }
    const receiptRequired = ['bank', 'bank_transfer', 'paypal'].includes(resolvedPaymentMethod);
    if (receiptRequired && !receiptUrl) {
      return res.status(400).json({ success: false, error: 'A receipt URL is required for this payment method' });
    }

    const pr = await saveDeploymentPaymentRecord({
      deploymentId,
      employerId: employer.employerId,
      amount: amount || fees.totalDue,
      currency: fees.currency,
      paymentMethod: resolvedPaymentMethod,
      referenceNumber,
    });

    dep.paid = false;
    dep.paymentStatus = 'submitted';
    dep.referenceNumber = referenceNumber;
    dep.receiptUrl = receiptUrl || null;
    dep.currentStage = 'Payment';
    dep.deploymentFee = fees.totalDue;
    dep.paymentMethod = resolvedPaymentMethod;
    await dep.save();
    await DeploymentNotificationService.notifyPaymentSubmitted(
      deploymentId,
      employer.employerId,
    );

    return res.json({ success: true, payment: pr, deployment: dep, fees, summary: buildDeploymentSummary({ candidateName: candidateName || dep.candidateName || 'Candidate', grossSalary: grossSalary || dep.deploymentFee || amount, paymentMethod: resolvedPaymentMethod }) });
  } catch (err) {
    console.error('Deployment pay error:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Return candidate private details and documents only after verified payment.
router.get('/:deploymentId/candidate-documents', async (req, res) => {
  try {
    const employer = req.employer;
    const { deploymentId } = req.params;
    const deployment = await Deployment.findOne({ deploymentId });
    if (!deployment) {
      return res.status(404).json({ success: false, error: 'Deployment not found' });
    }
    if (deployment.employerId !== employer.employerId) {
      return res.status(403).json({ success: false, error: 'Employer access denied' });
    }
    if (deployment.paymentStatus !== 'verified' || deployment.documentsReleased !== true) {
      return res.status(403).json({ success: false, error: 'Candidate documents are locked until payment is approved' });
    }

    const candidate = await Candidate.findOne({
      $or: [
        { candidateId: deployment.candidateId },
        { uniqueCode: deployment.candidateId },
        { phone: deployment.candidateId },
        { email: deployment.candidateId },
      ],
    }).select('-password');
    if (!candidate) {
      return res.status(404).json({ success: false, error: 'Candidate not found' });
    }

    return res.json({
      success: true,
      data: {
        deploymentId,
        candidateId: candidate.candidateId || candidate.uniqueCode,
        fullName: candidate.fullName || candidate.name,
        email: candidate.email,
        phone: candidate.phone,
        nationality: candidate.nationality,
        gender: candidate.gender,
        dateOfBirth: candidate.dateOfBirth,
        idNumber: candidate.idNumber,
        county: candidate.county,
        religion: candidate.religion,
        maritalStatus: candidate.maritalStatus,
        numberOfChildren: candidate.numberOfChildren,
        education: candidate.education,
        educationalLevel: candidate.educationalLevel,
        passportUrl: candidate.passportUrl,
        medicalUrl: candidate.medicalUrl,
        resumeUrl: candidate.resumeUrl,
        additionalUrl: candidate.additionalUrl,
        goodConductUrl: candidate.goodConductUrl,
        otherDocumentUrl: candidate.otherDocumentUrl,
        nationalIdFrontUrl: candidate.nationalIdFrontUrl,
        nationalIdBackUrl: candidate.nationalIdBackUrl,
        documents: candidate.documents || {},
        documentsReleased: true,
        documentsReleasedAt: deployment.documentsReleasedAt,
      },
    });
  } catch (err) {
    console.error('Candidate document release error:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/:deploymentId/fees', async (req, res) => {
  try {
    const { deploymentId } = req.params;
    const { grossSalary, candidateName, paymentMethod } = req.body;
    const dep = await Deployment.findOne({ deploymentId });
    if (!dep) return res.status(404).json({ success: false, error: 'Deployment not found' });
    const summary = buildDeploymentSummary({ candidateName: candidateName || dep.candidateName || 'Candidate', grossSalary: grossSalary || dep.deploymentFee || 0, paymentMethod });
    return res.json({ success: true, data: summary });
  } catch (err) {
    console.error('Deployment fees error:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Submit payment proof for verification
router.post('/:deploymentId/payment-proof', receiptUpload.single('receiptFile'), employerAuth, async (req, res) => {
  try {
    const employer = req.employer;
    const { deploymentId } = req.params;
    const { paymentMethod, referenceNumber, notes } = req.body;

    if (!deploymentId) return res.status(400).json({ success: false, error: 'deploymentId required' });
    if (!paymentMethod || !referenceNumber) return res.status(400).json({ success: false, error: 'paymentMethod and referenceNumber required' });
    if (!req.file) return res.status(400).json({ success: false, error: 'Receipt file is required' });

    const dep = await Deployment.findOne({ deploymentId });
    if (!dep) return res.status(404).json({ success: false, error: 'Deployment not found' });
    if (dep.employerId !== employer.employerId) {
      return res.status(403).json({ success: false, error: 'Employer access denied' });
    }

    const receiptPath = req.file.secure_url || req.file.path;
    dep.paymentStatus = 'submitted';
    dep.paymentMethod = paymentMethod;
    dep.referenceNumber = referenceNumber;
    dep.receiptUrl = receiptPath;
    dep.paymentNotes = notes || '';
    await dep.save();
    const payment = await saveDeploymentPaymentRecord({
      deploymentId,
      employerId: employer.employerId,
      amount: dep.deploymentFee,
      currency: dep.isInternational ? 'USD' : 'KES',
      paymentMethod,
      referenceNumber,
    });
    await DeploymentNotificationService.notifyPaymentSubmitted(
      deploymentId,
      employer.employerId,
    );

    return res.status(201).json({
      success: true,
      message: 'Payment proof submitted for verification',
      data: dep,
      payment,
    });
  } catch (err) {
    console.error('Payment proof submission error:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Upload visa document
router.post('/:deploymentId/visa', visaUpload.single('visaFile'), employerAuth, async (req, res) => {
  try {
    const employer = req.employer;
    const { deploymentId } = req.params;
    const { visaNumber } = req.body;

    if (!deploymentId) return res.status(400).json({ success: false, error: 'deploymentId required' });
    if (!req.file) return res.status(400).json({ success: false, error: 'Visa file is required' });
    if (!visaNumber || !visaNumber.trim()) return res.status(400).json({ success: false, error: 'Visa reference number is required' });

    const dep = await Deployment.findOne({ deploymentId });
    if (!dep) return res.status(404).json({ success: false, error: 'Deployment not found' });
    if (dep.employerId !== employer.employerId) {
      return res.status(403).json({ success: false, error: 'Employer access denied' });
    }
    if (!dep.isInternational) {
      return res.status(400).json({ success: false, error: 'Visa processing is not required for local deployments' });
    }

    const visaPath = req.file.secure_url || req.file.path;
    dep.visaNumber = visaNumber.trim();
    dep.visaStatus = 'submitted';
    dep.visaUrl = visaPath;
    dep.visaUploadedAt = new Date();
    dep.currentStage = 'Visa';
    await dep.save();

    // Create notification for employer
    await createNotification({
      userId: employer.employerId,
      userType: 'employer',
      title: 'Visa Uploaded',
      message: `Visa for ${dep.candidateName} (${dep.candidateId}) has been uploaded successfully.`,
      type: 'deployment',
      category: 'visa',
      entityType: 'deployment',
      entityId: dep.deploymentId,
      actionUrl: `/employer/documents/${dep.deploymentId}`,
    });

    // Create notification for candidate
    const candidateDoc = await Candidate.findOne({
      $or: [
        { candidateId: dep.candidateId },
        { uniqueCode: dep.candidateId },
        { phone: dep.candidateId },
        { email: dep.candidateId },
      ],
    });

    if (candidateDoc) {
      await createNotification({
        userId: candidateDoc._id.toString(),
        userType: 'candidate',
        title: 'Your Employment Visa is Ready',
        message: `Your employment visa for deployment ${dep.deploymentId} has been uploaded. You can now download it from your documents section.`,
        type: 'deployment',
        category: 'visa',
        entityType: 'deployment',
        entityId: dep.deploymentId,
        actionUrl: `/candidate/documents/${dep.deploymentId}`,
      });
    }

    return res.status(201).json({
      success: true,
      message: 'Visa uploaded successfully',
      data: dep,
    });
  } catch (err) {
    console.error('Visa upload error:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Compatibility endpoint for clients that already have a hosted visa document URL.
router.post('/:deploymentId/visa-reference', async (req, res) => {
  try {
    return res.status(400).json({
      success: false,
      error: 'Visa submission requires the visa reference number and uploaded visa file',
    });

    const { deploymentId } = req.params;
    const { visaNumber, visaPdfUrl, visaIssueDate, visaExpiryDate, remarks } = req.body;
    const dep = await Deployment.findOne({ deploymentId, employerId: req.employer.employerId });
    if (!dep) return res.status(404).json({ success: false, error: 'Deployment not found' });
    if (!visaNumber || !visaPdfUrl) return res.status(400).json({ success: false, error: 'visaNumber and visaPdfUrl are required' });
    dep.visaStatus = 'submitted';
    dep.visaUrl = visaPdfUrl;
    dep.visaUploadedAt = new Date();
    dep.currentStage = 'Visa';
    await dep.save();
    return res.status(201).json({ success: true, data: dep, visaIssueDate, visaExpiryDate, remarks });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/:deploymentId/ticket', async (req, res) => {
  try {
    return res.status(403).json({
      success: false,
      error: 'Flight ticket upload is managed by Bliss staff',
    });

    const { deploymentId } = req.params;
    const { airline, flightNumber, departureAirport, arrivalAirport, departureDate, departureTime, ticketPdfUrl, boardingPassUrl } = req.body;
    const dep = await Deployment.findOne({ deploymentId, employerId: req.employer.employerId });
    if (!dep) return res.status(404).json({ success: false, error: 'Deployment not found' });
    if (!airline || !flightNumber || !departureAirport || !arrivalAirport || !ticketPdfUrl) {
      return res.status(400).json({ success: false, error: 'Complete ticket details are required' });
    }
    dep.ticketStatus = 'uploaded';
    dep.currentStage = 'Ticket';
    dep.arrivalStatus = 'uploaded';
    await dep.save();
    return res.status(201).json({ success: true, data: dep, ticket: { airline, flightNumber, departureAirport, arrivalAirport, departureDate, departureTime, ticketPdfUrl, boardingPassUrl } });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/:deploymentId/complete', async (req, res) => {
  try {
    return res.status(403).json({
      success: false,
      error: 'Deployment activation is managed by Bliss staff after ticket upload',
    });

    const dep = await Deployment.findOne({ deploymentId: req.params.deploymentId, employerId: req.employer.employerId });
    if (!dep) return res.status(404).json({ success: false, error: 'Deployment not found' });
    if (dep.ticketStatus !== 'uploaded' || dep.visaStatus !== 'submitted') {
      return res.status(400).json({ success: false, error: 'Visa and ticket must be uploaded before completion' });
    }
    dep.currentStage = 'Active';
    dep.deploymentStatus = 'active';
    dep.progress = 1;
    await dep.save();
    return res.json({ success: true, data: dep });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
