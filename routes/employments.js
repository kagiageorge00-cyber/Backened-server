const express = require('express');
const employerAuth = require('../middleware/employerAuth');
const { createInterviewRequestHandler } = require('../controllers/interviewRequestController');

const router = express.Router();

router.post('/create', employerAuth, createInterviewRequestHandler({ requireVerifiedCandidate: false }));

module.exports = router;
