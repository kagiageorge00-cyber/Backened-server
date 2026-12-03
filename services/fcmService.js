const axios = require('axios');
const fs = require('fs');
const jwt = require('jsonwebtoken');

const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
let cachedAccessToken = '';
let accessTokenExpiresAt = 0;

function getServiceAccount() {
  let raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!raw && process.env.FIREBASE_SERVICE_ACCOUNT_JSON_BASE64) {
    try {
      raw = Buffer.from(
        process.env.FIREBASE_SERVICE_ACCOUNT_JSON_BASE64,
        'base64',
      ).toString('utf8');
    } catch (_) {
      throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON_BASE64 must contain valid base64');
    }
  }
  if (!raw && process.env.FIREBASE_SERVICE_ACCOUNT_FILE) {
    try {
      raw = fs.readFileSync(process.env.FIREBASE_SERVICE_ACCOUNT_FILE, 'utf8');
    } catch (_) {
      throw new Error('Could not read FIREBASE_SERVICE_ACCOUNT_FILE');
    }
  }
  if (!raw) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON is not configured');
  }

  let serviceAccount;
  try {
    serviceAccount = JSON.parse(raw);
  } catch (_) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON must contain valid JSON');
  }

  const projectId = process.env.FIREBASE_PROJECT_ID || serviceAccount.project_id;
  if (!serviceAccount.client_email || !serviceAccount.private_key || !projectId) {
    throw new Error('Firebase service account is missing client_email, private_key, or project_id');
  }

  return {
    clientEmail: serviceAccount.client_email,
    privateKey: serviceAccount.private_key.replace(/\\n/g, '\n'),
    projectId,
    tokenUri: serviceAccount.token_uri || GOOGLE_TOKEN_URL,
  };
}

async function getAccessToken(serviceAccount) {
  if (cachedAccessToken && Date.now() < accessTokenExpiresAt - 60_000) {
    return cachedAccessToken;
  }

  const now = Math.floor(Date.now() / 1000);
  const assertion = jwt.sign(
    {
      iss: serviceAccount.clientEmail,
      scope: FCM_SCOPE,
      aud: serviceAccount.tokenUri,
      iat: now,
      exp: now + 3600,
    },
    serviceAccount.privateKey,
    { algorithm: 'RS256' },
  );
  const response = await axios.post(
    serviceAccount.tokenUri,
    new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }).toString(),
    { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
  );

  cachedAccessToken = response.data.access_token;
  accessTokenExpiresAt = Date.now() + Number(response.data.expires_in || 3600) * 1000;
  return cachedAccessToken;
}

function buildMessagePayload({
  token,
  title,
  message,
  data = {},
  link = '',
  imageUrl = '',
}) {
  const image = /^https:\/\//i.test(String(imageUrl || '')) ? imageUrl : '';
  const stringData = Object.fromEntries(
    Object.entries(data).map(([key, value]) => [key, String(value ?? '')]),
  );
  if (link) stringData.link = link;
  if (image) stringData.image = image;
  else delete stringData.image;

  const notification = {
    title,
    body: message,
    ...(image ? { image } : {}),
  };

  return {
    message: {
      token,
      notification,
      data: { title, body: message, ...stringData },
      webpush: {
        headers: {
          Urgency: 'high',
          TTL: '86400',
        },
        notification: {
          title,
          body: message,
          icon: '/icons/bliss-connect-192.png',
          ...(image ? { image } : {}),
        },
        ...(link ? { fcmOptions: { link } } : {}),
      },
      android: {
        priority: 'HIGH',
        ttl: '86400s',
        notification: {
          icon: 'ic_bliss_notification',
        },
      },
      apns: {
        headers: {
          'apns-priority': '10',
        },
        payload: {
          aps: {
            sound: 'default',
          },
        },
      },
    },
  };
}

async function sendToToken(token, notification, serviceAccount = getServiceAccount()) {
  const accessToken = await getAccessToken(serviceAccount);

  const response = await axios.post(
    `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(serviceAccount.projectId)}/messages:send`,
    buildMessagePayload({ token, ...notification }),
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );
  return response.data;
}

async function sendToTokens(tokens, notification) {
  const tokenItems = tokens.map((item) =>
    typeof item === 'string' ? item : item?.token,
  ).filter(Boolean);
  const uniqueTokens = [...new Set(tokenItems)];
  const platformCounts = tokens.reduce((counts, item) => {
    const platform = typeof item === 'string' ? 'unknown' : item?.platform || 'unknown';
    counts[platform] = (counts[platform] || 0) + 1;
    return counts;
  }, {});

  if (!uniqueTokens.length) {
    console.warn('[FCM] Delivery skipped: no registered device tokens.');
    return { sent: 0, failed: 0, total: 0, errors: [] };
  }

  let serviceAccount;
  try {
    serviceAccount = getServiceAccount();
  } catch (error) {
    console.error('[FCM] Firebase credentials unavailable:', error.message);
    return {
      sent: 0,
      failed: uniqueTokens.length,
      total: uniqueTokens.length,
      errors: uniqueTokens.map(() => error.message),
    };
  }

  console.info('[FCM] Delivery started.', {
    projectId: serviceAccount.projectId,
    tokenCount: uniqueTokens.length,
    platformCounts,
  });
  const results = await Promise.allSettled(
    uniqueTokens.map((token) => sendToToken(token, notification, serviceAccount)),
  );
  const sent = results.filter((result) => result.status === 'fulfilled').length;
  const failures = results.filter((result) => result.status === 'rejected');
  const errors = results
    .filter((result) => result.status === 'rejected')
    .map((result) => {
      const error = result.reason?.response?.data?.error;
      const status = result.reason?.response?.status;
      const detail = error?.message || result.reason?.message || 'FCM send failed';
      return `${status ? `HTTP ${status}: ` : ''}${detail}${error?.status ? ` (${error.status})` : ''}`;
    });
  const result = {
    sent,
    failed: results.length - sent,
    total: results.length,
    errors,
  };
  if (result.failed) {
    console.error('[FCM] Delivery completed with failures.', {
      ...result,
      failureCount: failures.length,
    });
  } else {
    console.info('[FCM] Delivery completed successfully.', result);
  }
  return result;
}

module.exports = { buildMessagePayload, sendToToken, sendToTokens };
