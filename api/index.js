'use strict';

const app = require('../server');

// vercel.json rewrites public paths to this one function and passes the original
// Express pathname in __vercel_path. Restore that pathname before Express routes it.
const allowedPaths = new Set([
  '/health',
  '/api/auth/login',
  '/api/wallet',
  '/api/beneficiaries',
  '/api/transfer',
]);

module.exports = function vercelHandler(req, res) {
  let requestUrl;
  try {
    requestUrl = new URL(req.url || '/', 'http://vercel.local');
  } catch {
    return res.status(400).json({ error: 'invalid_request_url' });
  }

  const originalPath = requestUrl.searchParams.get('__vercel_path');
  if (originalPath !== null) {
    if (!allowedPaths.has(originalPath)) {
      return res.status(404).json({ error: 'not_found' });
    }
    requestUrl.searchParams.delete('__vercel_path');
    const query = requestUrl.searchParams.toString();
    req.url = `${originalPath}${query ? `?${query}` : ''}`;
  }

  return app(req, res);
};
