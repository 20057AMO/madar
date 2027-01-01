import type { TeamChatMessage } from '../api';

export const IDEA_MESSAGE_PREFIX = '[madar-idea]';

export interface ChatIdea {
  title: string;
  details: string;
}

export function buildIdeaText(title: string, details: string): string {
  const cleanTitle = title.trim().replace(/\r?\n/g, ' ').slice(0, 120);
  const cleanDetails = details.trim().replace(/\r\n?/g, '\n').slice(0, 1800);
  return cleanDetails
    ? `${IDEA_MESSAGE_PREFIX} ${cleanTitle}\n\n${cleanDetails}`
    : `${IDEA_MESSAGE_PREFIX} ${cleanTitle}`;
}

export function parseIdeaText(text: string): ChatIdea | null {
  if (!text.startsWith(`${IDEA_MESSAGE_PREFIX} `)) return null;
  const body = text.slice(IDEA_MESSAGE_PREFIX.length + 1);
  const parts = body.split(/\n\s*\n/, 2);
  const title = (parts[0] || '').trim();
  if (!title) return null;
  return {
    title: title.slice(0, 120),
    details: (parts[1] || '').trim().slice(0, 1800),
  };
}

export function ideaReplies(messages: TeamChatMessage[], ideaId: string): TeamChatMessage[] {
  const byId = new Map(messages.map((message) => [message.id, message]));
  const children = new Map<string, TeamChatMessage[]>();
  for (const message of messages) {
    if (!message.replyTo) continue;
    const list = children.get(message.replyTo) || [];
    list.push(message);
    children.set(message.replyTo, list);
  }

  const out: TeamChatMessage[] = [];
  const seen = new Set<string>();
  const walk = (parentId: string) => {
    for (const reply of children.get(parentId) || []) {
      if (seen.has(reply.id)) continue;
      seen.add(reply.id);
      if (reply.id !== ideaId) out.push(reply);
      walk(reply.id);
    }
  };
  walk(ideaId);

  // Keep replies rooted by the idea even if the UI received an older
  // descendant before its direct parent.
  for (const message of messages) {
    if (seen.has(message.id)) continue;
    let cursor = byId.get(message.replyTo || '');
    let reachesIdea = false;
    const visited = new Set<string>();
    while (cursor) {
      if (cursor.id === ideaId) {
        reachesIdea = true;
        break;
      }
      if (visited.has(cursor.id)) break;
      visited.add(cursor.id);
      cursor = byId.get(cursor.replyTo || '');
    }
    if (reachesIdea) {
      seen.add(message.id);
      out.push(message);
    }
  }
  return out.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
}
