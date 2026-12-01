const mongoose = require('mongoose');

function normalizeCandidateIdentifier(identifier) {
  if (typeof identifier === 'string' || typeof identifier === 'number') {
    const value = String(identifier).trim();
    return value || null;
  }

  if (!identifier || typeof identifier !== 'object') return null;

  for (const key of [
    'candidateId',
    'candidate_id',
    'candidateID',
    'candidateIdentifier',
    'candidate_identifier',
    'uniqueCode',
    'unique_code',
    'candidateCode',
    'candidate_code',
    'candidate',
    'code',
    'id',
    '_id',
    'email',
    'phone',
  ]) {
    const value = normalizeCandidateIdentifier(identifier[key]);
    if (value) return value;
  }

  return null;
}

function buildCandidateLookupQuery(identifier) {
  const value = normalizeCandidateIdentifier(identifier);
  if (!value) return null;

  const identifiers = [
    { candidateId: value },
    { uniqueCode: value },
    { phone: value },
    { email: value },
  ];

  if (/^[a-f\d]{24}$/i.test(value) && mongoose.Types.ObjectId.isValid(value)) {
    identifiers.push({ _id: value });
  }

  return { $or: identifiers };
}

function findCandidateByIdentifier(Candidate, identifier) {
  const query = buildCandidateLookupQuery(identifier);
  return query ? Candidate.findOne(query) : null;
}

module.exports = {
  buildCandidateLookupQuery,
  findCandidateByIdentifier,
  normalizeCandidateIdentifier,
};
