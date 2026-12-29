import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { t } from './i18n.ts';
import { useConfirm, useUnsavedChanges, Icon } from './ui.tsx';

export function ModelDialog({
  title,
  busy = false,
  dirty = false,
  onClose,
  children,
}: {
  title: string;
  busy?: boolean;
  dirty?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const confirm = useConfirm();
  useUnsavedChanges(dirty || busy, title);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const close = async () => {
    if (
      !busy &&
      (!dirty ||
        (await confirm({
          title: t('放弃本次模型编辑？'),
          description: t('仅关闭此窗口，外层的编辑内容会保留。'),
          confirmLabel: t('放弃修改'),
        })))
    )
      onClose();
  };
  return createPortal(
    <dialog
      className="model-dialog"
      aria-label={title}
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        void close();
      }}
    >
      <div className="row between">
        <h2>{title}</h2>
        <button
          type="button"
          className="icon-button"
          disabled={busy}
          aria-label={t('关闭')}
          onClick={close}
        >
          <Icon name="close" size={17} />
        </button>
      </div>
      <div className="model-dialog-content">{children}</div>
    </dialog>,
    document.body,
  );
}
