const express = require('express');
const app = express();
const PORT = 3001;

const accountsData = new Map();
const RETENTION_WINDOW_MS = 24 * 60 * 60 * 1000;
const CLEANUP_INTERVAL_MS = 5 * 60 * 1000;
const OFFLINE_THRESHOLD_MS = 30 * 1000; // 30 seconds

function updateAccountData(data) {
  const {
    accountName,
    level,
    experience,
    gems,
    gold,
    totalPlaytime,
    isOnline
  } = data;

  const timestamp = Date.now();

  const snapshot = {
    timestamp,
    level: Number(level) || 0,
    experience: Number(experience) || 0,
    gems: Number(gems) || 0,
    gold: Number(gold) || 0,
    totalPlaytime: Number(totalPlaytime) || 0,
    isOnline: Boolean(isOnline)
  };

  if (accountsData.has(accountName)) {
    const account = accountsData.get(accountName);
    
    account.current = {
      accountName,
      level: snapshot.level,
      experience: snapshot.experience,
      gems: snapshot.gems,
      gold: snapshot.gold,
      totalPlaytime: snapshot.totalPlaytime,
      isOnline: snapshot.isOnline,
      lastUpdate: timestamp
    };

    account.history.push(snapshot);
  } else {
    accountsData.set(accountName, {
      current: {
        accountName,
        level: snapshot.level,
        experience: snapshot.experience,
        gems: snapshot.gems,
        gold: snapshot.gold,
        totalPlaytime: snapshot.totalPlaytime,
        isOnline: snapshot.isOnline,
        lastUpdate: timestamp
      },
      history: [snapshot]
    });
  }

  console.log(`[UPDATE] ${accountName} - Level: ${snapshot.level}, Online: ${snapshot.isOnline}`);
}

function checkOfflineAccounts() {
  const now = Date.now();
  const threshold = now - OFFLINE_THRESHOLD_MS;
  
  for (const [accountName, account] of accountsData.entries()) {
    if (account.current.lastUpdate < threshold && account.current.isOnline) {
      account.current.isOnline = false;
      console.log(`[OFFLINE] ${accountName} - No update for 30 seconds`);
    }
  }
}

function cleanupOldData() {
  const cutoffTime = Date.now() - RETENTION_WINDOW_MS;
  let totalRemoved = 0;

  for (const [accountName, account] of accountsData.entries()) {
    const originalLength = account.history.length;
    
    account.history = account.history.filter(snapshot => snapshot.timestamp >= cutoffTime);
    
    const removed = originalLength - account.history.length;
    totalRemoved += removed;

    if (account.history.length === 0 && account.current.lastUpdate < cutoffTime) {
      accountsData.delete(accountName);
      console.log(`[CLEANUP] Removed inactive account: ${accountName}`);
    }
  }

  if (totalRemoved > 0) {
    console.log(`[CLEANUP] Removed ${totalRemoved} old data points. Active accounts: ${accountsData.size}`);
  }
}

function getAccountHistory(accountName, hours = 24) {
  const account = accountsData.get(accountName);
  if (!account) return null;

  const cutoffTime = Date.now() - (hours * 60 * 60 * 1000);
  return account.history.filter(snapshot => snapshot.timestamp >= cutoffTime);
}

app.use(express.json());

app.use((req, res, next) => {
  res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type');
  
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
  }
  
  next();
});

app.use((req, res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.path}`);
  next();
});

app.post('/update', (req, res) => {
  try {
    const data = req.body;
    updateAccountData(data);
    res.status(200).json({ success: true });
  } catch (error) {
    console.error('[ERROR] Update failed:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

app.get('/accounts', (req, res) => {
  try {
    checkOfflineAccounts();
    
    const accounts = [];
    
    for (const [accountName, account] of accountsData.entries()) {
      accounts.push(account.current);
    }
    
    accounts.sort((a, b) => a.accountName.localeCompare(b.accountName));
    
    res.json({
      count: accounts.length,
      accounts
    });
  } catch (error) {
    console.error('[ERROR] Get accounts failed:', error);
    res.status(500).json({ error: error.message });
  }
});

app.get('/accounts/:accountName', (req, res) => {
  try {
    checkOfflineAccounts();
    
    const { accountName } = req.params;
    const account = accountsData.get(accountName);
    
    if (!account) {
      return res.status(404).json({ error: 'Account not found' });
    }
    
    res.json({
      current: account.current,
      history: account.history,
      dataPoints: account.history.length
    });
  } catch (error) {
    console.error('[ERROR] Get account failed:', error);
    res.status(500).json({ error: error.message });
  }
});

app.get('/accounts/:accountName/history', (req, res) => {
  try {
    const { accountName } = req.params;
    const hours = parseInt(req.query.hours) || 24;
    
    if (hours < 1 || hours > 24) {
      return res.status(400).json({ error: 'Hours must be between 1 and 24' });
    }
    
    const history = getAccountHistory(accountName, hours);
    
    if (history === null) {
      return res.status(404).json({ error: 'Account not found' });
    }
    
    res.json({
      accountName,
      hours,
      dataPoints: history.length,
      history
    });
  } catch (error) {
    console.error('[ERROR] Get history failed:', error);
    res.status(500).json({ error: error.message });
  }
});

app.get('/health', (req, res) => {
  res.json({
    status: 'healthy',
    uptime: process.uptime(),
    accounts: accountsData.size,
    memory: process.memoryUsage(),
    timestamp: Date.now()
  });
});

app.get('/stats', (req, res) => {
  let totalDataPoints = 0;
  
  for (const account of accountsData.values()) {
    totalDataPoints += account.history.length;
  }
  
  res.json({
    activeAccounts: accountsData.size,
    totalDataPoints,
    averagePointsPerAccount: accountsData.size > 0 ? (totalDataPoints / accountsData.size).toFixed(2) : 0,
    memoryUsage: process.memoryUsage(),
    uptime: process.uptime()
  });
});

const cleanupInterval = setInterval(cleanupOldData, CLEANUP_INTERVAL_MS);
const offlineCheckInterval = setInterval(checkOfflineAccounts, 5000); // Check every 5 seconds

process.on('SIGTERM', () => {
  console.log('[SHUTDOWN] SIGTERM received, cleaning up...');
  clearInterval(cleanupInterval);
  clearInterval(offlineCheckInterval);
  server.close(() => {
    console.log('[SHUTDOWN] Server closed');
    process.exit(0);
  });
});

process.on('SIGINT', () => {
  console.log('[SHUTDOWN] SIGINT received, cleaning up...');
  clearInterval(cleanupInterval);
  clearInterval(offlineCheckInterval);
  server.close(() => {
    console.log('[SHUTDOWN] Server closed');
    process.exit(0);
  });
});

const server = app.listen(PORT, () => {
  console.log('='.repeat(60));
  console.log('TrackStat Server - Real-time Account Monitoring');
  console.log('='.repeat(60));
  console.log(`Server running on port ${PORT}`);
  console.log(`Health check: http://localhost:${PORT}/health`);
  console.log(`Data retention: 24 hours`);
  console.log(`Cleanup interval: ${CLEANUP_INTERVAL_MS / 1000 / 60} minutes`);
  console.log(`Offline threshold: ${OFFLINE_THRESHOLD_MS / 1000} seconds`);
  console.log('='.repeat(60));
});

module.exports = app;
