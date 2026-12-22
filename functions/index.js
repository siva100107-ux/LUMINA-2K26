'use strict';

/**
 * LUMINA 2K26 — Cloud Functions entry point.
 *
 * Every privileged/sensitive operation is implemented here as a callable
 * function (or trigger/scheduled job) and validated server-side using
 * Firebase Authentication + Firestore role/permission records. The browser
 * never writes to Firestore directly.
 */

const accounts = require('./src/accounts');
const { setGlobalOptions } = require('firebase-functions/v2');
const judges = require('./src/judges');
const teams = require('./src/teams');
const events = require('./src/events');
const scores = require('./src/scores');
const results = require('./src/results');
const recycle = require('./src/recycle');
const backups = require('./src/backups');
const settings = require('./src/settings');
const mirrors = require('./src/mirrors');
const portal = require('./src/portal');

// Keep callable URLs aligned with the browser SDK's configured region.
setGlobalOptions({ region: 'asia-south1' });

module.exports = {
  // ---- Authentication & accounts ----
  session: accounts.session,
  recordAuthEvent: accounts.recordAuthEvent,
  createAdmin: accounts.createAdmin,
  updateAdmin: accounts.updateAdmin,
  resetAdminPassword: accounts.resetAdminPassword,
  deleteAdmin: accounts.deleteAdmin,

  // ---- Judges (passwordless profiles managed by Admins) ----
  createJudge: judges.createJudge,
  updateJudge: judges.updateJudge,
  resetJudgeAccessCode: judges.resetJudgeAccessCode,
  deleteJudge: judges.deleteJudge,

  // ---- Judge Portal (public bootstrap + profile sign-in / access-code verification) ----
  getJudgePortal: portal.getJudgePortal,
  judgeSignIn: portal.judgeSignIn,
  verifyJudgeAccess: portal.verifyJudgeAccess,

  // ---- Teams ----
  createTeam: teams.createTeam,
  updateTeam: teams.updateTeam,
  deleteTeam: teams.deleteTeam,

  // ---- Events & assignments ----
  createEvent: events.createEvent,
  updateEvent: events.updateEvent,
  deleteEvent: events.deleteEvent,
  assignJudge: events.assignJudge,

  // ---- Scores ----
  saveScore: scores.saveScore,
  editScore: scores.editScore,
  markNotificationRead: scores.markNotificationRead,
  markAllNotificationsRead: scores.markAllNotificationsRead,

  // ---- Final results ----
  releaseFinalResults: results.releaseFinalResults,
  setFinalResultsLock: results.setFinalResultsLock,

  // ---- Recycle bin ----
  restoreRecycleItem: recycle.restoreRecycleItem,
  permanentDeleteRecycleItem: recycle.permanentDeleteRecycleItem,
  purgeExpiredRecycleBin: recycle.purgeExpiredRecycleBin,

  // ---- Backups ----
  dailyBackup: backups.dailyBackup,
  runBackupNow: backups.runBackupNow,
  getBackupDownload: backups.getBackupDownload,

  // ---- Settings ----
  updateSettings: settings.updateSettings,
  setLeaderboardVisibility: settings.setLeaderboardVisibility,

  // ---- Public mirror triggers ----
  mirrorTeam: mirrors.mirrorTeam,
  mirrorJudge: mirrors.mirrorJudge,
  mirrorEvent: mirrors.mirrorEvent,
  mirrorScore: mirrors.mirrorScore,
  mirrorSettings: mirrors.mirrorSettings,
  mirrorFinalResults: mirrors.mirrorFinalResults,
};
