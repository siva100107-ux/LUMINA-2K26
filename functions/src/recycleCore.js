'use strict';

const { db, Timestamp } = require('./db');
const { RECYCLE_RETENTION_DAYS } = require('./constants');
const { istParts } = require('./util');
const { actorLabel } = require('./state');

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Builds the immutable Recycle Bin record for a soft-deleted entity.
 * Deleted data is retained for RECYCLE_RETENTION_DAYS (30) days.
 */
function recycleEntry({ type, name, data, cascade = null, actor, now = new Date() }) {
  const stamp = istParts(now);
  const expires = now.getTime() + RECYCLE_RETENTION_DAYS * DAY_MS;
  return {
    type,
    name,
    data,
    cascade,
    deletedAt: Timestamp.fromMillis(now.getTime()),
    deletedAtIso: stamp.iso,
    deletedDate: stamp.date,
    deletedTime: stamp.time,
    deletedBy: actor.uid,
    deletedByName: actorLabel(actor),
    deletedByRole: actor.role,
    expiresAt: Timestamp.fromMillis(expires),
    expiresAtIso: new Date(expires).toISOString(),
    retentionDays: RECYCLE_RETENTION_DAYS,
  };
}

function newRecycleRef() {
  return db.collection('recycleBin').doc();
}

module.exports = { recycleEntry, newRecycleRef, DAY_MS };
