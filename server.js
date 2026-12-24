'use strict';

const express = require('express');
const {
  createHash,
  randomBytes,
  timingSafeEqual,
} = require('node:crypto');

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '16kb' }));

const FIREBASE_DATABASE_URL = (
  process.env.FIREBASE_DATABASE_URL ||
  'https://bok249-634a5-default-rtdb.firebaseio.com'
).replace(/\/+$/, '');
const FIREBASE_AUTH_TOKEN = process.env.FIREBASE_AUTH_TOKEN || '';
const SESSION_TTL_MS = Math.max(
  60_000,
  Number.parseInt(process.env.SESSION_TTL_MS || `${7 * 24 * 60 * 60 * 1000}`, 10) ||
    7 * 24 * 60 * 60 * 1000,
);
const PORT = Number.parseInt(process.env.PORT || '3000', 10);
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);
const ACCOUNT_CODE_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const CURRENCY_DEFAULT = 'EGP';

// Optional browser CORS support. Leave ALLOWED_ORIGINS empty for a mobile/server-only API.
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  return next();
});

class FirebaseError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'FirebaseError';
    this.status = status;
  }
}

function firebaseUrl(path = '') {
  const safePath = path
    ? path.split('/').map((segment) => encodeURIComponent(segment)).join('/')
    : '';
  const url = new URL(`${FIREBASE_DATABASE_URL}/${safePath}.json`);
  if (FIREBASE_AUTH_TOKEN) url.searchParams.set('auth', FIREBASE_AUTH_TOKEN);
  return url;
}

async function firebaseRequest(path, { method = 'GET', body } = {}) {
  const headers = { Accept: 'application/json' };
  const options = { method, headers, signal: AbortSignal.timeout(10_000) };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch(firebaseUrl(path), options);
  } catch (error) {
    throw new FirebaseError(`Firebase request failed: ${error.message}`);
  }

  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      throw new FirebaseError('Firebase returned invalid JSON', response.status);
    }
  }
  if (!response.ok) {
    const detail = data && typeof data.error === 'string' ? data.error : 'request rejected';
    throw new FirebaseError(`Firebase HTTP ${response.status}: ${detail}`, response.status);
  }
  return data;
}

function isValidAccountCode(value) {
  return typeof value === 'string' && ACCOUNT_CODE_PATTERN.test(value);
}

async function getUser(accountCode) {
  return firebaseRequest(`users/${accountCode}`);
}

function isBlocked(user) {
  return user.blocked === true ||
    user.blocked === 'true' ||
    user.status === 'blocked';
}

function constantTimeStringEqual(left, right) {
  const leftHash = createHash('sha256').update(left).digest();
  const rightHash = createHash('sha256').update(right).digest();
  return timingSafeEqual(leftHash, rightHash) && left === right;
}

function moneyToCents(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && !/^\d+(?:\.\d{1,2})?$/.test(value.trim())) return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return null;
  const cents = Math.round(number * 100);
  if (!Number.isSafeInteger(cents) || Math.abs(number * 100 - cents) > 1e-6) return null;
  return cents;
}

function fromCents(cents) {
  return Number((cents / 100).toFixed(2));
}

function userAccount(user, accountCode) {
  return {
    accountNumber: user.accountNumber || user.account_number || accountCode,
    displayName: user.displayName || user.display_name || null,
  };
}

function asyncHandler(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

const requireAuth = asyncHandler(async (req, res, next) => {
  const authorization = req.get('authorization') || '';
  const match = authorization.match(/^Bearer ([a-f\d]{64})$/i);
  if (!match) return res.status(401).json({ error: 'missing_or_invalid_token' });

  const token = match[1].toLowerCase();
  const session = await firebaseRequest(`sessions/${token}`);
  if (!session || !isValidAccountCode(session.account_code)) {
    return res.status(401).json({ error: 'invalid_session' });
  }

  const expiresAt = Number(session.expires_at);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    try {
      await firebaseRequest(`sessions/${token}`, { method: 'DELETE' });
    } catch {
      // An expired token is rejected even if Firebase cannot delete its old record.
    }
    return res.status(401).json({ error: 'session_expired' });
  }

  const user = await getUser(session.account_code);
  if (!user) return res.status(401).json({ error: 'user_not_found' });
  if (isBlocked(user)) return res.status(403).json({ error: 'account_blocked' });

  req.auth = { token, accountCode: session.account_code, user };
  return next();
});

app.get('/health', (req, res) => res.json({ ok: true }));

app.post('/api/auth/login', asyncHandler(async (req, res) => {
  const { account_code: accountCode, password, device_id: deviceId } = req.body || {};
  if (!isValidAccountCode(accountCode) ||
      typeof password !== 'string' || password.length < 1 || password.length > 256 ||
      typeof deviceId !== 'string' || deviceId.length < 1 || deviceId.length > 256) {
    return res.status(400).json({ error: 'invalid_request' });
  }

  const user = await getUser(accountCode);
  if (!user || typeof user !== 'object') {
    return res.status(401).json({ error: 'invalid_credentials' });
  }
  if (isBlocked(user)) return res.status(403).json({ error: 'account_blocked' });
  if (typeof user.password !== 'string' || !constantTimeStringEqual(password, user.password)) {
    return res.status(401).json({ error: 'invalid_credentials' });
  }

  const registeredDeviceId = user.device_id || user.deviceId;
  if (typeof registeredDeviceId === 'string' && registeredDeviceId.length > 0 &&
      !constantTimeStringEqual(deviceId, registeredDeviceId)) {
    return res.status(403).json({ error: 'device_not_authorized' });
  }
  if (!registeredDeviceId) {
    await firebaseRequest(`users/${accountCode}`, {
      method: 'PATCH',
      body: { device_id: deviceId },
    });
  }

  const token = randomBytes(32).toString('hex');
  const now = Date.now();
  const expiresAt = now + SESSION_TTL_MS;
  await firebaseRequest(`sessions/${token}`, {
    method: 'PUT',
    body: {
      account_code: accountCode,
      device_id: deviceId,
      created_at: now,
      expires_at: expiresAt,
    },
  });

  return res.json({
    token,
    user: {
      displayName: user.displayName || user.display_name || '',
      accountNumber: user.accountNumber || user.account_number || accountCode,
      balance: moneyToCents(user.balance) === null ? 0 : fromCents(moneyToCents(user.balance)),
    },
  });
}));

app.get('/api/wallet', requireAuth, (req, res) => {
  const balanceCents = moneyToCents(req.auth.user.balance);
  if (balanceCents === null) {
    return res.status(502).json({ error: 'invalid_account_balance' });
  }
  return res.json({
    balance: fromCents(balanceCents),
    currency: req.auth.user.currency || CURRENCY_DEFAULT,
    account: userAccount(req.auth.user, req.auth.accountCode),
  });
});

app.get('/api/beneficiaries', requireAuth, asyncHandler(async (req, res) => {
  const beneficiaries = await firebaseRequest(
    `users/${req.auth.accountCode}/beneficiaries`,
  );
  const list = beneficiaries && typeof beneficiaries === 'object'
    ? Object.entries(beneficiaries).map(([id, beneficiary]) => ({ id, ...beneficiary }))
    : [];
  return res.json(list);
}));

app.post('/api/beneficiaries', requireAuth, asyncHandler(async (req, res) => {
  const accountCode = req.body && req.body.account_code;
  if (!isValidAccountCode(accountCode)) {
    return res.status(400).json({ error: 'invalid_account_code' });
  }
  if (accountCode === req.auth.accountCode) {
    return res.status(400).json({ error: 'cannot_add_self_as_beneficiary' });
  }

  const beneficiaryUser = await getUser(accountCode);
  if (!beneficiaryUser || typeof beneficiaryUser !== 'object') {
    return res.status(404).json({ error: 'beneficiary_account_not_found' });
  }
  if (isBlocked(beneficiaryUser)) {
    return res.status(403).json({ error: 'beneficiary_account_blocked' });
  }

  const id = randomBytes(12).toString('hex');
  const beneficiary = {
    account_code: accountCode,
    accountNumber: beneficiaryUser.accountNumber || beneficiaryUser.account_number || accountCode,
    displayName: beneficiaryUser.displayName || beneficiaryUser.display_name || '',
    created_at: Date.now(),
  };
  await firebaseRequest(
    `users/${req.auth.accountCode}/beneficiaries/${id}`,
    { method: 'PUT', body: beneficiary },
  );
  return res.status(201).json({ id, ...beneficiary });
}));

// Firebase REST multi-location PATCH applies all listed paths as one update. This
// process-local queue also prevents two transfers racing inside this single instance.
let transferQueue = Promise.resolve();
function withTransferLock(operation) {
  const current = transferQueue.then(operation, operation);
  transferQueue = current.then(() => undefined, () => undefined);
  return current;
}

app.post('/api/transfer', requireAuth, asyncHandler(async (req, res) => {
  const destinationCode = req.body && req.body.to_account_code;
  const amountCents = moneyToCents(req.body && req.body.amount);
  const note = req.body && req.body.note;
  if (!isValidAccountCode(destinationCode) || amountCents === null || amountCents <= 0) {
    return res.status(400).json({ error: 'invalid_transfer_request' });
  }
  if (destinationCode === req.auth.accountCode) {
    return res.status(400).json({ error: 'cannot_transfer_to_self' });
  }
  if (note !== undefined && (typeof note !== 'string' || note.length > 200)) {
    return res.status(400).json({ error: 'invalid_note' });
  }

  const result = await withTransferLock(async () => {
    // Re-read the sender inside the queue in case its balance changed after auth.
    const [sender, recipient] = await Promise.all([
      getUser(req.auth.accountCode),
      getUser(destinationCode),
    ]);
    if (!sender || typeof sender !== 'object') return { status: 401, error: 'user_not_found' };
    if (isBlocked(sender)) return { status: 403, error: 'account_blocked' };
    if (!recipient || typeof recipient !== 'object') {
      return { status: 404, error: 'recipient_account_not_found' };
    }
    if (isBlocked(recipient)) return { status: 403, error: 'recipient_account_blocked' };

    const senderBalanceCents = moneyToCents(sender.balance);
    const recipientBalanceCents = moneyToCents(recipient.balance);
    if (senderBalanceCents === null || recipientBalanceCents === null) {
      return { status: 502, error: 'invalid_account_balance' };
    }
    if ((sender.currency || CURRENCY_DEFAULT) !== (recipient.currency || CURRENCY_DEFAULT)) {
      return { status: 409, error: 'currency_mismatch' };
    }
    if (senderBalanceCents < amountCents) {
      return { status: 409, error: 'insufficient_funds' };
    }
    if (!Number.isSafeInteger(recipientBalanceCents + amountCents)) {
      return { status: 409, error: 'recipient_balance_limit_exceeded' };
    }

    const transferId = randomBytes(16).toString('hex');
    const createdAt = Date.now();
    const currency = sender.currency || CURRENCY_DEFAULT;
    const amount = fromCents(amountCents);
    const common = {
      transfer_id: transferId,
      amount,
      currency,
      note: note || '',
      created_at: createdAt,
    };
    const patch = {};
    patch[`users/${req.auth.accountCode}/balance`] = fromCents(senderBalanceCents - amountCents);
    patch[`users/${destinationCode}/balance`] = fromCents(recipientBalanceCents + amountCents);
    patch[`users/${req.auth.accountCode}/transactions/${transferId}`] = {
      ...common,
      type: 'transfer_out',
      counterparty_account_code: destinationCode,
    };
    patch[`users/${destinationCode}/transactions/${transferId}`] = {
      ...common,
      type: 'transfer_in',
      counterparty_account_code: req.auth.accountCode,
    };

    await firebaseRequest('', { method: 'PATCH', body: patch });
    return {
      status: 200,
      body: {
        transferId,
        amount,
        currency,
        balance: fromCents(senderBalanceCents - amountCents),
        recipient: userAccount(recipient, destinationCode),
      },
    };
  });

  if (result.error) return res.status(result.status).json({ error: result.error });
  return res.status(result.status).json(result.body);
}));

app.use((req, res) => res.status(404).json({ error: 'not_found' }));

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof SyntaxError && Object.prototype.hasOwnProperty.call(error, 'body')) {
    return res.status(400).json({ error: 'invalid_json' });
  }
  if (error instanceof FirebaseError) {
    console.error(error.message);
    return res.status(502).json({ error: 'firebase_unavailable' });
  }
  console.error('Unhandled API error:', error.message);
  return res.status(500).json({ error: 'internal_server_error' });
});

if (require.main === module) {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Bok API listening on port ${PORT}`);
  });
}

module.exports = app;
