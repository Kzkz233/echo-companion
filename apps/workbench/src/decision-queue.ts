import type { PendingInteraction } from '../../../packages/contracts/interaction.ts';

export type DecisionTarget =
  | { approvalId: string }
  | { conversationId: string; interactionId: string };

type Approval = {
  id: string;
  title: string;
  personaId?: string;
  state: string;
  expiresAt: string;
  createdAt: string;
};
type DecisionSource = {
  pendingInteractions: PendingInteraction[];
  pendingDecisions?: Approval[];
  conversations: { id: string; personaId?: string }[];
  workSessions: { conversationId: string; personaId: string; parentConversationId?: string }[];
};

export function liveDecision(item: Pick<Approval, 'state' | 'expiresAt'>, now: number) {
  return item.state === 'unknown' || (item.state === 'pending' && Date.parse(item.expiresAt) > now);
}

// A decision has a specific request to answer. Neither unread notices nor
// the state of a past task give the UI authority to make a decision.
export function decisionQueue(data: DecisionSource | undefined, now = Date.now()) {
  const approvals = (data?.pendingDecisions ?? []).filter(item => liveDecision(item, now))
    .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
  const interactions = (data?.pendingInteractions ?? []).map(item => {
    const work = data?.workSessions.find(w => w.conversationId === item.conversationId);
    const owner = data?.conversations.find(c => c.id === item.conversationId);
    const question = item.kind === 'questions';
    return {
      key: 'question:' + item.id,
      personaId: work?.personaId ?? owner?.personaId,
      conversationId: work?.parentConversationId ?? item.conversationId,
      title: question ? item.questions[0]?.text : item.title,
      status: question ? '等待回答' : '等待确认',
      action: question ? '回答问题' : item.canAllow ? '查看并决定' : '查看请求',
      target: { conversationId: item.conversationId, interactionId: item.id },
    };
  });
  const requests = [...interactions, ...approvals.map(item => ({
    key: 'approval:' + item.id,
    personaId: item.personaId,
    conversationId: undefined,
    title: item.title,
    status: item.state === 'unknown' ? '结果待核对' : '等待确认',
    action: item.state === 'unknown' ? '核对结果' : '查看并决定',
    target: { approvalId: item.id },
  }))];
  return { approvals, requests };
}

export type DecisionQueue = ReturnType<typeof decisionQueue>;
