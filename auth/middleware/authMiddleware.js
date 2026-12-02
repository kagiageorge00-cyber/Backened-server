const jwt = require('jsonwebtoken');
const { verifyToken } = require('../services/authService');
const { CUSTOMER_TERMS_VERSION } = require('../policyVersions');

function authenticateToken(req, res, next, { allowPendingTerms = false } = {}) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';

  if (!token) {
    return res.status(401).json({ success: false, message: 'Authentication token is required.' });
  }

  if (
    process.env.NODE_ENV !== 'production' &&
    (token === 'demo-token' || token === 'bliss-demo-token' || token === 'production-demo-token')
  ) {
    req.user = {
      blissId: 'BLISS-2026-000001',
      role: 'candidate',
      fullName: 'Demo User',
    };
    return next();
  }

  if (process.env.NODE_ENV === 'production' && !process.env.BLISS_JWT_SECRET) {
    return res.status(503).json({
      success: false,
      message: 'Customer authentication is not configured.',
    });
  }

  try {
    const decoded = verifyToken(token);
    if (
      decoded.role === 'customer' &&
      decoded.termsVersion !== CUSTOMER_TERMS_VERSION &&
      !allowPendingTerms
    ) {
      return res.status(403).json({
        success: false,
        code: 'CURRENT_TERMS_REQUIRED',
        message: 'Review and accept the current Terms of Use to continue.',
      });
    }
    req.user = decoded;
    next();
  } catch (error) {
    return res.status(401).json({ success: false, message: 'Token expired or invalid.' });
  }
}

function authenticateTokenAllowingTermsUpdate(req, res, next) {
  return authenticateToken(req, res, next, { allowPendingTerms: true });
}

module.exports = { authenticateToken, authenticateTokenAllowingTermsUpdate };
