const express = require('express');
const app = express();
const PORT = 3001;

// ============================================================================
// EXISTING TRACKSTAT DATA STRUCTURES
// ============================================================================

const accountsData = new Map();
const RETENTION_WINDOW_MS = 24 * 60 * 60 * 1000;
const CLEANUP_INTERVAL_MS = 5 * 60 * 1000;
const OFFLINE_THRESHOLD_MS = 30 * 1000; // 30 seconds

// ============================================================================
// NEW COOKIE ACCOUNT MANAGEMENT DATA STRUCTURES
// ============================================================================

// Cookie accounts storage: Map<username, AccountRecord>
const cookieAccounts = new Map();

// Gem threshold configuration
let gemThreshold = 1000;
const DEFAULT_GEM_THRESHOLD = 1000;

// Account record schema:
// {
//   username: string,
//   password: string,
//   cookie: string,
//   state: "new" | "doing" | "done",
//   assignedRunner: string | null,
//   lastSeenInTrackStat: number | null  // timestamp
// }

// ============================================================================
// EXISTING TRACKSTAT FUNCTIONS
// ============================================================================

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

// ============================================================================
// NEW COOKIE ACCOUNT MANAGEMENT FUNCTIONS
// ============================================================================

/**
 * Parse account string in format "username:password:cookie"
 */
function parseAccountString(accountStr) {
  const parts = accountStr.split(':');
  if (parts.length < 3) {
    return null;
  }
  
  // Join remaining parts back for cookie (in case cookie contains colons)
  const username = parts[0].trim();
  const password = parts[1].trim();
  const cookie = parts.slice(2).join(':').trim();
  
  if (!username || !password || !cookie) {
    return null;
  }
  
  return { username, password, cookie };
}

/**
 * Get current gem count from TrackStat data
 */
function getGemsFromTrackStat(username) {
  const trackStatAccount = accountsData.get(username);
  if (!trackStatAccount || !trackStatAccount.current) {
    return 0;
  }
  return trackStatAccount.current.gems || 0;
}

/**
 * Get last update timestamp from TrackStat data
 */
function getLastSeenFromTrackStat(username) {
  const trackStatAccount = accountsData.get(username);
  if (!trackStatAccount || !trackStatAccount.current) {
    return null;
  }
  return trackStatAccount.current.lastUpdate || null;
}

/**
 * Enrich account data with TrackStat information
 */
function enrichAccountWithTrackStat(account) {
  return {
    username: account.username,
    password: account.password,
    cookie: account.cookie,
    state: account.state,
    assignedRunner: account.assignedRunner,
    gems: getGemsFromTrackStat(account.username),
    lastSeenInTrackStat: account.lastSeenInTrackStat
  };
}

/**
 * Provision new accounts for a runner
 */
function provisionNewAccounts(count, runnerName) {
  const provisioned = [];
  
  for (const [username, account] of cookieAccounts.entries()) {
    if (account.state === 'new' && provisioned.length < count) {
      account.state = 'doing';
      account.assignedRunner = runnerName;
      provisioned.push({
        username: account.username,
        password: account.password,
        cookie: account.cookie
      });
    }
    
    if (provisioned.length >= count) {
      break;
    }
  }
  
  return provisioned;
}

// ============================================================================
// EXPRESS MIDDLEWARE
// ============================================================================

app.use(express.json({ limit: '50mb' })); // Increased limit for bulk uploads

app.use((req, res, next) => {
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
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

// ============================================================================
// EXISTING TRACKSTAT ROUTES
// ============================================================================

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

// ============================================================================
// NEW COOKIE ACCOUNT MANAGEMENT ROUTES
// ============================================================================

/**
 * GET /threshold
 * Get current gem threshold configuration
 */
app.get('/threshold', (req, res) => {
  try {
    res.json({ gemThreshold });
  } catch (error) {
    console.error('[ERROR] Get threshold failed:', error);
    res.status(500).json({ error: error.message });
  }
});

/**
 * PUT /threshold
 * Update gem threshold and retroactively move accounts back to "doing" if needed
 */
app.put('/threshold', (req, res) => {
  try {
    const { gemThreshold: newThreshold } = req.body;
    
    if (typeof newThreshold !== 'number' || newThreshold < 0) {
      return res.status(400).json({ error: 'gemThreshold must be a positive number' });
    }
    
    const oldThreshold = gemThreshold;
    gemThreshold = newThreshold;
    
    let movedBackToDoing = 0;
    
    // If threshold increased, move "done" accounts back to "doing" if gems < new threshold
    if (newThreshold > oldThreshold) {
      for (const [username, account] of cookieAccounts.entries()) {
        if (account.state === 'done') {
          const currentGems = getGemsFromTrackStat(username);
          
          // Move back to doing if:
          // 1. Current gems < new threshold, OR
          // 2. No TrackStat data (conservative: assume not done)
          if (currentGems < newThreshold) {
            account.state = 'doing';
            movedBackToDoing++;
            console.log(`[THRESHOLD] Moved ${username} back to doing (gems: ${currentGems}, new threshold: ${newThreshold})`);
          }
        }
      }
    }
    
    console.log(`[THRESHOLD] Updated from ${oldThreshold} to ${newThreshold}, moved ${movedBackToDoing} accounts back to doing`);
    
    res.json({
      success: true,
      gemThreshold: newThreshold,
      movedBackToDoing
    });
  } catch (error) {
    console.error('[ERROR] Update threshold failed:', error);
    res.status(500).json({ error: error.message });
  }
});

/**
 * POST /accounts/upload
 * Bulk upload accounts in format "username:password:cookie"
 */
app.post('/accounts/upload', (req, res) => {
  try {
    const { accounts } = req.body;
    
    if (!Array.isArray(accounts)) {
      return res.status(400).json({ error: 'accounts must be an array' });
    }
    
    let imported = 0;
    let skipped = 0;
    
    for (const accountStr of accounts) {
      const parsed = parseAccountString(accountStr);
      
      if (!parsed) {
        skipped++;
        console.warn(`[UPLOAD] Skipped invalid account format: ${accountStr.substring(0, 50)}...`);
        continue;
      }
      
      const { username, password, cookie } = parsed;
      
      // Skip if already exists
      if (cookieAccounts.has(username)) {
        skipped++;
        console.log(`[UPLOAD] Skipped duplicate account: ${username}`);
        continue;
      }
      
      cookieAccounts.set(username, {
        username,
        password,
        cookie,
        state: 'new',
        assignedRunner: null,
        lastSeenInTrackStat: null
      });
      
      imported++;
    }
    
    console.log(`[UPLOAD] Imported ${imported} accounts, skipped ${skipped}. Total accounts: ${cookieAccounts.size}`);
    
    res.json({
      success: true,
      imported,
      skipped
    });
  } catch (error) {
    console.error('[ERROR] Upload accounts failed:', error);
    res.status(500).json({ error: error.message });
  }
});

/**
 * GET /accounts/list
 * List all accounts with optional filtering by state and runner
 * Returns enriched data with current gems from TrackStat
 */
app.get('/accounts/list', (req, res) => {
  try {
    const { state, runner } = req.query;
    
    let accounts = Array.from(cookieAccounts.values());
    
    // Filter by state
    if (state && ['new', 'doing', 'done'].includes(state)) {
      accounts = accounts.filter(acc => acc.state === state);
    }
    
    // Filter by runner
    if (runner) {
      accounts = accounts.filter(acc => acc.assignedRunner === runner);
    }
    
    // Enrich with TrackStat data
    const enrichedAccounts = accounts.map(enrichAccountWithTrackStat);
    
    // Sort by username
    enrichedAccounts.sort((a, b) => a.username.localeCompare(b.username));
    
    res.json({ accounts: enrichedAccounts });
  } catch (error) {
    console.error('[ERROR] List accounts failed:', error);
    res.status(500).json({ error: error.message });
  }
});

/**
 * PUT /accounts/batch
 * Batch update account passwords and cookies
 */
app.put('/accounts/batch', (req, res) => {
  try {
    const { updates } = req.body;
    
    if (!Array.isArray(updates)) {
      return res.status(400).json({ error: 'updates must be an array' });
    }
    
    let updated = 0;
    const notFound = [];
    
    for (const update of updates) {
      const { username, password, cookie } = update;
      
      if (!username) {
        continue;
      }
      
      const account = cookieAccounts.get(username);
      
      if (!account) {
        notFound.push(username);
        continue;
      }
      
      // Update password if provided
      if (password !== undefined && password !== null) {
        account.password = password;
      }
      
      // Update cookie if provided
      if (cookie !== undefined && cookie !== null) {
        account.cookie = cookie;
      }
      
      updated++;
    }
    
    console.log(`[BATCH_UPDATE] Updated ${updated} accounts, ${notFound.length} not found`);
    
    res.json({
      success: true,
      updated,
      notFound
    });
  } catch (error) {
    console.error('[ERROR] Batch update failed:', error);
    res.status(500).json({ error: error.message });
  }
});

/**
 * DELETE /accounts/batch
 * Batch delete accounts by username
 */
app.delete('/accounts/batch', (req, res) => {
  try {
    const { usernames } = req.body;
    
    if (!Array.isArray(usernames)) {
      return res.status(400).json({ error: 'usernames must be an array' });
    }
    
    let deleted = 0;
    
    for (const username of usernames) {
      if (cookieAccounts.has(username)) {
        cookieAccounts.delete(username);
        deleted++;
      }
    }
    
    console.log(`[BATCH_DELETE] Deleted ${deleted} accounts. Remaining: ${cookieAccounts.size}`);
    
    res.json({
      success: true,
      deleted
    });
  } catch (error) {
    console.error('[ERROR] Batch delete failed:', error);
    res.status(500).json({ error: error.message });
  }
});

/**
 * POST /runner/sync
 * Runner synchronization endpoint
 * - Checks current accounts against threshold
 * - Marks completed accounts as "done"
 * - Provisions new accounts to maintain desired count
 */
app.post('/runner/sync', (req, res) => {
  try {
    const { runnerName, currentAccounts, desiredCount } = req.body;
    
    if (!runnerName || typeof runnerName !== 'string') {
      return res.status(400).json({ error: 'runnerName is required and must be a string' });
    }
    
    if (!Array.isArray(currentAccounts)) {
      return res.status(400).json({ error: 'currentAccounts must be an array' });
    }
    
    if (typeof desiredCount !== 'number' || desiredCount < 0) {
      return res.status(400).json({ error: 'desiredCount must be a non-negative number' });
    }
    
    const doneAccounts = [];
    let remainingCount = 0;
    
    // Step 1: Check each current account against threshold
    for (const username of currentAccounts) {
      const account = cookieAccounts.get(username);
      
      if (!account) {
        console.warn(`[RUNNER_SYNC] Account ${username} not found in cookie accounts (runner: ${runnerName})`);
        continue;
      }
      
      // Update lastSeenInTrackStat
      const lastSeen = getLastSeenFromTrackStat(username);
      if (lastSeen !== null) {
        account.lastSeenInTrackStat = lastSeen;
      }
      
      // Check if account reached threshold
      const currentGems = getGemsFromTrackStat(username);
      
      if (currentGems >= gemThreshold && account.state === 'doing') {
        account.state = 'done';
        account.assignedRunner = null; // Release runner assignment
        doneAccounts.push(username);
        console.log(`[RUNNER_SYNC] ${username} completed (gems: ${currentGems}/${gemThreshold})`);
      } else if (account.state === 'doing') {
        remainingCount++;
      }
    }
    
    // Step 2: Calculate how many new accounts to provision
    const needCount = desiredCount - remainingCount;
    const newAccounts = needCount > 0 ? provisionNewAccounts(needCount, runnerName) : [];
    
    // Build response message
    let message = `Runner ${runnerName}: `;
    if (doneAccounts.length > 0) {
      message += `${doneAccounts.length} accounts completed. `;
    }
    if (newAccounts.length > 0) {
      message += `Provisioned ${newAccounts.length} new accounts.`;
    } else if (needCount > 0) {
      message += `No new accounts available (requested ${needCount}).`;
    } else {
      message += `Maintaining ${remainingCount} active accounts.`;
    }
    
    console.log(`[RUNNER_SYNC] ${message}`);
    
    res.json({
      doneAccounts,
      newAccounts,
      message
    });
  } catch (error) {
    console.error('[ERROR] Runner sync failed:', error);
    res.status(500).json({ error: error.message });
  }
});

/**
 * GET /cookie-stats
 * Statistics about cookie account management system
 */
app.get('/cookie-stats', (req, res) => {
  try {
    const stats = {
      gemThreshold,
      totalAccounts: cookieAccounts.size,
      byState: {
        new: 0,
        doing: 0,
        done: 0
      },
      byRunner: {}
    };
    
    for (const account of cookieAccounts.values()) {
      stats.byState[account.state]++;
      
      if (account.assignedRunner) {
        if (!stats.byRunner[account.assignedRunner]) {
          stats.byRunner[account.assignedRunner] = 0;
        }
        stats.byRunner[account.assignedRunner]++;
      }
    }
    
    res.json(stats);
  } catch (error) {
    console.error('[ERROR] Get cookie stats failed:', error);
    res.status(500).json({ error: error.message });
  }
});

/**
 * POST /reset
 * Complete system reset - clears all in-memory state
 * 
 * This endpoint performs a full reset of the TrackStat server, equivalent to a fresh restart.
 * All tracked account data, cookie account credentials, and configuration will be lost.
 * 
 * What gets cleared:
 * - accountsData: All tracked account statistics and history
 * - cookieAccounts: All managed account credentials (username/password/cookie)
 * - gemThreshold: Reset to default value (1000)
 * 
 * Response format:
 * {
 *   success: true,
 *   cleared: {
 *     trackStatAccounts: number,      // Number of tracked accounts cleared
 *     cookieAccounts: {
 *       total: number,                // Total cookie accounts cleared
 *       byState: {
 *         new: number,
 *         doing: number,
 *         done: number
 *       }
 *     }
 *   },
 *   gemThreshold: {
 *     previous: number,
 *     reset: number
 *   },
 *   timestamp: number                 // Unix timestamp of reset operation
 * }
 */
app.post('/reset', (req, res) => {
  try {
    // Capture statistics before clearing
    const trackStatAccountsCount = accountsData.size;
    
    const cookieAccountsStats = {
      total: cookieAccounts.size,
      byState: {
        new: 0,
        doing: 0,
        done: 0
      }
    };
    
    for (const account of cookieAccounts.values()) {
      cookieAccountsStats.byState[account.state]++;
    }
    
    const previousThreshold = gemThreshold;
    
    // Perform the reset
    accountsData.clear();
    cookieAccounts.clear();
    gemThreshold = DEFAULT_GEM_THRESHOLD;
    
    const timestamp = Date.now();
    
    // Log the reset operation for audit purposes
    console.log('='.repeat(60));
    console.log(`[RESET] System reset performed at ${new Date(timestamp).toISOString()}`);
    console.log(`[RESET] Cleared ${trackStatAccountsCount} TrackStat accounts`);
    console.log(`[RESET] Cleared ${cookieAccountsStats.total} cookie accounts:`);
    console.log(`[RESET]   - new: ${cookieAccountsStats.byState.new}`);
    console.log(`[RESET]   - doing: ${cookieAccountsStats.byState.doing}`);
    console.log(`[RESET]   - done: ${cookieAccountsStats.byState.done}`);
    console.log(`[RESET] Gem threshold reset from ${previousThreshold} to ${gemThreshold}`);
    console.log(`[RESET] All in-memory state cleared - system is now fresh`);
    console.log('='.repeat(60));
    
    res.json({
      success: true,
      cleared: {
        trackStatAccounts: trackStatAccountsCount,
        cookieAccounts: cookieAccountsStats
      },
      gemThreshold: {
        previous: previousThreshold,
        reset: gemThreshold
      },
      timestamp
    });
  } catch (error) {
    console.error('[ERROR] System reset failed:', error);
    res.status(500).json({ 
      success: false, 
      error: error.message 
    });
  }
});

// ============================================================================
// CLEANUP INTERVALS AND SHUTDOWN HANDLERS
// ============================================================================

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

// ============================================================================
// SERVER STARTUP
// ============================================================================

const server = app.listen(PORT, () => {
  console.log('='.repeat(60));
  console.log('TrackStat Server - Real-time Account Monitoring + Cookie Management');
  console.log('='.repeat(60));
  console.log(`Server running on port ${PORT}`);
  console.log(`Health check: http://localhost:${PORT}/health`);
  console.log(`Data retention: 24 hours`);
  console.log(`Cleanup interval: ${CLEANUP_INTERVAL_MS / 1000 / 60} minutes`);
  console.log(`Offline threshold: ${OFFLINE_THRESHOLD_MS / 1000} seconds`);
  console.log(`Initial gem threshold: ${gemThreshold}`);
  console.log('='.repeat(60));
  console.log('TrackStat Endpoints:');
  console.log('  POST /update');
  console.log('  GET  /accounts');
  console.log('  GET  /accounts/:accountName');
  console.log('  GET  /accounts/:accountName/history');
  console.log('  GET  /health');
  console.log('  GET  /stats');
  console.log('Cookie Management Endpoints:');
  console.log('  GET    /threshold');
  console.log('  PUT    /threshold');
  console.log('  POST   /accounts/upload');
  console.log('  GET    /accounts/list');
  console.log('  PUT    /accounts/batch');
  console.log('  DELETE /accounts/batch');
  console.log('  POST   /runner/sync');
  console.log('  GET    /cookie-stats');
  console.log('System Management:');
  console.log('  POST   /reset');
  console.log('='.repeat(60));
});

module.exports = app;