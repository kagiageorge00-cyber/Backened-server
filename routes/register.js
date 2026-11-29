// routes/register.js

const express = require("express");
const path = require("path");
const router = express.Router();
const bcrypt = require("bcryptjs");
const mongoose = require('mongoose');

const Candidate = require("../models/candidate");
const Payment = require('../models/Payment');
const { FRONTEND_URL } = require("../config");
const {
  notifyRegistrationSuccess,
  notifyMarketplaceListing,
} = require('../services/notificationservice');
const { notifyCandidateRegistered } = require('../utils/adminNotificationHelper');
const { resolvePublicCandidateId } = require('../utils/candidateIdentity');
const { syncApprovedPaymentToCandidate } = require('../utils/candidatePaymentResolver');
const { getCandidateNameValue } = require('../utils/candidateDisplayName');

// ======================
// 🔐 HELPERS
// ======================
function generatePassword(length = 8) {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  let pass = "";
  for (let i = 0; i < length; i++) {
    pass += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return pass;
}

function generateCandidateCode() {
  const year = new Date().getFullYear();
  const seq = Math.floor(1000 + Math.random() * 9000); // 4 digits
  return `CAND-${year}-${seq}`;
}

function normalizeEnumValue(value, map) {
  if (!value || typeof value !== 'string') return value;
  return map[value.trim().toLowerCase()] || value.trim();
}

function normalizePaymentStatus(value) {
  if (!value || typeof value !== 'string') return value;

  const paymentStatusMap = {
    pending: 'Pending',
    paid: 'Paid',
    completed: 'Paid',
    successful: 'Paid',
    failed: 'Failed',
    unpaid: 'Unpaid',
  };

  return paymentStatusMap[value.trim().toLowerCase()] || value.trim();
}

const maritalStatusMap = {
  single: 'Single',
  married: 'Married',
  divorced: 'Divorced',
  widowed: 'Widowed',
  separated: 'Separated',
};

const educationalLevelMap = {
  primary: 'Primary',
  secondary: 'Secondary',
  vocational: 'Vocational/Technical',
  'vocational/technical': 'Vocational/Technical',
  technical: 'Vocational/Technical',
  diploma: 'Diploma',
  bachelor: "Bachelor's Degree",
  bachelors: "Bachelor's Degree",
  "bachelor's degree": "Bachelor's Degree",
  'bachelors degree': "Bachelor's Degree",
  master: "Master's Degree",
  masters: "Master's Degree",
  "master's degree": "Master's Degree",
  'masters degree': "Master's Degree",
  phd: 'PhD',
  doctorate: 'PhD',
  other: 'Other',
};

function normalizeMaritalStatus(value) {
  return normalizeEnumValue(value, maritalStatusMap);
}

function normalizeEducationalLevel(value) {
  return normalizeEnumValue(value, educationalLevelMap);
}

function toArrayField(value) {
  if (Array.isArray(value)) return value;
  if (value === undefined || value === null) return [];
  return String(value)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function calculateProfileCompletion(candidate) {
  const requiredFields = [
    'photoUrl',
    'nationality',
    'religion',
    'education',
    'experience',
    'skills',
    'languages',
    'dateOfBirth',
    'jobPosition',
    'expectedSalary',
    'destinationCountry',
  ];

  const completedFields = requiredFields.filter((field) => {
    const value = candidate[field];
    if (Array.isArray(value)) return value.length > 0;
    if (typeof value === 'string') return value.trim().length > 0;
    return value != null && value !== '';
  });

  return Math.round((completedFields.length / requiredFields.length) * 100);
}

// ======================
// REGISTER ROUTE INFO
// ======================
router.get("/", (req, res) => {
  return res.status(200).json({
    success: true,
    message: "Use POST /api/register with candidate data to register a candidate.",
    requiredFields: [
      "fullName",
      "email",
      "phone",
      "country",
      "photoUrl",
      "videoUrl",
      "passportUrl",
      "medicalUrl",
      "conductUrl"
    ],
    optionalFields: [
      "resumeUrl",
      "additionalUrl"
    ],
  });
});

// ======================
// 🚀 REGISTER CANDIDATE
// ======================
router.post("/", async (req, res) => {
    // debug: log incoming request for easier troubleshooting in deployed environments
    try {
      console.log('REGISTER HIT:', { path: req.originalUrl || req.url, method: req.method, ip: req.ip, headers: req.headers ? { origin: req.headers.origin, host: req.headers.host } : {}, bodyPreview: req.body && Object.keys(req.body).length ? Object.keys(req.body).slice(0,10) : null, query: req.query });
    } catch (logErr) {
      console.warn('REGISTER log failed', logErr && logErr.message);
    }
  try {
    let {
      candidateId,
      fullName,
      email,
      country,
      nationality,
      religion,
      education,
      educationalLevel,
      experience,
      skills,
      languages,
      gender,
      dateOfBirth,
      maritalStatus,
      numberOfChildren,
      jobPosition,
      jobAppliedFor,
      jobType,
      applicationType,
      isInternational,
      jobData,
      destinationCountry,
      destinationPreference,
      preferredDestination,
      preferredDestinations,
      expectedSalary,
      photoUrl,
      videoUrl,
      introductionVideoUrl,
      passportUrl,
      medicalUrl,
      conductUrl,
      goodConductUrl,
      resumeUrl,
      additionalUrl,
      otherDocumentUrl,
      nationalIdFrontUrl,
      nationalIdBackUrl,
      appliedJobId,
      appliedJobTitle,
      appliedEmployerId,
      appliedEmployerName,
    } = req.body || {};

    // Accept common alias names from varied frontends
    const body = req.body || {};
    fullName = getCandidateNameValue(body);
    email = email || body.emailAddress || body.email_address || body.email;
    country = country || body.country || body.countryName || body.country_name;
    nationality = nationality || body.nationality || body.nationalityName || body.nationality_name;
    skills = Array.isArray(skills) ? skills : (skills || body.skills || body.skill || body.skillset || '');
    experience = experience || body.experience || body.yearsExperience || body.years_experience;
    languages = Array.isArray(languages) ? languages : (languages || body.languages || body.langs || '');

    // Normalize phone aliases (the server expects `phone` in lookup)
    let phone = req.body.phone || req.query.phone || body.phoneNumber || body.phone_no || body.phone_number || body.phone;
    const normalizePhone = (p) => {
      if (!p) return p;
      return String(p).replace(/[#\s\-()]/g, '').trim();
    };
    const getPhoneVariants = (p) => {
      const normalized = normalizePhone(p);
      if (!normalized) return [];
      const digits = normalized.replace(/\D/g, '');
      const variants = new Set([normalized, digits]);
      if (digits.startsWith('0')) {
        variants.add(`254${digits.slice(1)}`);
        variants.add(`+254${digits.slice(1)}`);
      } else if (digits.startsWith('254')) {
        variants.add(`0${digits.slice(3)}`);
        variants.add(`+${digits}`);
      }
      return [...variants].filter(Boolean);
    };
    phone = normalizePhone(phone);

    // (phone already normalized above for aliases)

    // ======================
    // CHECK EXISTING FIRST
    // ======================
    const debugRegister = (process.env.DEBUG_REGISTER === 'true') || (process.env.BACKEND_URL && process.env.BACKEND_URL.includes('backened-server-1.onrender.com'));
    if (debugRegister) {
      try {
        console.log('REGISTER FULL BODY:', JSON.stringify(body));
      } catch (e) {
        console.warn('Failed to stringify register body for debug');
      }
    }

    const candidateIdentifiers = [];
    if (candidateId) {
      if (mongoose.Types.ObjectId.isValid(candidateId)) {
        candidateIdentifiers.push({ _id: candidateId });
      }
      candidateIdentifiers.push(
        { candidateId },
        { uniqueCode: candidateId },
      );
    }
    let candidate = candidateIdentifiers.length
      ? await Candidate.findOne({ $or: candidateIdentifiers })
      : null;
    if (!candidate && phone) {
      const phoneVariants = getPhoneVariants(phone);
      candidate = await Candidate.findOne({
        $or: phoneVariants.map((value) => ({ phone: value })),
      });
    }
    if (!candidate && email) {
      candidate = await Candidate.findOne({ email });
    }

    phone = phone || normalizePhone(candidate?.phone);
    email = email || candidate?.email;
    fullName = fullName || getCandidateNameValue(candidate);

    if (!fullName) {
      return res.status(400).json({
        success: false,
        error: 'fullName is required',
      });
    }

    // ======================
    // VALIDATION (allow existing candidate's stored docs)
    // ======================
    const requiredFields = [
      { key: 'phone', value: phone },
      { key: 'photoUrl', value: photoUrl },
      { key: 'videoUrl', value: videoUrl || introductionVideoUrl },
      { key: 'passportUrl', value: passportUrl },
      { key: 'medicalUrl', value: medicalUrl },
      { key: 'conductUrl', value: goodConductUrl || conductUrl },
    ];

    const looksLikeVideoFile = (str) => {
      if (!str || typeof str !== 'string') return false;
      const s = str.toLowerCase();
      return s.includes('.mp4') || s.includes('.mov') || s.includes('.mpeg') || s.includes('video');
    };

    const hasStored = (fieldKey) => {
      if (!candidate) return false;
      // direct fields
      const directFieldKey = fieldKey === 'conductUrl' ? 'goodConductUrl' : fieldKey;
      const direct = candidate[directFieldKey];
      if (direct && !(typeof direct === 'string' && !direct.trim())) return true;

      // check documents container
      if (candidate.documents) {
        if (fieldKey === 'photoUrl' && candidate.documents.profilePhoto) return true;
        if (fieldKey === 'passportUrl' && candidate.documents.passportPhoto) return true;
        if (fieldKey === 'resumeUrl' && candidate.documents.cv) return true;
        if (fieldKey === 'additionalUrl' && candidate.documents.coverLetter) return true;

        // check uploads array for matching filename or url
        if (fieldKey === 'videoUrl' && Array.isArray(candidate.documents.uploads)) {
          const found = candidate.documents.uploads.find((u) => {
            if (!u) return false;
            if (u.filename && looksLikeVideoFile(u.filename)) return true;
            if (u.url && looksLikeVideoFile(u.url)) return true;
            return false;
          });
          if (found) return true;
        }
      }

      return false;
    };

    const missingField = requiredFields.find((field) => {
      const value = field.value;

      const isEmpty = value === undefined || value === null || (typeof value === 'string' && !value.trim());
      if (!isEmpty) return false; // present in request

      // if candidate exists, check if candidate already has this value stored or equivalent
      if (candidate) {
        if (hasStored(field.key)) return false;
        // special-case video: look for uploads that look like videos
        if (field.key === 'videoUrl' && hasStored('videoUrl')) return false;
      }

      return true; // missing both in request and stored candidate
    });

    if (missingField) {
      return res.status(400).json({
        success: false,
        error: `${missingField.key} is required`,
      });
    }
    let passwordPlain;
    let uniqueCode;
    
    if (candidate) {
      // Update only the uploaded documents and preserve existing profile data
      candidate.fullName = fullName || candidate.fullName;
      candidate.name = fullName || candidate.name;
      candidate.email = email || candidate.email;
      candidate.country = country || candidate.country;
      candidate.nationality = nationality || candidate.nationality;
      candidate.religion = religion || candidate.religion;
      candidate.education = education || candidate.education;
      candidate.educationalLevel = normalizeEducationalLevel(educationalLevel) || normalizeEducationalLevel(candidate.educationalLevel);
      candidate.experience = experience || candidate.experience;
      candidate.skills = Array.isArray(skills)
        ? (skills.length > 0 ? skills : candidate.skills)
        : skills
          ? toArrayField(skills)
          : candidate.skills;
      candidate.languages = Array.isArray(languages)
        ? (languages.length > 0 ? languages : candidate.languages)
        : languages
          ? toArrayField(languages)
          : candidate.languages;
      candidate.gender = gender || candidate.gender;
      candidate.dateOfBirth = dateOfBirth || candidate.dateOfBirth;
      candidate.maritalStatus = normalizeMaritalStatus(maritalStatus) || normalizeMaritalStatus(candidate.maritalStatus);
      candidate.numberOfChildren = numberOfChildren !== undefined ? numberOfChildren : candidate.numberOfChildren;
      candidate.jobPosition = jobPosition || jobAppliedFor || candidate.jobPosition || candidate.jobAppliedFor;
      candidate.jobType = jobType || candidate.jobType;
      candidate.applicationType = applicationType || candidate.applicationType;
      candidate.isInternational =
        typeof isInternational === 'boolean'
          ? isInternational
          : candidate.isInternational;
      candidate.jobData = jobData || candidate.jobData;
      candidate.destinationCountry = destinationCountry || candidate.destinationCountry;
      candidate.destinationPreference = Array.isArray(destinationPreference || preferredDestination || preferredDestinations)
        ? (destinationPreference || preferredDestination || preferredDestinations)
        : ((destinationPreference || preferredDestination || preferredDestinations)
          ? String(destinationPreference || preferredDestination || preferredDestinations).split(',').map((item) => item.trim()).filter(Boolean)
          : candidate.destinationPreference);
      candidate.expectedSalary = expectedSalary || candidate.expectedSalary;
      candidate.photoUrl = photoUrl || candidate.photoUrl;
      candidate.videoUrl =
        videoUrl || introductionVideoUrl || candidate.videoUrl;
      candidate.introductionVideoUrl =
        introductionVideoUrl || videoUrl || candidate.introductionVideoUrl;
      candidate.passportUrl = passportUrl || candidate.passportUrl;
      candidate.medicalUrl = medicalUrl || candidate.medicalUrl;
      candidate.goodConductUrl =
        goodConductUrl || conductUrl || candidate.goodConductUrl;
      candidate.resumeUrl = resumeUrl || candidate.resumeUrl;
      candidate.additionalUrl =
        additionalUrl || otherDocumentUrl || candidate.additionalUrl;
      candidate.otherDocumentUrl =
        otherDocumentUrl || additionalUrl || candidate.otherDocumentUrl;
      candidate.nationalIdFrontUrl =
        nationalIdFrontUrl || candidate.nationalIdFrontUrl;
      candidate.nationalIdBackUrl =
        nationalIdBackUrl || candidate.nationalIdBackUrl;
      candidate.jobAppliedFor = jobAppliedFor || candidate.jobAppliedFor;
      candidate.appliedJobId = appliedJobId || candidate.appliedJobId;
      candidate.appliedJobTitle = appliedJobTitle || candidate.appliedJobTitle;
      candidate.appliedEmployerId = appliedEmployerId || candidate.appliedEmployerId;
      candidate.appliedEmployerName = appliedEmployerName || candidate.appliedEmployerName;
      candidate.uniqueCode = candidate.uniqueCode || generateCandidateCode();
      candidate.isVerified = candidate.isVerified || false;
      candidate.paymentStatus = normalizePaymentStatus(candidate.paymentStatus) || 'Pending';
      candidate.status = ['available', 'deployed'].includes(candidate.status)
        ? candidate.status
        : 'in_process';

      candidate.profileCompletion = calculateProfileCompletion(candidate);

      candidate.documents = {
        ...(candidate.documents || {}),
        passportPhoto: passportUrl || candidate.documents?.passportPhoto || candidate.passportUrl,
        nationalId:
          nationalIdFrontUrl ||
          nationalIdBackUrl ||
          candidate.documents?.nationalId,
        cv: resumeUrl || candidate.documents?.cv || candidate.resumeUrl,
        coverLetter: additionalUrl || candidate.documents?.coverLetter || candidate.additionalUrl,
        certificates: candidate.documents?.certificates || [],
        uploads: candidate.documents?.uploads || [],
      };

      candidate.documents = {
        ...(candidate.documents || {}),
        passportPhoto: passportUrl || candidate.documents?.passportPhoto || candidate.passportUrl,
        cv: resumeUrl || candidate.documents?.cv || candidate.resumeUrl,
        coverLetter: additionalUrl || candidate.documents?.coverLetter || candidate.additionalUrl,
        certificates: candidate.documents?.certificates || [],
        uploads: candidate.documents?.uploads || [],
      };

      passwordPlain = `BLISS${Math.floor(1000 + Math.random() * 9000)}`;
      candidate.password = await bcrypt.hash(passwordPlain, 10);

      await candidate.save();
    } else {
      // ======================
      // GENERATE CREDENTIALS
      // ======================
      // Temporary password format: BLISS####
      passwordPlain = `BLISS${Math.floor(1000 + Math.random() * 9000)}`;
      const hashedPassword = await bcrypt.hash(passwordPlain, 10);
      uniqueCode = generateCandidateCode();

      const profileCompletionValue = calculateProfileCompletion({
        fullName,
        name: fullName,
        email,
        phone,
        country,
        nationality,
        religion,
        education,
        educationalLevel,
        experience,
        skills: Array.isArray(skills) ? skills : toArrayField(skills),
        languages: Array.isArray(languages) ? languages : toArrayField(languages),
        gender,
        dateOfBirth,
        maritalStatus,
        numberOfChildren,
        jobPosition: jobPosition || jobAppliedFor || null,
        jobType,
        applicationType,
        isInternational,
        jobData,
        destinationCountry,
        destinationPreference: Array.isArray(destinationPreference || preferredDestination || preferredDestinations)
          ? (destinationPreference || preferredDestination || preferredDestinations)
          : toArrayField(destinationPreference || preferredDestination || preferredDestinations),
        expectedSalary,
        photoUrl,
        videoUrl: videoUrl || introductionVideoUrl,
        introductionVideoUrl: introductionVideoUrl || videoUrl,
        passportUrl,
        medicalUrl,
        goodConductUrl: goodConductUrl || conductUrl,
        resumeUrl,
        additionalUrl: additionalUrl || otherDocumentUrl,
        otherDocumentUrl: otherDocumentUrl || additionalUrl,
        nationalIdFrontUrl,
        nationalIdBackUrl,
        jobAppliedFor,
        appliedJobId,
        appliedJobTitle,
        appliedEmployerId,
        appliedEmployerName,
      });

      // ======================
      // CREATE CANDIDATE
      // ======================
      candidate = await Candidate.create({
        fullName,
        name: fullName, // 🔥 matches your schema
        email,
        phone,
        country,
        nationality,
        religion,
        education,
        educationalLevel,
        experience,
        skills: Array.isArray(skills) ? skills : toArrayField(skills),
        languages: Array.isArray(languages) ? languages : toArrayField(languages),
        gender,
        dateOfBirth,
        maritalStatus,
        numberOfChildren,
        jobPosition: jobPosition || jobAppliedFor || null,
        jobType,
        applicationType,
        jobData,
        isInternational: typeof isInternational === 'boolean'
          ? isInternational
          : /international/i.test(String(jobType || applicationType || '')) ||
            Boolean(destinationCountry),
        destinationCountry,
        destinationPreference: Array.isArray(destinationPreference || preferredDestination || preferredDestinations)
          ? (destinationPreference || preferredDestination || preferredDestinations)
          : toArrayField(destinationPreference || preferredDestination || preferredDestinations),
        expectedSalary,
        photoUrl,
        videoUrl,
        introductionVideoUrl: introductionVideoUrl || videoUrl,
        passportUrl,
        medicalUrl,
        goodConductUrl: goodConductUrl || conductUrl,
        resumeUrl,
        additionalUrl: additionalUrl || otherDocumentUrl,
        otherDocumentUrl: otherDocumentUrl || additionalUrl,
        nationalIdFrontUrl,
        nationalIdBackUrl,
        jobAppliedFor,
        appliedJobId,
        appliedJobTitle,
        appliedEmployerId,
        appliedEmployerName,
        uniqueCode,
        password: hashedPassword,
        profileCompletion: profileCompletionValue,
        documents: {
          passportPhoto: passportUrl || null,
          nationalId: nationalIdFrontUrl || nationalIdBackUrl || null,
          cv: resumeUrl || null,
          coverLetter: additionalUrl || null,
          certificates: [],
          uploads: [],
        },
        isVerified: false,
        paymentStatus: "pending",
        status: "in_process",
      });

      if (candidate && !candidate.candidateId && candidate._id) {
        candidate.candidateId = candidate._id.toString();
        await candidate.save();
      }

      if (typeof candidate.save === 'function') {
        await candidate.save();
      }
    }

    await syncApprovedPaymentToCandidate(Candidate, Payment, candidate);

    const candidateCode = candidate.uniqueCode || uniqueCode;
    const baseFrontendUrl = FRONTEND_URL || '';
    const candidatePortalLink = `${baseFrontendUrl}/candidate-portal`;
    const marketplaceProfileLink = candidate.isVerified
      ? `${baseFrontendUrl}/marketplace?candidate=${encodeURIComponent(candidateCode)}`
      : null;

    // ======================
    // SEND EMAILS 📧 (BACKGROUND ONLY)
    // ======================
    setImmediate(async () => {
      try {
        await notifyRegistrationSuccess({
          email,
          name: fullName,
          uniqueCode: candidateCode,
          password: passwordPlain,
          candidatePortalLink,
          marketplaceProfileLink,
        });
      } catch (notificationError) {
        console.error('❌ notifyRegistrationSuccess failed:', notificationError);
      }
    });

    if (candidate.isVerified) {
      setImmediate(async () => {
        try {
          await notifyMarketplaceListing({
            email,
            name: fullName,
            uniqueCode: candidateCode,
            marketplaceProfileLink,
          });
        } catch (notificationError) {
          console.error('❌ notifyMarketplaceListing failed:', notificationError);
        }
      });
    }

    setImmediate(async () => {
      try {
        await notifyCandidateRegistered({
          candidateName: fullName || phone,
          phone,
          candidateCode,
          candidatePassword: passwordPlain,
          marketplaceLink: marketplaceProfileLink,
        });
      } catch (notificationError) {
        console.error('❌ notifyCandidateRegistered failed:', notificationError);
      }
    });

    // ======================
    // RESPONSE
    // ======================
    const publicCandidateId = resolvePublicCandidateId(candidate);
    const resp = {
      success: true,
      message: 'Candidate registration submitted successfully. Complete payment to finish verification.',
      candidateId: publicCandidateId || candidateCode,
      uniqueCode: candidateCode,
      data: candidate.toObject ? (() => {
        const publicCandidate = candidate.toObject();
        delete publicCandidate.password;
        return publicCandidate;
      })() : candidate,
      candidatePortalLink,
    };

    if (marketplaceProfileLink) {
      resp.marketplaceProfileLink = marketplaceProfileLink;
    }

    // include plain password so frontend can display it immediately during the registration step
    if (passwordPlain) {
      resp.password = passwordPlain;
    }

    return res.status(201).json(resp);

  } catch (err) {
    console.error("❌ REGISTER ERROR:", err);

    return res.status(500).json({
      success: false,
      error: err.message || "Server error",
    });
  }
});

module.exports = router;