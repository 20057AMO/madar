export type ChatIdeaStatus = 'open' | 'discussing' | 'accepted' | 'rejected';

const STATES = new Set<ChatIdeaStatus>(['open', 'discussing', 'accepted', 'rejected']);

function storageKey(channelId: string): string {
  return `wsd.chat.ideaStates.${channelId}`;
}

export function normalizeChatIdeaStatus(value: unknown): ChatIdeaStatus | null {
  return typeof value === 'string' && STATES.has(value as ChatIdeaStatus)
    ? value as ChatIdeaStatus
    : null;
}

export function loadChatIdeaStates(channelId: string): Record<string, ChatIdeaStatus> {
  if (!channelId || typeof localStorage === 'undefined') return {};
  try {
    const parsed = JSON.parse(localStorage.getItem(storageKey(channelId)) || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, ChatIdeaStatus> = {};
    for (const [id, value] of Object.entries(parsed)) {
      const status = normalizeChatIdeaStatus(value);
      if (/^m-[a-z0-9-]{1,48}$/i.test(id) && status) out[id] = status;
    }
    return out;
  } catch {
    return {};
  }
}

export function saveChatIdeaStatus(channelId: string, ideaId: string, status: ChatIdeaStatus): void {
  if (!channelId || typeof localStorage === 'undefined') return;
  const states = loadChatIdeaStates(channelId);
  states[ideaId] = status;
  try {
    localStorage.setItem(storageKey(channelId), JSON.stringify(states));
  } catch {
    // Storage may be unavailable in privacy mode; the UI remains functional.
  }
}

export function deriveChatIdeaStatus(
  ideaId: string,
  states: Record<string, ChatIdeaStatus>,
  replyCount: number,
): ChatIdeaStatus {
  return states[ideaId] || (replyCount > 0 ? 'discussing' : 'open');
}
