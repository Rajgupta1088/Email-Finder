import { z } from 'zod';

export function accountScope(req, filter = false) {
  if (req.user.role !== 'superadmin') return req.user.username;
  if (!filter || req.query.ownerId === undefined) return undefined;
  const ownerId = z.string().min(1).max(80).parse(req.query.ownerId);
  return ownerId === 'superadmin' ? null : ownerId;
}

export const mongoOwner = ownerId => ownerId === undefined ? {} : { ownerId };

export function verificationStore(store, ownerId) {
  return {
    getEmailVerifications: addresses => store.getEmailVerifications(addresses, ownerId),
    saveEmailVerifications: results => store.saveEmailVerifications(results, ownerId)
  };
}
