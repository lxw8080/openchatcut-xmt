import { useEffect, useState } from 'react';

// null is the new-comment field. Each reply is scoped to its parent comment.
type Target = string | null;
interface Drafts {
  replyingTo: Target;
  fields: Map<Target, { text: string }>;
}

const empty = (): Drafts => ({ replyingTo: null, fields: new Map() });

export function useReviewDrafts(projectId: string) {
  const [drafts, setDrafts] = useState(empty);
  useEffect(() => setDrafts(empty()), [projectId]);

  function change(target: Target, text: string) {
    setDrafts(current => {
      const fields = new Map(current.fields);
      fields.set(target, { text });
      return { ...current, fields };
    });
  }

  function submitted(target: Target) {
    // The handler captures the exact draft sent with this request. Do not clear
    // a newer edit, even when the user has typed the same text a second time.
    const sent = drafts.fields.get(target);
    setDrafts(current => {
      if (!sent || sent !== current.fields.get(target)) return current;
      const fields = new Map(current.fields);
      fields.delete(target);
      return { fields, replyingTo: current.replyingTo === target ? null : current.replyingTo };
    });
  }

  return {
    text: drafts.fields.get(null)?.text ?? '',
    setText: (text: string) => change(null, text),
    replyingTo: drafts.replyingTo,
    setReplyingTo: (replyingTo: Target) => setDrafts(current => ({ ...current, replyingTo })),
    reply: drafts.replyingTo === null ? '' : drafts.fields.get(drafts.replyingTo)?.text ?? '',
    setReply: (text: string) => { if (drafts.replyingTo !== null) change(drafts.replyingTo, text); },
    submitted,
  };
}
