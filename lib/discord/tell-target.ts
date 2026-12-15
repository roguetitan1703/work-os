import type { PresenceDoc, ProjectDoc } from '../db';
import type { SendTarget } from '../data/messages';

/** Where a Discord notice goes: the lead's own key while it is live; else (no lead, or a lead gone for 30 minutes) the owner's next session, a message with no toSids (decision 7, Groundwork S7). */
export function tellLeadTarget(lead: { row: PresenceDoc; gone?: boolean } | null | undefined, project: ProjectDoc): SendTarget {
  return lead && !lead.gone ? { kind: 'session', rows: [lead.row], project } : { kind: 'reply', project, toSids: [] };
}
