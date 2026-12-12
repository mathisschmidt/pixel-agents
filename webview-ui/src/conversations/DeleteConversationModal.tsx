import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { Button } from '../components/ui/Button.js';
import { Modal } from '../components/ui/Modal.js';
import { CONVERSATION_DELETE_Z_INDEX } from '../constants.js';
import { transport } from '../transport/index.js';

/** The conversation a Delete was asked for. */
export interface DeleteTarget {
  sessionId: string;
  title: string;
  directoryPath: string;
}

interface DeleteConversationModalProps {
  target: DeleteTarget | null;
  onClose: () => void;
}

/**
 * Asks before a past conversation is deleted for good (a row's right-click or
 * long press). Delete sends `deleteConversation` and closes on the server's
 * `conversationDeleted`; a refusal stays open and says why. Portalled to the
 * body: the sidebar and the phone's track are transformed, and a transformed
 * ancestor would be the containing block of the modal's position: fixed.
 */
export function DeleteConversationModal({ target, onClose }: DeleteConversationModalProps) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sessionId = target?.sessionId;
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    setPending(false);
    setError(null);
    if (sessionId === undefined) return;
    return transport.onMessage((msg) => {
      if (msg.type !== 'conversationDeleted' || msg.sessionId !== sessionId) return;
      setPending(false);
      if (msg.error) setError(msg.error);
      else close.current();
    });
  }, [sessionId]);

  const confirm = () => {
    if (!target) return;
    setPending(true);
    setError(null);
    transport.send({
      type: 'deleteConversation',
      sessionId: target.sessionId,
      directoryPath: target.directoryPath,
    });
  };

  return createPortal(
    <Modal
      isOpen={target !== null}
      onClose={onClose}
      title="Delete conversation?"
      zIndex={CONVERSATION_DELETE_Z_INDEX}
    >
      <div className="flex flex-col gap-8 px-10 py-4 max-w-md" data-testid="conversation-delete">
        <p className="m-0 text-base break-words">“{target?.title}”</p>
        <p className="m-0 text-sm text-text-muted">
          Its transcript is deleted from disk for good: it can’t be resumed afterwards.
        </p>
        {error && (
          <p role="alert" className="m-0 text-xs text-danger">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-6">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            data-testid="conversation-delete-confirm"
            className="bg-danger text-white"
            disabled={pending}
            onClick={confirm}
          >
            {pending ? 'Deleting…' : 'Delete'}
          </Button>
        </div>
      </div>
    </Modal>,
    document.body,
  );
}
