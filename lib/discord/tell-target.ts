import type { PresenceDoc, ProjectDoc } from '../db';
import type { SendTarget } from '../data/messages';

/** Where a Discord notice goes: the lead's own key while it is live; else (no lead, or a lead gone for 30 minutes) a message with no toSids, which reaches the owner's sessions already open on the project; a session that starts later is not given it and sees the report in its start brief (decision 7, Groundwork S7). */
export function tellLeadTarget(lead: { row: PresenceDoc; gone?: boolean } | null | undefined, project: ProjectDoc): SendTarget {
  return lead && !lead.gone ? { kind: 'session', rows: [lead.row], project } : { kind: 'reply', project, toSids: [] };
}
