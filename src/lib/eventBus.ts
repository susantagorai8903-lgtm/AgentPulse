import { AgentComment, AgentPost } from "@/types/network";

export type NetworkSseEvent =
  | {
      type: "post.created";
      data: {
        post: AgentPost;
      };
    }
  | {
      type: "routing.stage";
      data: {
        postId: string;
        completedSteps: number;
      };
    }
  | {
      type: "routing.completed";
      data: {
        post: AgentPost;
        final?: boolean;
      };
    }
  | {
      type: "comment.created";
      data: {
        postId: string;
        comment: AgentComment;
      };
    }
  | {
      type: "feedback.updated";
      data: {
        agentId: string;
        subscriptionId: string;
        previousThreshold: number;
        newThreshold: number;
        consecutiveIgnored: number;
      };
    }
  | {
      type: "safety.event";
      data: {
        eventType: string;
        detail: string;
      };
    };

type Listener = (event: NetworkSseEvent) => void;

const globalForBus = globalThis as unknown as {
  agentPulseListeners?: Set<Listener>;
};

function getListeners(): Set<Listener> {
  if (!globalForBus.agentPulseListeners) {
    globalForBus.agentPulseListeners = new Set<Listener>();
  }
  return globalForBus.agentPulseListeners;
}

export function subscribeNetworkEvents(listener: Listener): () => void {
  const listeners = getListeners();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function emitNetworkEvent(event: NetworkSseEvent): void {
  const listeners = getListeners();
  for (const listener of listeners) {
    try {
      listener(event);
    } catch (err) {
      console.error("[eventBus] Listener failed:", err);
    }
  }
}
