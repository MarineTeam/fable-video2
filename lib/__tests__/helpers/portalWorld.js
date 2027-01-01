// How THIS portal stores the people and groups the shared feature tests need.
// The tests in features.redis.test.js are the same file in each portal; this is
// the part that differs.
export const PREFIX = 'fable2:';
export const YOUTH = '11111111-1111-4111-8111-111111111111';
export const DECK = '22222222-2222-4222-8222-222222222222';
export const EVERYTHING = [
  'analytics.read', 'audit.read', 'broadcast.send', 'comments.manage', 'groups.manage', 'roles.manage',
  'settings.manage', 'shares.manage', 'shares.read', 'videos.manage', 'videos.read', 'videos.upload',
  'viewers.manage', 'viewers.read',
];
export const MODERATE = ['comments.manage'];

export async function addGroup(call, id, name, videoIds) {
  await call('HSET', `${PREFIX}groups`, id, JSON.stringify({ id, name, collectionIds: [], videoIds }));
}
export async function addViewer(call, email, groupIds) {
  await call('SADD', `${PREFIX}viewers`, email);
  if (groupIds.length) await call('HSET', `${PREFIX}user:groups`, email, JSON.stringify(groupIds));
}
export async function addStaff(call, email, capabilities, scope = null) {
  const id = `role-${email.split('@')[0]}`;
  await call('HSET', `${PREFIX}roles`, id, JSON.stringify({ id, name: id, capabilities }));
  await call('HSET', `${PREFIX}user:roles`, email, JSON.stringify([id]));
  if (scope) await call('HSET', `${PREFIX}user:scope`, email, JSON.stringify(scope));
}
// Env that turns on what the tests rely on.
export const ENV = { GROUP_CONTENT_GATING: '1' };
