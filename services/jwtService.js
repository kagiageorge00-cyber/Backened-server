const jwt = require('jsonwebtoken');

const EMPLOYER_JWT_EXPIRY = process.env.EMPLOYER_JWT_EXPIRY || '7d';

function getJwtSecret() {
  if (process.env.JWT_SECRET) {
    return process.env.JWT_SECRET;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('JWT_SECRET must be configured in production.');
  }
  return 'employer_secret_key';
}

function signEmployerToken(payload) {
  return jwt.sign(payload, getJwtSecret(), { expiresIn: EMPLOYER_JWT_EXPIRY });
}

function verifyEmployerToken(token) {
  return jwt.verify(token, getJwtSecret());
}

module.exports = {
  signEmployerToken,
  verifyEmployerToken,
};
