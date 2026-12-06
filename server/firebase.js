const { cert, getApps, initializeApp } = require('firebase-admin/app');

const projectId = 'javier-family-connect';
const configurationErrors = [
  'INVALID_JSON', 'WRONG_FIREBASE_PROJECT', 'MISSING_SERVICE_ACCOUNT_FIELDS', 'INVALID_PRIVATE_KEY'
];

function adminApp() {
  const existing = getApps().find(app => app.name === 'jfc-chat-alert');
  if (existing) return existing;
  let account;
  try {
    account = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON.trim());
    if (typeof account === 'string') account = JSON.parse(account);
  } catch {
    throw new Error('INVALID_JSON');
  }
  if (!account || typeof account !== 'object' || Array.isArray(account)) throw new Error('INVALID_JSON');
  if (account.project_id !== projectId) throw new Error('WRONG_FIREBASE_PROJECT');
  if (typeof account.client_email !== 'string' || !account.client_email.trim() ||
      typeof account.private_key !== 'string' || !account.private_key.trim()) {
    throw new Error('MISSING_SERVICE_ACCOUNT_FIELDS');
  }
  const privateKey = account.private_key.replace(/\\n/g, '\n');
  let credential;
  try {
    credential = cert({ projectId, clientEmail: account.client_email.trim(), privateKey });
  } catch {
    throw new Error('INVALID_PRIVATE_KEY');
  }
  return initializeApp({ projectId, credential }, 'jfc-chat-alert');
}

function activeAccount(profile) {
  return profile?.status === 'active' && ['member', 'admin'].includes(profile.role);
}

function describeConfigError(error) {
  return configurationErrors.includes(error.message) ? error.message : 'FIREBASE_INITIALIZATION_FAILED';
}

module.exports = { adminApp, activeAccount, describeConfigError };
