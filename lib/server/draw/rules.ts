import { findStuckGivers, type Exclusion } from '../../draw';
import { toExclusions } from '../../exclusions';
import { drawsNames, isDrawn, type Edition } from '../../schema/edition';
import { MIN_PARTICIPANTS, type Group } from '../../schema/group';
import { INVITE_MS } from '../../schema/invite';
import type { Member } from '../../schema/member';
import type { Collections } from '../db';
import { AppError } from '../errors';

/**
 * Who's in the draw: ticked for this edition and a joined member of the group, or invited by email (98) with the
 * invite still running, or drawn in (115: only the link expires then). `invitedAt` and not the invite
 * itself: the TTL index deletes expired invites. A done edition keeps who was in it, whatever happened in the
 * group since (100).
 */
export const drawParticipantIds = (group: Group, edition: Edition, now = new Date()): string[] => {
  const invitedSince = now.getTime() - INVITE_MS;
  const inviteCounts = (m: Member) =>
    (isDrawn(edition) && m.id in (edition.draw?.assignments ?? {})) || (m.invitedAt?.getTime() ?? 0) > invitedSince;
  const isIn = (memberId: string) =>
    edition.status === 'done' ||
    group.members.some((m) => m.id === memberId && (m.status === 'joined' || (m.status === 'invited' && inviteCounts(m))));
  return edition.participants.filter((p) => p.participates && p.status !== 'declined' && isIn(p.memberId)).map((p) => p.memberId);
};

/**
 * Who unwraps on gift day (32): the draw's Santas still in the edition, or everyone in when the kind has no draw (88).
 * Someone who left but stays in the draw (gift day had started, or no draw works without them) has no turn (105).
 */
export const playerIds = (group: Group, edition: Edition): string[] =>
  drawsNames(edition)
    ? Object.keys(edition.draw?.assignments ?? {}).filter((id) => edition.participants.some((p) => p.memberId === id && p.participates))
    : drawParticipantIds(group, edition);

/**
 * The Santa (the caller, or the managed member they act for, 40) and their giftee in this edition's draw;
 * no giftee before the draw or outside it.
 */
export const santaAndGiftee = (group: Group, edition: Edition, caller: Member, asMemberId?: string) => {
  const santa = asMemberId ? group.members.find((m) => m.id === asMemberId && m.managedBy === caller.id) : caller;
  if (!santa) throw new AppError('FORBIDDEN');
  const gifteeId = edition.draw?.assignments[santa.id];
  return { santa, giftee: group.members.find((m) => m.id === gifteeId) };
};

export interface DrawRules {
  /** Keep-apart rows (households, 26). */
  standing: Exclusion[];
  /** "Not the same as last time" (33): one-way, from the previous edition's draw. Never leaves the server. */
  previous: Exclusion[];
}

export const drawRules = async (db: Collections, group: Group, edition: Edition): Promise<DrawRules> => {
  const standing = toExclusions(group.households.map((h) => h.memberIds));
  if (!edition.avoidPreviousGiftees || !edition.previousEditionId) return { standing, previous: [] };
  const previousEdition = await db.editions.findOne(
    { _id: edition.previousEditionId, groupId: group._id },
    { projection: { draw: 1 } }
  );
  const previous = Object.entries(previousEdition?.draw?.assignments ?? {}).map(([from, to]) => ({ from, to }));
  return { standing, previous };
};

export const allRules = ({ standing, previous }: DrawRules): Exclusion[] => [...standing, ...previous];

/**
 * TOO_FEW_PEOPLE or DRAW_IMPOSSIBLE. Stuck names come from the standing rules only: a stuck
 * set under "not the same as last time" could hint at the previous pairs, so that case has no names.
 */
export const assertDrawable = (ids: string[], rules: DrawRules) => {
  if (ids.length < MIN_PARTICIPANTS) throw new AppError('TOO_FEW_PEOPLE', { details: { min: MIN_PARTICIPANTS } });
  const stuck = findStuckGivers(ids, rules.standing);
  if (stuck) throw new AppError('DRAW_IMPOSSIBLE', { details: { givers: stuck.givers, receivers: stuck.receivers } });
  if (rules.previous.length > 0 && findStuckGivers(ids, allRules(rules))) {
    throw new AppError('DRAW_IMPOSSIBLE', { details: { avoidPreviousGiftees: true } });
  }
};
